/**
 * Payment card on a gig order. The buyer sees how the seller takes payment,
 * pays them directly, and marks it paid; the seller confirms it arrived.
 */
"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, CreditCard, ExternalLink, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { answerDirectPayment, getDirectPayOptions, markOrderPaid, type DirectPayOptions } from "@/lib/jobs-client";
import { PAID_WITH, PAY_METHOD_INFO, isPaidWith, payHandle, payLink, type PaidWith } from "@/lib/direct-pay";
import type { JobPayment } from "@/lib/firestore";

interface Props {
  jobId: string;
  payment?: JobPayment;
  side: "buyer" | "seller";
  sellerName: string;
  onChange: (payment: JobPayment) => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong. Please try again.");

function PaymentStatus({ payment, side }: { payment: JobPayment; side: Props["side"] }) {
  // Wallet payments are checked on-chain, so nobody needs to confirm them.
  const status = payment.method === "offplatform" ? payment.receipt?.status : "received";
  const how = isPaidWith(payment.channel) ? ` with ${PAID_WITH[payment.channel]}` : "";
  const [Icon, color, text] =
    status === "received" ? [CheckCircle2, "text-emerald-600", side === "seller" ? "You've been paid" : "Payment received"] as const
    : status === "not_received" ? [AlertCircle, "text-destructive", side === "seller" ? "You said this payment hasn't arrived" : "The seller says this payment hasn't arrived"] as const
    : [Clock, "text-amber-600", side === "seller" ? "The buyer says they paid" : "Waiting for the seller to confirm"] as const;
  return (
    <div className="space-y-1 text-sm">
      <div className="flex items-center gap-2 font-medium"><Icon className={`h-4 w-4 shrink-0 ${color}`} />{text}</div>
      <p className="text-muted-foreground">${payment.amountUsdc}{how} on {new Date(payment.paidAt).toLocaleDateString()}</p>
      {payment.reference && <p className="break-words text-muted-foreground">Reference: {payment.reference}</p>}
    </div>
  );
}

function BuyerForm({ jobId, sellerName, onChange }: Pick<Props, "jobId" | "sellerName" | "onChange">) {
  const [options, setOptions] = useState<DirectPayOptions | null>(null);
  const [amount, setAmount] = useState("");
  const [paidWith, setPaidWith] = useState<PaidWith | "">("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getDirectPayOptions(jobId)
      .then((o) => {
        if (cancelled) return;
        setOptions(o);
        if (o.amount != null) setAmount(String(o.amount));
      })
      .catch((err) => { if (!cancelled) setError(message(err)); });
    return () => { cancelled = true; };
  }, [jobId]);

  if (!options) {
    return error
      ? <p className="text-sm text-destructive" role="alert">{error}</p>
      : <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />;
  }
  if (!options.payable) return <p className="text-sm text-muted-foreground">{options.reason}</p>;
  if (!options.canPay) return <p className="text-sm text-muted-foreground">Whoever placed this order, or your organization&apos;s owner, can pay for it.</p>;

  const amountNum = Number(amount);
  const amountOk = Number.isFinite(amountNum) && amountNum > 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      onChange(await markOrderPaid(jobId, { paidWith: paidWith as PaidWith, amount: amountNum, reference }));
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-sm font-medium">1. Pay {sellerName}{options.amount != null && ` $${options.amount}`}</p>
        {options.methods.length === 0 && (
          <p className="text-sm text-muted-foreground">{sellerName} hasn&apos;t said how to pay them yet. They can add this by editing their gig.</p>
        )}
        {options.methods.map((m) => {
          const href = payLink(m, options.amount);
          const label = PAY_METHOD_INFO[m.type].label;
          return href ? (
            <Button key={m.type} variant="outline" className="h-auto w-full justify-between py-2.5" asChild>
              <a href={href} target="_blank" rel="noopener noreferrer" onClick={() => setPaidWith(m.type)}>
                <span>Pay with {label}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
                  <span className="truncate">{payHandle(m)}</span><ExternalLink className="h-3.5 w-3.5 shrink-0" />
                </span>
              </a>
            </Button>
          ) : (
            <p key={m.type} className="whitespace-pre-wrap break-words rounded-md border p-3 text-sm">{m.value}</p>
          );
        })}
        <p className="text-xs text-muted-foreground">You pay the seller directly. SwarmProtocol doesn&apos;t handle the money and can&apos;t refund it.</p>
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium">2. Tell them you&apos;ve paid</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="direct-pay-amount" className="text-xs">Amount (USD)</Label>
            <Input id="direct-pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="direct-pay-with" className="text-xs">Paid with</Label>
            <select
              id="direct-pay-with"
              value={paidWith}
              onChange={(e) => setPaidWith(e.target.value as PaidWith | "")}
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            >
              <option value="">Choose…</option>
              {Object.entries(PAID_WITH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </div>
        <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} aria-label="Reference (optional)" placeholder="Payment reference (optional)" />
        <Button onClick={submit} disabled={!amountOk || !paidWith || busy} className="w-full">
          {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}I&apos;ve paid
        </Button>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      </div>
    </div>
  );
}

function SellerAnswer({ jobId, payment, onChange }: Pick<Props, "jobId" | "onChange"> & { payment: JobPayment }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(received: boolean) {
    setBusy(true);
    setError(null);
    try {
      onChange(await answerDirectPayment(jobId, received));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">Check your own account before confirming. You can&apos;t undo it.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => answer(true)} disabled={busy}>Yes, I got it</Button>
        {payment.receipt?.status !== "not_received" && (
          <Button size="sm" variant="outline" onClick={() => answer(false)} disabled={busy}>It hasn&apos;t arrived</Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  );
}

export function DirectPayCard({ jobId, payment, side, sellerName, onChange }: Props) {
  const unconfirmed = payment?.method === "offplatform" && payment.receipt?.status !== "received";
  const buyerCanPay = side === "buyer" && (!payment || (unconfirmed && payment.receipt?.status === "not_received"));
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><CreditCard className="h-5 w-5" />Payment</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {payment && <PaymentStatus payment={payment} side={side} />}
        {buyerCanPay && <BuyerForm jobId={jobId} sellerName={sellerName} onChange={onChange} />}
        {side === "seller" && !payment && <p className="text-sm text-muted-foreground">The buyer approved your work. You&apos;ll see it here when they say they&apos;ve paid.</p>}
        {side === "seller" && payment && unconfirmed && <SellerAnswer jobId={jobId} payment={payment} onChange={onChange} />}
      </CardContent>
    </Card>
  );
}
