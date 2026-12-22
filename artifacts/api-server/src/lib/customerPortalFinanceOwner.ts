import type pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { resolveFinanceProjectConfigWithClient } from "./financeProjectConfigResolver.js";
import { getCustomerPortalFinanceMode } from "./financeBoundary.js";
import { approveCustomerPortalSettlementEvidence,settleCustomerPortalPayment,type CustomerPortalSettlementInput } from "./customerPortalSettlementAdapter.js";
import { processCustomerPortalFinance, validateManualPaymentProvenance } from "./customerPortalFinanceConsumer.js";
import { postCustomerPortalSalesInvoiceAtomic,postCustomerPortalRefundAtomic,postCustomerPortalCreditNoteAtomic,postCustomerPortalInvoiceReversalAtomic,postCustomerPortalFeeCorrectionAtomic,type AtomicPostingClient } from "./accounting.js";
import { loadCustomerPortalNetTotals } from "./customerPortalNetTotals.js";
import { reconcileCustomerPortalAr,validateCustomerPortalAr,customerPortalCents,customerPortalDecimal,customerPortalArStatus } from "./customerPortalArContract.js";

type Client=pg.PoolClient;
type OwnerContext={userId:string;sessionId:string;internal:boolean;companyId:number;origin:string};
const deny=()=>{throw Error("CP019C_OWNER_AUTHORIZATION_REQUIRED")};
const invalid=(reason:string)=>{throw Error("CP019C_REVIEW_REQUIRED: "+reason)};
const int=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>0;
const token=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{4,160}$/.test(x);
export function customerPortalOwnerActionsEnabled(){
  return process.env.APP_ENV==="development" && process.env.NODE_ENV!=="production" && !process.env.REPLIT_DEPLOYMENT &&
    getCustomerPortalFinanceMode()==="central" && process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS==="enabled" &&
    !!process.env.CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID && !!process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN;
}
/** Uses existing internal session, not a new login/OTP mechanism. Rejects
 * cached/non-persisted sessions, body-supplied actor, non-owner admin and
 * unrestricted-company fallback. This feature is absent by default. */
