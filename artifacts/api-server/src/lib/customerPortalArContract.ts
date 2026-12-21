// Shared NUMERIC(14,2) AR arithmetic; no database, provider or worker imports.
type Invoice = { grand_total: unknown; amount_paid: unknown; payment_status: unknown };
type Totals = { paid: unknown; reserved: unknown; invalid_amounts: unknown };

function cents(value: unknown, positive = false): bigint {
  const raw = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const match = /^(\d{1,12})(?:\.(\d{1,2})(0*))?$/.exec(raw);
  if (!match) throw new Error("CUSTOMER_PORTAL_AR_INVALID_AMOUNT");
  const n = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  if (n > 99999999999999n || (positive && n === 0n)) throw new Error("CUSTOMER_PORTAL_AR_INVALID_AMOUNT");
  return n;
}
function status(paid: bigint, total: bigint): "unpaid" | "partial" | "paid" {
  return paid === total ? "paid" : paid > 0n ? "partial" : "unpaid";
}
export function reconcileCustomerPortalAr(
  invoice: Invoice, totals: Totals, paymentAmount: unknown, firstPaidTransition: boolean,
): { amountPaid: string; status: "unpaid" | "partial" | "paid" } {
  const total = cents(invoice.grand_total, true), recorded = cents(invoice.amount_paid);
  const paid = cents(totals.paid), reserved = cents(totals.reserved);
  const amount = cents(paymentAmount, true);
  if (String(totals.invalid_amounts) !== "0" || recorded !== paid ||
      paid > total || reserved > total - paid || invoice.payment_status !== status(paid, total)) {
    throw new Error("CUSTOMER_PORTAL_AR_RECONCILIATION_REQUIRED");
  }
  if (firstPaidTransition ? amount > reserved || paid + amount > total : amount > paid) {
    throw new Error("CUSTOMER_PORTAL_AR_PAYMENT_CONFLICT");
  }
  const next = firstPaidTransition ? paid + amount : paid;
  return { amountPaid: (next / 100n).toString() + "." + (next % 100n).toString().padStart(2,"0"), status: status(next,total) };
}
