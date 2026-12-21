// Exact shared NUMERIC(14,2) AR arithmetic. Original invoice stays immutable.
type Invoice={grand_total:unknown;amount_paid:unknown;payment_status:unknown};
type Totals={paid:unknown;reserved:unknown;invalid_amounts:unknown;credit_notes?:unknown};
export function customerPortalCents(value:unknown,positive=false):bigint{
  const raw=typeof value==="string"||typeof value==="number"?String(value):"";
  const m=/^(\d{1,12})(?:\.(\d{1,2})(0*))?$/.exec(raw);
  if(!m)throw Error("CUSTOMER_PORTAL_AR_INVALID_AMOUNT");
  const n=BigInt(m[1])*100n+BigInt((m[2]??"").padEnd(2,"0"));
  if(n>99999999999999n||(positive&&n===0n))throw Error("CUSTOMER_PORTAL_AR_INVALID_AMOUNT");
  return n;
}
export const customerPortalDecimal=(n:bigint)=>(n/100n).toString()+"."+(n%100n).toString().padStart(2,"0");
export const customerPortalArStatus=(paid:bigint,total:bigint):"unpaid"|"partial"|"paid"=>paid===total?"paid":paid>0n?"partial":"unpaid";
export function validateCustomerPortalAr(invoice:Invoice,totals:Totals){
  const gross=customerPortalCents(invoice.grand_total,true),credit=customerPortalCents(totals.credit_notes??0);
  const recorded=customerPortalCents(invoice.amount_paid),paid=customerPortalCents(totals.paid),reserved=customerPortalCents(totals.reserved);
  const total=gross-credit;
  if(String(totals.invalid_amounts)!=="0"||credit>gross||recorded!==paid||paid>total||reserved>total-paid||
    invoice.payment_status!==customerPortalArStatus(paid,total))throw Error("CUSTOMER_PORTAL_AR_RECONCILIATION_REQUIRED");
  return {gross,credit,total,paid,reserved};
}
export function reconcileCustomerPortalAr(invoice:Invoice,totals:Totals,paymentAmount:unknown,firstPaidTransition:boolean){
  const {total,paid,reserved}=validateCustomerPortalAr(invoice,totals);
  const amount=customerPortalCents(paymentAmount,true);
  if(firstPaidTransition?amount>reserved||paid+amount>total:amount>paid)throw Error("CUSTOMER_PORTAL_AR_PAYMENT_CONFLICT");
  const next=firstPaidTransition?paid+amount:paid;
  return {amountPaid:customerPortalDecimal(next),status:customerPortalArStatus(next,total)};
}