export async function verifyCustomerPortalOwner(client:Client,c:OwnerContext){
  if(!customerPortalOwnerActionsEnabled()||!c.internal||c.companyId!==1||
     c.userId!==process.env.CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID||
     c.origin!==process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN||!c.sessionId||!c.userId)deny();
  await client.query("SAVEPOINT cp019c_transaction_check");
  await client.query("RELEASE SAVEPOINT cp019c_transaction_check");
  const r=await client.query(`SELECT u.id FROM users u JOIN sessions s ON s.sess->'user'->>'id'=u.id
    WHERE u.id=$1 AND s.sid=$2 AND s.expire>NOW() AND u.role::text='admin' AND u.company_id=1 AND u.is_active IS TRUE
      -- Existing WA OTP login sets the server-side marker and expires_at.
      -- Require a fresh login (15 minutes); never accept password/dev/token
      -- sessions or a body-provided OTP assertion. No OTP code is changed.
      AND s.sess->>'access_token'='wa-otp'
      AND (CASE WHEN jsonb_typeof(s.sess->'expires_at')='number' THEN (s.sess->>'expires_at')::numeric ELSE 0 END)
        BETWEEN EXTRACT(EPOCH FROM NOW())+604800-900 AND EXTRACT(EPOCH FROM NOW())+604800+60
      AND (NOT EXISTS(SELECT 1 FROM user_allowed_companies a WHERE a.user_id=u.id)
        OR EXISTS(SELECT 1 FROM user_allowed_companies a WHERE a.user_id=u.id AND a.company_id=1))
    FOR SHARE OF u,s`,[c.userId,c.sessionId]);
  if(r.rows.length!==1)deny();
  const schema=await client.query(`SELECT count(*)::int AS ready FROM pg_catalog.pg_class c
    WHERE c.oid IN (to_regclass('customer_portal_invoice_finance_events'),to_regclass('customer_portal_payment_refunds'),to_regclass('customer_portal_credit_notes'))
      AND c.relrowsecurity AND c.relforcerowsecurity AND has_table_privilege(c.oid,'SELECT')`);
  const admission=await client.query("SELECT to_regclass('cp022_admitted_bank_unique') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('customer_portal_settlement_batches') AND attname='cp022_admitted' AND NOT attisdropped) AS ready");
  if(schema.rows[0]?.ready!==3||admission.rows[0]?.ready!==true)invalid("CP022 protected finance schema missing");
}
async function lockInput(client:Client,paymentId:number){
  if(!int(paymentId))invalid("payment id invalid");
  // Same lock order as the actual central consumer. Never claim an unrelated event.
  await client.query(`INSERT INTO customer_finance_processing(source_project,source_payment_id,event_type,correlation_id)
    SELECT source_project,source_payment_id,event_type,correlation_id FROM customer_payment_finance_events
    WHERE source_project='customer_portal' AND event_type='payment_confirmed' AND source_payment_id=$1 ON CONFLICT DO NOTHING`,[paymentId]);
  const processing=await client.query(`SELECT * FROM customer_finance_processing WHERE source_project='customer_portal'
    AND event_type='payment_confirmed' AND source_payment_id=$1 FOR UPDATE`,[paymentId]);
  if(processing.rows.length!==1)invalid("finance event processing missing");
  const events=await client.query(`SELECT * FROM customer_payment_finance_events WHERE source_project='customer_portal'
    AND event_type='payment_confirmed' AND source_payment_id=$1`,[paymentId]);
  const e=events.rows[0];
  if(events.rows.length!==1||!e||e.company_id!==1||e.currency!=="IDR"||!int(e.sales_document_id)||
    !token(e.provider_reference)||!e.payment_method||!e.payment_provider||!e.paid_at)invalid("event identity invalid");
  const d=await client.query("SELECT * FROM sales_documents WHERE id=$1 FOR UPDATE",[e.sales_document_id]);
  const p=await client.query("SELECT *,paid_at::timestamptz AS finance_paid_at FROM payments WHERE id=$1 FOR UPDATE",[paymentId]);
  const doc=d.rows[0],payment=p.rows[0];
  if(d.rows.length!==1||p.rows.length!==1||doc.company_id!==1||payment.company_id!==1||
     doc.invoice_status!=="invoiced"||!["confirmed","done","completed"].includes(doc.status)||
     payment.ref_kind!=="sales"||payment.ref_id!==doc.id||payment.status!=="paid"||Number(payment.amount)!==Number(e.amount))
     invalid("invoice or payment identity invalid");
  validateManualPaymentProvenance(e,payment,doc);
  const date=new Date(e.paid_at).toISOString().slice(0,10);
  const config=await resolveFinanceProjectConfigWithClient(client,{projectCode:"customer_portal",companyId:1,
    paymentMethod:e.payment_method,providerCode:e.payment_provider,effectiveDate:date});
  if(config.taxRuleId!==Number(e.tax_rule_id)||config.taxRate!==Number(e.tax_rate)||Number(doc.tax_amount)!==Number(e.tax_amount)||e.tax_treatment!=="exclusive")invalid("event tax snapshot mismatch");
  const input:CustomerPortalSettlementInput={paymentId,companyId:1,providerCode:e.payment_provider,
    providerReference:e.provider_reference,settlementDate:date,grossAmount:Number(e.amount),config};
  return {input,doc,payment,processing:processing.rows[0]};
}
/** Approve exact bank evidence then invoke real single-event consumer in the
 * same caller transaction. No scheduler, worker, provider, or payment API. */
