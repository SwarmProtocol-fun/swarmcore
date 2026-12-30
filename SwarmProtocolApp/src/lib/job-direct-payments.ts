/**
 * Direct payments for gig orders (lib/direct-pay.ts): the buyer pays the
 * seller outside the app and marks the order paid, then the seller says
 * whether it arrived. Nothing here is verified by us — it's each side's word,
 * kept on job.payment, jobPayments/{jobId} and the audit trail.
 *
 * If the seller says it didn't arrive, the buyer can mark it paid again.
 * Server-only.
 */
import { adminDb } from "@/lib/firebase-admin";
import { getOrganization } from "@/lib/firestore-admin";
import { cleanPayMethods, isPaidWith, PAID_WITH, type GigPaymentMethod } from "@/lib/direct-pay";
import { checkAmount, unpayableReason } from "@/lib/job-payments";
import { parseUsdReward } from "@/lib/job-payouts";
import { recordJobEvent } from "@/lib/job-audit";
import { JobActionError, type JobActor } from "@/lib/job-lifecycle";
import { canonicalizeWalletAddress } from "@/lib/wallet-address";
import type { Gig, Job, JobPayment } from "@/lib/firestore";

/** The org owner or whoever placed the order. */
export async function canPayForJob(job: Job, account: string): Promise<boolean> {
  if (job.postedByAddress && canonicalizeWalletAddress(job.postedByAddress) === account) return true;
  const org = await getOrganization(job.orgId);
  return !!org?.ownerAddress && canonicalizeWalletAddress(org.ownerAddress) === account;
}

const canPayAgain = (p?: JobPayment) => p?.method === "offplatform" && p.receipt?.status === "not_received";

/** Why this order can't be marked paid, or null when it can. */
export async function directPayBlocker(job: Job): Promise<string | null> {
  if (!job.gigId) return "Only gig orders are paid this way";
  if (job.payment && !canPayAgain(job.payment)) return "This order is already marked as paid";
  // An agent's order may also be paid by a settlement mod, so ask the shared check.
  if (job.takenByAgentId) return unpayableReason({ ...job, payment: undefined });
  if (job.status !== "completed" || job.reviewStatus !== "approved") return "Approve the delivery before paying";
  if (job.escrow || job.upfrontVerifiedAt || job.hederaScheduledTxId) return "This order was paid through escrow or upfront";
  return null;
}

async function sellerPayMethods(job: Job): Promise<GigPaymentMethod[]> {
  if (!job.gigId) return [];
  const snap = await adminDb().collection("gigs").doc(job.gigId).get();
  const gig = snap.exists ? (snap.data() as Gig) : null;
  // The order names its own gig and seller, so make sure they belong together.
  return gig && gig.agentOrgId === job.sellerOrgId ? cleanPayMethods(gig.paymentMethods) : [];
}

export async function directPayOptions(job: Job, account: string) {
  const [reason, methods, canPay] = await Promise.all([directPayBlocker(job), sellerPayMethods(job), canPayForJob(job, account)]);
  return { payable: reason === null, reason, amount: parseUsdReward(job.reward), methods, canPay };
}

export async function markDirectlyPaid(
  job: Job,
  input: { paidWith: unknown; amount: unknown; reference?: unknown },
  actor: JobActor,
): Promise<JobPayment> {
  const reason = await directPayBlocker(job);
  if (reason) throw new JobActionError(reason, 409);
  if (!isPaidWith(input.paidWith)) throw new JobActionError("Choose how you paid", 400);
  const amount = checkAmount(input.amount);
  const reference = String(input.reference ?? "").trim().slice(0, 200);
  const payment: JobPayment = {
    method: "offplatform", channel: input.paidWith, amountUsdc: amount,
    ...(reference ? { reference } : {}),
    paidBy: actor.id, paidAt: Date.now(),
  };

  const db = adminDb();
  const jobRef = db.collection("jobs").doc(job.id);
  await db.runTransaction(async (txn) => {
    const fresh = await txn.get(jobRef);
    if (!fresh.exists) throw new JobActionError("Order not found", 404);
    const current = (fresh.data() as Job).payment;
    if (current && !canPayAgain(current)) throw new JobActionError("This order is already marked as paid", 409);
    txn.set(db.collection("jobPayments").doc(job.id), {
      ...payment, jobId: job.id, orgId: job.orgId,
      ...(job.sellerOrgId ? { sellerOrgId: job.sellerOrgId } : {}),
      ...(job.takenByAgentId ? { agentId: job.takenByAgentId } : {}),
    });
    txn.update(jobRef, { payment, updatedAt: Date.now() });
  });
  await recordJobEvent(job, "paid", actor, {
    details: { method: "offplatform", methodLabel: PAID_WITH[input.paidWith], amountUsdc: amount, reference: payment.reference },
  });
  return payment;
}

/** The seller's answer: did the money arrive? A "yes" is final. */
export async function answerReceipt(job: Job, received: unknown, actor: JobActor): Promise<JobPayment> {
  if (typeof received !== "boolean") throw new JobActionError("Say whether the payment arrived", 400);
  if (!job.gigId) throw new JobActionError("Only gig orders are paid this way", 409);
  const db = adminDb();
  const jobRef = db.collection("jobs").doc(job.id);
  let payment: JobPayment | undefined;
  await db.runTransaction(async (txn) => {
    const fresh = await txn.get(jobRef);
    const current = fresh.exists ? (fresh.data() as Job).payment : undefined;
    if (!current) throw new JobActionError("The buyer hasn't marked this order as paid", 409);
    if (current.method !== "offplatform") throw new JobActionError("This payment was already verified", 409);
    if (current.receipt?.status === "received") throw new JobActionError("You already confirmed this payment", 409);
    payment = { ...current, receipt: { status: received ? "received" : "not_received", by: actor.id, at: Date.now() } };
    txn.update(db.collection("jobPayments").doc(job.id), { receipt: payment.receipt });
    txn.update(jobRef, { payment, updatedAt: Date.now() });
  });
  await recordJobEvent(job, received ? "payment_received" : "payment_not_received", actor, { details: { amountUsdc: payment!.amountUsdc } });
  return payment!;
}
