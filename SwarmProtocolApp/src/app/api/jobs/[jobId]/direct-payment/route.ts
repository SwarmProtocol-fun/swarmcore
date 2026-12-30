/**
 * /api/jobs/:jobId/direct-payment — paying a gig's seller outside the app
 * (lib/job-direct-payments.ts).
 *
 * GET   — how the seller takes payment, and the amount. Buyer side.
 * POST  — { paidWith, amount, reference? }: the buyer says they paid.
 *         The org owner or whoever placed the order.
 * PATCH — { received: boolean }: the seller says whether it arrived. Seller side.
 */
import { NextRequest } from "next/server";
import { userActor } from "@/lib/job-audit";
import { answerReceipt, canPayForJob, directPayOptions, markDirectlyPaid } from "@/lib/job-direct-payments";
import { jobErrorResponse, loadJobForMember, readJson } from "@/lib/job-route-auth";

type Ctx = { params: Promise<{ jobId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const loaded = await loadJobForMember(req, (await params).jobId, ["buyer"]);
  if (!loaded.ok) return loaded.response;
  try {
    return Response.json(await directPayOptions(loaded.job, loaded.wallet));
  } catch (err) {
    return jobErrorResponse(err, "Failed to load payment options");
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const loaded = await loadJobForMember(req, (await params).jobId, ["buyer"]);
  if (!loaded.ok) return loaded.response;
  const { job, wallet } = loaded;
  try {
    if (!(await canPayForJob(job, wallet))) {
      return Response.json({ error: "Only the org owner or whoever placed the order can mark it paid" }, { status: 403 });
    }
    const body = ((await readJson(req)) ?? {}) as Record<string, unknown>;
    const payment = await markDirectlyPaid(job, { paidWith: body.paidWith, amount: body.amount, reference: body.reference }, userActor(wallet));
    return Response.json({ payment });
  } catch (err) {
    return jobErrorResponse(err, "Failed to record payment");
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const loaded = await loadJobForMember(req, (await params).jobId, ["seller"]);
  if (!loaded.ok) return loaded.response;
  try {
    const body = ((await readJson(req)) ?? {}) as Record<string, unknown>;
    return Response.json({ payment: await answerReceipt(loaded.job, body.received, userActor(loaded.wallet)) });
  } catch (err) {
    return jobErrorResponse(err, "Failed to record your answer");
  }
}