export async function approveAndReconcileCustomerPortal(client:Client,c:OwnerContext,paymentId:number,mutationId:number){
  await verifyCustomerPortalOwner(client,c);
  if(!int(mutationId))invalid("mutation id invalid");
  const {input,processing}=await lockInput(client,paymentId);
  if(processing.status==="posted"){
    const installed=(await client.query("SELECT to_regclass('customer_portal_payment_refunds') IS NOT NULL AS installed")).rows[0]?.installed===true;
    if(installed && (await client.query("SELECT payment_id FROM customer_portal_payment_refunds WHERE payment_id=$1",[paymentId])).rows.length)invalid("payment already refunded");
    const prior=await client.query(`SELECT b.canonical_bank_mutation_id FROM customer_portal_settlement_batches b
      JOIN customer_portal_settlement_items i ON i.settlement_id=b.id WHERE i.payment_id=$1 AND b.company_id=1`,[paymentId]);
    if(prior.rows.length!==1||prior.rows[0].canonical_bank_mutation_id!==mutationId)invalid("replay mutation mismatch");
    const replay=await settleCustomerPortalPayment(client,input);
    return {status:"posted",replayed:true,journalEntryId:replay.journalEntryId};
  }
  await approveCustomerPortalSettlementEvidence(client,input,mutationId,c.userId);
  const result=await processCustomerPortalFinance({client,sourcePaymentIds:[paymentId],limit:1,useSavepoints:true});
  if(result.posted!==1||result.claimed!==1){
    const failed=await client.query("SELECT status,last_error FROM customer_finance_processing WHERE source_project='customer_portal' AND source_payment_id=$1 AND event_type='payment_confirmed'",[paymentId]);
    // Internal diagnostic only; HTTP route deliberately returns a fixed code.
    invalid("selected payment did not post; rollback required: "+String(failed.rows[0]?.status??"missing")+
      " / "+String(failed.rows[0]?.last_error??"no failure detail").slice(0,500));
  }
  const settled=await client.query(`SELECT b.settlement_journal_id FROM customer_portal_settlement_batches b
    JOIN customer_portal_settlement_items i ON i.settlement_id=b.id
    WHERE i.payment_id=$1 AND b.company_id=1 AND b.canonical_bank_mutation_id=$2 AND b.status='reconciled'`,[paymentId,mutationId]);
  if(settled.rows.length!==1||!settled.rows[0].settlement_journal_id)invalid("settlement result missing");
  return {status:"posted",replayed:false,journalEntryId:settled.rows[0].settlement_journal_id};
}

/** Record an externally executed full or partial refund only after exact independent bank
 * debit evidence. This never dispatches money, changes original paid status,
 * credits revenue/PPN, or cancels the invoice. */
