import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reconcileCustomerPortalAr as reconcile } from "../src/lib/customerPortalArContract.ts";

const invoice = (amount_paid="0.00", payment_status="unpaid") => ({grand_total:"100.00",amount_paid,payment_status});
const totals = (paid="0.00",reserved="100.00",invalid_amounts="0") => ({paid,reserved,invalid_amounts});

test("CP-019B distinct installments, exact paid replays and AR drift", () => {
  assert.deepEqual(reconcile(invoice(), totals(), "30.00", true), {amountPaid:"30.00",status:"partial"});
  assert.deepEqual(reconcile(invoice("30.00","partial"),totals("30.00","70.00"),"30.00",false), {amountPaid:"30.00",status:"partial"});
  assert.deepEqual(reconcile(invoice("30.00","partial"),totals("30.00","70.00"),"70.00",true), {amountPaid:"100.00",status:"paid"});
  assert.deepEqual(reconcile(invoice("100.00","paid"),totals("100.00","0.00"),"70.00",false), {amountPaid:"100.00",status:"paid"});
  assert.throws(()=>reconcile(invoice("29.00","partial"),totals("30.00","70.00"),"70.00",true),/RECONCILIATION_REQUIRED/);
  assert.throws(()=>reconcile(invoice("30.00","unpaid"),totals("30.00","70.00"),"70.00",true),/RECONCILIATION_REQUIRED/);
  assert.throws(()=>reconcile(invoice(),totals("0.00","100.01"),"30.00",true),/RECONCILIATION_REQUIRED/);
  assert.throws(()=>reconcile(invoice(),totals("0.00","100.00","1"),"30.00",true),/RECONCILIATION_REQUIRED/);
  assert.throws(()=>reconcile(invoice(),totals("0.00","20.00"),"30.00",true),/PAYMENT_CONFLICT/);
  assert.throws(()=>reconcile(invoice(),totals(),"30.001",true),/INVALID_AMOUNT/);
});
test("CP-019B runtime source ordering and central/legacy owner separation", () => {
  const producer=readFileSync(new URL("../src/lib/customerPortalPaymentFinance.ts",import.meta.url),"utf8");
  const routes=readFileSync(new URL("../src/routes/payments.ts",import.meta.url),"utf8");
  assert.ok(producer.indexOf("FROM sales_documents WHERE id") < producer.indexOf("FOR UPDATE OF p"));
  assert.ok(producer.indexOf("reconcileCustomerPortalAr(invoice") < producer.indexOf("UPDATE payments"));
  assert.ok(producer.indexOf("UPDATE sales_documents") < producer.indexOf("INSERT INTO customer_payment_finance_events"));
  assert.match(producer,/mode !== "legacy" && firstPaidTransition/);
  assert.match(routes,/confirmation\.firstPaidTransition && shouldRunCustomerPortalLegacyFinanceWrites\(\)/);
  assert.match(routes,/if \(shouldRunCustomerPortalLegacyFinanceWrites\(\)\) \{\s*const paymentPosted = await postPaymentReceived/);
  assert.match(routes,/AND \$\{paymentsTable\.status\} = 'pending'/);
});