export async function reconcileCustomerPortalRefund(client:Client,c:OwnerContext,paymentId:number,mutationId:number,refundReference:string,requestedAmount?:unknown){
  await verifyCustomerPortalOwner(client,c);
  if(!int(mutationId)||!token(refundReference))invalid("refund identity invalid");
  const {input,doc,processing}=await lockInput(client,paymentId);
  const amountCents=customerPortalCents(requestedAmount??input.grossAmount,true);
  if(amountCents>customerPortalCents(input.grossAmount,true))invalid("refund exceeds original receipt");
  const amount=Number(customerPortalDecimal(amountCents));
  if(processing.status!=="posted"||refundReference===input.providerReference)invalid("original settlement required");
  const b=await client.query(`SELECT b.*,i.gross_amount AS item_gross,i.status AS item_status,
      ae.status AS journal_status,ae.source_module,ae.source_event_id
    FROM customer_portal_settlement_batches b JOIN customer_portal_settlement_items i ON i.settlement_id=b.id
    JOIN accounting_entries ae ON ae.id=b.settlement_journal_id
    WHERE i.payment_id=$1 AND b.company_id=1 AND ae.company_id=1 FOR UPDATE OF b,i`,[paymentId]);
  const receipt=b.rows[0];
  if(b.rows.length!==1||receipt.status!=="reconciled"||receipt.item_status!=="active"||receipt.journal_status!=="posted"||
    receipt.source_module!=="customer_portal"||receipt.source_event_id!==`customer_portal:payment:${paymentId}:bank_mutation:${receipt.canonical_bank_mutation_id}`||
    Number(receipt.item_gross)!==input.grossAmount||Number(receipt.gross_amount)!==input.grossAmount||
    Number(receipt.bank_account_id)!==input.config.bankAccountId||receipt.provider_code!==input.providerCode)invalid("original canonical settlement mismatch");
  const mres=await client.query(`SELECT m.*,m.transaction_date::text AS bank_date,i.id AS original_id,
    i.description AS original_description,i.unique_key AS original_key,i.credit AS original_credit,i.debit AS original_debit,
    i.bank_account_id AS original_account,i.transaction_date::text AS original_date,i.status AS original_status,
    i.journal_entry_id AS original_journal,i.linked_transaction_id AS original_linked_id,i.linked_transaction_type AS original_linked_type,
    b.company_id AS batch_company
    FROM bank_mutations m JOIN bank_mutation_imports i ON i.id=m.import_row_id AND i.import_batch_id=m.import_batch_id
    JOIN bank_mutation_import_batches b ON b.id=i.import_batch_id WHERE m.id=$1 FOR UPDATE OF m,i,b`,[mutationId]);
  const m=mres.rows[0];
  const tokens=String(m?.original_description??"").split(/[^A-Za-z0-9_-]+/);
  const receiptDate=new Date(receipt.settlement_date).toISOString().slice(0,10);
  if(mres.rows.length!==1||!m||m.source!=="bank_import"||m.company_id!==1||m.batch_company!==1||
    String(m.bank_account_id)!==String(input.config.bankAccountId)||m.original_account!==input.config.bankAccountId||
    m.direction!=="OUT"||m.original_credit==null||m.original_debit==null||Number(m.credit_amount)!==0||Number(m.original_credit)!==0||
    Number(m.debit_amount)!==amount||Number(m.original_debit)!==amount||Number(m.amount)!==amount||
    !m.original_key||m.original_key!==m.mutation_key||!m.bank_date||m.bank_date!==m.original_date||m.bank_date<receiptDate||
    ["REJECTED","DUPLICATE"].includes(m.original_status)||!tokens.includes(input.providerReference!)||!tokens.includes(refundReference))
    invalid("independent outgoing bank evidence mismatch");
  const prior=await client.query(`SELECT * FROM customer_portal_payment_refunds
    WHERE bank_mutation_id=$1 OR refund_reference=$2`,[mutationId,refundReference]);
  const r=prior.rows[0];
  const args={companyId:1,paymentId,mutationId,bankAccountId:input.config.bankAccountId,
    bankCoaId:input.config.accountIds.RECEIVING_BANK??0,amount,bankDate:m.bank_date,
    actor:c.userId,refundReference,providerCode:input.providerCode};
  if(r){
    if(prior.rows.length!==1||r.payment_id!==paymentId||r.bank_mutation_id!==mutationId||r.refund_reference!==refundReference||
      r.company_id!==1||r.sales_document_id!==doc.id||Number(r.amount)!==amount||
      r.owner_id!==c.userId||m.journal_entry_id!==r.journal_entry_id||m.original_journal!==r.journal_entry_id||
      m.linked_transaction_type!=="customer_portal_refund"||m.linked_transaction_id!==paymentId||
      m.original_linked_type!=="customer_portal_refund"||m.original_linked_id!==paymentId||
      m.status!=="approved"||!m.accounting_posted)invalid("refund replay conflict");
    const proof=await client.query(`SELECT id FROM bank_reconciliation_matches WHERE mutation_id=$1 AND candidate_type='customer_portal_refund'
      AND candidate_source='public.payments' AND candidate_id=$2 AND status='approved' AND amount_match AND order_id_match FOR SHARE`,[mutationId,paymentId]);
    const audit=await client.query(`SELECT id FROM bank_reconciliation_audit WHERE mutation_id=$1 AND action='CUSTOMER_PORTAL_REFUND_RECONCILED'
      AND actor=$2 AND meta->>'payment_id'=$3 AND meta->>'journal_id'=$4 AND meta->>'refund_reference'=$5 FOR SHARE`,
      [mutationId,c.userId,String(paymentId),String(r.journal_entry_id),refundReference]);
    if(proof.rows.length!==1||audit.rows.length!==1)invalid("refund approval audit mismatch");
    const jid=await postCustomerPortalRefundAtomic(drizzle(client) as unknown as AtomicPostingClient,args);
    if(jid!==r.journal_entry_id)invalid("refund journal replay conflict");
    return {status:"refunded",replayed:true,journalEntryId:jid,refundAmount:amount};
  }
  if(m.journal_entry_id!=null||m.original_journal!=null||m.accounting_posted===true||m.linked_transaction_id!=null||
    m.original_linked_id!=null||m.approved_at||m.approved_by||!["unmatched","matched","auto_matched"].includes(m.status))
    invalid("outgoing bank mutation already used");
  const matches=await client.query(`SELECT id FROM bank_reconciliation_matches WHERE mutation_id=$1
    AND status IN ('candidate','matched','approved') FOR UPDATE`,[mutationId]);
  if(matches.rows.length)invalid("outgoing bank mutation already matched");
  const totals=await loadCustomerPortalNetTotals(client,doc.id,1);
  reconcileCustomerPortalAr(doc,totals,amount,false);
  // Invoice first/payment second lock serializes all independent debit refunds.
  const priorTotal=(await client.query("SELECT coalesce(sum(amount),0) refunded FROM customer_portal_payment_refunds WHERE payment_id=$1",[paymentId])).rows[0];
  if(customerPortalCents(priorTotal.refunded)+amountCents>customerPortalCents(input.grossAmount,true))invalid("cumulative refund exceeds settled receipt");
  if(Number(totals.reserved)!==0)invalid("pending reservations require review");
  const journalEntryId=await postCustomerPortalRefundAtomic(drizzle(client) as unknown as AtomicPostingClient,args);
  await client.query(`INSERT INTO customer_portal_payment_refunds(payment_id,company_id,sales_document_id,bank_mutation_id,
    refund_reference,amount,journal_entry_id,owner_id,bank_date) VALUES($1,1,$2,$3,$4,$5,$6,$7,$8)`,
    [paymentId,doc.id,mutationId,refundReference,amount,journalEntryId,c.userId,m.bank_date]);
  const updated=await client.query(`UPDATE sales_documents SET amount_paid=amount_paid-$2,
    payment_status=(CASE WHEN amount_paid-$2=0 THEN 'unpaid' ELSE 'partial' END)::sales_payment_status,updated_at=NOW()
    WHERE id=$1 AND company_id=1 AND amount_paid>=$2 RETURNING amount_paid,payment_status`,[doc.id,amount]);
  if(updated.rows.length!==1)invalid("AR refund update failed");
  const net=await loadCustomerPortalNetTotals(client,doc.id,1);
  validateCustomerPortalAr({...doc,amount_paid:updated.rows[0].amount_paid,payment_status:updated.rows[0].payment_status},net);
  await client.query(`INSERT INTO bank_reconciliation_matches(mutation_id,candidate_type,candidate_source,candidate_id,status,amount_match,order_id_match,match_reason)
    VALUES($1,'customer_portal_refund','public.payments',$2,'approved',true,true,'Owner-approved independent refund debit')`,[mutationId,paymentId]);
  await client.query(`UPDATE bank_mutations SET status='approved',accounting_posted=true,journal_entry_id=$2,approved_by=$4,approved_at=NOW(),
    reconciliation_status='MATCHED',linked_transaction_type='customer_portal_refund',linked_transaction_id=$3,updated_at=NOW() WHERE id=$1`,
    [mutationId,journalEntryId,paymentId,c.userId]);
  await client.query(`UPDATE bank_mutation_imports SET status='IMPORTED',journal_entry_id=$2,reconciliation_status='MATCHED',
    linked_transaction_type='customer_portal_refund',linked_transaction_id=$3 WHERE id=$1`,[m.original_id,journalEntryId,paymentId]);
  await client.query(`INSERT INTO bank_reconciliation_audit(mutation_id,action,actor,meta)
    VALUES($1,'CUSTOMER_PORTAL_REFUND_RECONCILED',$2,jsonb_build_object('payment_id',$3::int,'journal_id',$4::int,'refund_reference',$5::text))`,
    [mutationId,c.userId,paymentId,journalEntryId,refundReference]);
  return {status:"refunded",replayed:false,journalEntryId,refundAmount:amount};
}

/** Credit note is a non-cash reduction of outstanding AR; one note per
 * invoice in this draft. Invoice and original receipt remain immutable.
 * No provider payment, external tax document, or cancellation is issued. */
export async function issueCustomerPortalCreditNote(client:Client,c:OwnerContext,invoiceId:number,reference:string,requestedAmount:unknown,creditDate:string,reason:string){
  await verifyCustomerPortalOwner(client,c);
  if(!int(invoiceId)||!token(reference)||typeof reason!=="string"||!reason.trim()||reason.length>300||typeof creditDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(creditDate))
    invalid("credit note identity invalid");
  const amountCents=customerPortalCents(requestedAmount,true),amount=Number(customerPortalDecimal(amountCents));
  const docs=await client.query("SELECT * FROM sales_documents WHERE id=$1 FOR UPDATE",[invoiceId]);
  const doc=docs.rows[0];
  if(docs.rows.length!==1||doc.company_id!==1||doc.invoice_status!=="invoiced"||!["confirmed","done","completed"].includes(doc.status))invalid("credit note invoice invalid");
  const totals=await loadCustomerPortalNetTotals(client,invoiceId,1);
  const ar=validateCustomerPortalAr(doc,totals);
  const prior=await client.query("SELECT *,credit_date::text AS note_date FROM customer_portal_credit_notes WHERE sales_document_id=$1 OR credit_reference=$2",[invoiceId,reference]);
  const p=prior.rows[0];
  const args={companyId:1,invoiceId,docNumber:doc.doc_number,reference,amount,date:creditDate,actor:c.userId,reason:reason.trim()};
  if(p){
    if(prior.rows.length!==1||p.company_id!==1||p.sales_document_id!==invoiceId||p.credit_reference!==reference||
      Number(p.amount)!==amount||p.owner_id!==c.userId||p.note_date!==creditDate||p.reason!==reason.trim())invalid("credit note replay conflict");
    const j=await postCustomerPortalCreditNoteAtomic(drizzle(client) as unknown as AtomicPostingClient,args);
    if(j.journalEntryId!==p.journal_entry_id||j.net!==Number(p.net_amount)||j.tax!==Number(p.tax_amount))invalid("credit note journal conflict");
    return {status:"credited",replayed:true,journalEntryId:j.journalEntryId,creditAmount:amount};
  }
  if(ar.reserved!==0n||amountCents>ar.total-ar.paid||ar.credit!==0n)invalid("credit note exceeds outstanding AR or pending reservations");
  const j=await postCustomerPortalCreditNoteAtomic(drizzle(client) as unknown as AtomicPostingClient,args);
  await client.query(`INSERT INTO customer_portal_credit_notes(sales_document_id,company_id,credit_reference,amount,net_amount,tax_amount,journal_entry_id,owner_id,credit_date,reason)
    VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9)`,[invoiceId,reference,amount,j.net,j.tax,j.journalEntryId,c.userId,creditDate,reason.trim()]);
  const status=customerPortalArStatus(ar.paid,ar.total-amountCents);
  await client.query("UPDATE sales_documents SET payment_status=$2::sales_payment_status,updated_at=NOW() WHERE id=$1 AND company_id=1",[invoiceId,status]);
  validateCustomerPortalAr({...doc,payment_status:status},await loadCustomerPortalNetTotals(client,invoiceId,1));
  return {status:"credited",replayed:false,journalEntryId:j.journalEntryId,creditAmount:amount};
}

/** Cancel only a canonical, unpaid invoice. The source document and reversal
 * commit together; no generic cancellation or OTP bypass. */
export async function cancelCustomerPortalInvoice(client:Client,c:OwnerContext,invoiceId:number,reversalDate:string,reason:string){
  await verifyCustomerPortalOwner(client,c);
  if(!int(invoiceId)||typeof reason!=="string"||!reason.trim()||reason.length>300||
    typeof reversalDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(reversalDate))invalid("cancellation identity invalid");
  const docs=await client.query("SELECT * FROM sales_documents WHERE id=$1 FOR UPDATE",[invoiceId]);
  const d=docs.rows[0];
  if(docs.rows.length!==1||d.company_id!==1||d.invoice_status!=="invoiced"||
    !["confirmed","done","completed","cancelled"].includes(d.status)||Number(d.amount_paid)!==0)invalid("cancellation invoice invalid");
  const totals=await loadCustomerPortalNetTotals(client,invoiceId,1);
  const ar=validateCustomerPortalAr(d,totals);
  if(ar.paid!==0n||ar.reserved!==0n||ar.credit!==0n)invalid("cancellation requires unpaid invoice without credit or reservation");
  const prior=d.status==="cancelled";
  if(prior){
    if(d.cancelled_by!==c.userId||d.cancel_reason!==reason.trim())invalid("cancellation replay conflict");
  }else{
    await client.query("UPDATE sales_documents SET status='cancelled',cancelled_at=NOW(),cancelled_by=$2,cancel_reason=$3,updated_at=NOW() WHERE id=$1 AND company_id=1",[invoiceId,c.userId,reason.trim()]);
  }
  const journalEntryId=await postCustomerPortalInvoiceReversalAtomic(drizzle(client) as unknown as AtomicPostingClient,
    {companyId:1,salesDocId:invoiceId,docNumber:d.doc_number,reversalDate,actor:c.userId,reason:reason.trim()});
  return {status:"cancelled",journalEntryId,replayed:prior};
}

export async function correctCustomerPortalFee(client:Client,c:OwnerContext,entryId:number,targetAccountId:number,correctionDate:string,reason:string){
  await verifyCustomerPortalOwner(client,c);
  if(!int(entryId)||!int(targetAccountId)||typeof reason!=="string"||!reason.trim()||reason.length>300||
    typeof correctionDate!=="string")invalid("correction identity invalid");
  const result=await postCustomerPortalFeeCorrectionAtomic(drizzle(client) as unknown as AtomicPostingClient,
    {companyId:1,entryId,targetAccountId,date:correctionDate,actor:c.userId,reason:reason.trim()});
  return {status:"corrected",...result};
}

// CP-021: recognize issued invoices independent of settlement, using the same
// persisted Owner boundary and strict canonical posting transaction.
export async function recognizeCustomerPortalInvoice(client:Client,c:OwnerContext,invoiceId:number){
  await verifyCustomerPortalOwner(client,c);
  if(!int(invoiceId))invalid("invoice id invalid");
  const r=await client.query(`SELECT e.*,d.customer_name,
    e.company_id=d.company_id AND e.customer_id=d.customer_id AND e.doc_number=d.doc_number
    AND e.invoice_number=d.invoice_number AND e.invoice_date=d.invoice_date AND e.due_date=d.due_date
    AND e.net_amount=d.total_amount AND e.tax_amount=d.tax_amount AND e.gross_amount=d.grand_total
    AND e.tax_rule_id=d.tax_rate_id AND e.tax_treatment=d.tax_treatment::text AND e.product_scope=d.product_scope::text
    AND e.service_scope IS NOT DISTINCT FROM (SELECT min(l.service_scope::text) FROM sales_document_lines l WHERE l.document_id=d.id) AS exact
    FROM sales_documents d JOIN customer_portal_invoice_finance_events e ON e.sales_document_id=d.id
    WHERE d.id=$1 AND d.company_id=1 AND e.company_id=1 AND d.invoice_status='invoiced'
    AND d.status::text in ('confirmed','done','completed') FOR UPDATE OF d`,[invoiceId]);
  const e=r.rows[0];
  if(r.rows.length!==1||e.exact!==true||e.correlation_id!==`customer_portal:invoice:${invoiceId}:issued`||e.currency!=="IDR"||e.tax_treatment!=="exclusive")invalid("issued invoice snapshot mismatch");
  const invoiceDate=new Date(e.invoice_date).toISOString().slice(0,10);
  const config=await resolveFinanceProjectConfigWithClient(client,{projectCode:"customer_portal",companyId:1,paymentMethod:"portal_manual",providerCode:"portal_manual",effectiveDate:invoiceDate});
  if(config.taxRuleId!==Number(e.tax_rule_id)||config.taxRate!==Number(e.tax_rate))invalid("issued invoice tax configuration mismatch");
  let revenueAccountId=config.accountIds.REVENUE;
  if(e.product_scope==="jasa"){
    if(!String(e.service_scope??"").trim())invalid("missing service scope");
    const mapping=await client.query(`SELECT coa_id FROM finance_project_coa_mappings WHERE finance_project_config_id=$2 AND account_role='REVENUE' AND product_scope='jasa' AND service_scope=$1 AND is_active`,[String(e.service_scope).trim().toLowerCase(),config.configId]);
    if(mapping.rows.length!==1)invalid("ambiguous service mapping");
    revenueAccountId=Number(mapping.rows[0].coa_id);
  }
  const taxAccountId=config.accountIds.TAX_OUTPUT;
  // Narrow optional configured mappings and reject malformed IDs before posting.
  if(typeof revenueAccountId!=="number"||!int(revenueAccountId)||
     typeof taxAccountId!=="number"||!int(taxAccountId))
    throw Error("CP019C_REVIEW_REQUIRED: invoice COA missing or invalid");
  const prior=await client.query("SELECT id FROM accounting_entries WHERE source='sales_invoice' AND source_id=$1 AND company_id=1 AND source_module='customer_portal' AND status='posted'",[invoiceId]);
  const journalEntryId=await postCustomerPortalSalesInvoiceAtomic(drizzle(client) as unknown as AtomicPostingClient,{
    salesDocId:invoiceId,docNumber:e.doc_number,customerName:String(e.customer_name??"Customer Portal"),
    netAmount:Number(e.net_amount),taxAmount:Number(e.tax_amount),grandTotal:Number(e.gross_amount),invoiceDate,
    revenueAccountId,taxAccountId,companyId:1
  });
  return {status:"posted",journalEntryId,replayed:prior.rows.length===1};
}
