import type pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { postCustomerPortalSettlementAtomic, type AtomicPostingClient } from "./accounting.js";
import type { FinanceProjectConfig } from "./financeProjectConfigResolver.js";

type QueryClient = pg.PoolClient;
export type CustomerPortalSettlementInput = {
  paymentId: number; companyId: number; providerCode: string; providerReference: string | null;
  settlementDate: string; // payment confirmation date; the imported bank date drives GL
  grossAmount: number; config: FinanceProjectConfig;
};
export type CustomerPortalSettlementResult = {
  settlementId: number; journalEntryId: number; publicMutationId: number;
  skipped: boolean; grossAmount: number; mdrAmount: number; netAmount: number;
};
const review=(reason:string)=>new Error("CUSTOMER_PORTAL_MANUAL_REVIEW: "+reason);
const money=(v:number)=>Math.round((v+Number.EPSILON)*100)/100;
function amounts(input:CustomerPortalSettlementInput) {
  const {grossAmount:g,config:c}=input;
  if(!Number.isSafeInteger(input.paymentId)||input.paymentId<=0||input.companyId!==1||
     !Number.isSafeInteger(c.bankAccountId)||c.bankAccountId<=0||c.currency!=="IDR"||
     !input.providerCode.trim()||!input.providerReference?.trim()||
     !/^\d{4}-\d{2}-\d{2}$/.test(input.settlementDate)||
     ![g,c.mdrRate,c.fixedProviderFee,c.feeTaxRate].every(Number.isFinite)||
     g<=0||money(g)!==g||c.mdrRate<0||c.fixedProviderFee<0||c.feeTaxRate<0||
     (c.feeTaxInclusive&&c.feeTaxRate>0)) throw review("settlement configuration or identity invalid");
  const mdr=money(g*c.mdrRate),fixed=money(c.fixedProviderFee),tax=money((mdr+fixed)*c.feeTaxRate);
  const fee=money(mdr+fixed+tax),net=money(g-fee);
  if(net<=0||!Number.isSafeInteger(Math.round(g*100))) throw review("settlement amounts invalid");
  return {g,mdr,fixed,tax,fee,net};
}
async function lockPayment(client:QueryClient,input:CustomerPortalSettlementInput) {
  // Same advisory lock and transaction in approval and settlement; bank row
  // locks serialize competing payments. Caller already owns invoice/payment lock.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["customer-portal-settlement:"+input.paymentId]);
  const p=await client.query(`SELECT p.id FROM payments p
    JOIN customer_payment_finance_events e ON e.source_payment_id=p.id
    WHERE p.id=$1 AND p.company_id=$2 AND p.status='paid' AND p.amount=$3
      AND e.company_id=$2 AND e.source_project='customer_portal' AND e.event_type='payment_confirmed'
      AND e.payment_provider=$4 AND e.provider_reference=$5 AND e.amount=$3 AND e.currency='IDR'
    FOR UPDATE OF p`,[input.paymentId,input.companyId,input.grossAmount,input.providerCode,input.providerReference]);
  if(p.rows.length!==1) throw review("payment evidence mismatch");
}
async function importEvidence(client:QueryClient,input:CustomerPortalSettlementInput,mutationId:number,net:number) {
  const r=await client.query(`SELECT m.*,m.transaction_date::text AS bank_date,
    i.id AS original_id,i.unique_key AS original_key,i.description AS original_description,
    i.credit AS original_credit,i.debit AS original_debit,i.bank_account_id AS original_account,
    i.transaction_date::text AS original_date,i.journal_entry_id AS original_journal,
    i.status AS original_status,i.linked_transaction_type AS original_linked_type,
    i.linked_transaction_id AS original_linked_id,b.company_id AS batch_company
    FROM bank_mutations m JOIN bank_mutation_imports i ON i.id=m.import_row_id AND i.import_batch_id=m.import_batch_id
    JOIN bank_mutation_import_batches b ON b.id=i.import_batch_id
    WHERE m.id=$1 FOR UPDATE OF m,i,b`,[mutationId]);
  const m=r.rows[0];
  // Exact statement token: not gateway metadata, a fuzzy name, or an amount-only match.
  const tokens=String(m?.original_description??"").split(/[^A-Za-z0-9_-]+/);
  if(r.rows.length!==1||!m||m.source!=="bank_import"||m.company_id!==input.companyId||
     m.batch_company!==input.companyId||String(m.bank_account_id)!==String(input.config.bankAccountId)||
     m.original_account!==input.config.bankAccountId||m.direction!=="IN"||
     m.original_credit==null||m.original_debit==null||Number(m.credit_amount)!==net||
     Number(m.debit_amount)!==0||Number(m.amount)!==net||Number(m.original_credit)!==net||
     Number(m.original_debit)!==0||!m.original_key||m.original_key!==m.mutation_key||
     !m.bank_date||m.original_date!==m.bank_date||m.bank_date<input.settlementDate||
     ["REJECTED","DUPLICATE"].includes(m.original_status)||
     !tokens.includes(input.providerReference!)) throw review("independent bank statement evidence mismatch");
  return m;
}
function assertUnposted(m:Record<string,unknown>) {
  if(m.journal_entry_id!=null||m.original_journal!=null||m.accounting_posted===true||
     m.linked_transaction_id!=null||m.original_linked_id!=null||
     !["unmatched","matched","auto_matched"].includes(String(m.status))) throw review("bank mutation already linked or accounted");
}
/** Internal contract for an authenticated, authorized Finance approval caller.
 * Deliberately not a public endpoint/OTP bypass. No posting occurs here. */
export async function approveCustomerPortalSettlementEvidence(
  client:QueryClient,input:CustomerPortalSettlementInput,mutationId:number,actor:string,
):Promise<void> {
  if(!actor.trim()||!Number.isSafeInteger(mutationId)||mutationId<=0) throw review("approval actor or mutation missing");
  const a=amounts(input);
  await client.query("SAVEPOINT cp019b_owner_transaction_check");
  await client.query("RELEASE SAVEPOINT cp019b_owner_transaction_check");
  // Consumer claims processing before locking the payment: same lock order.
  await client.query(`SELECT id FROM customer_finance_processing WHERE source_project='customer_portal'
    AND source_payment_id=$1 AND event_type='payment_confirmed' FOR UPDATE`,[input.paymentId]);
  await lockPayment(client,input);
  const m=await importEvidence(client,input,mutationId,a.net);
  assertUnposted(m);
  // Legacy CST-DEV contains orphan/ambiguous batch links. Do not treat
  // an inner-join miss as evidence that bank/payment is unused.
  const batchConflicts=await client.query(`SELECT b.id FROM customer_portal_settlement_batches b
    WHERE b.canonical_bank_mutation_id=$1 OR b.canonical_key=$2 OR EXISTS
      (SELECT 1 FROM customer_portal_settlement_items i WHERE i.settlement_id=b.id AND i.payment_id=$3)
    FOR UPDATE OF b`,[mutationId,"customer_portal:payment:"+input.paymentId,input.paymentId]);
  if(batchConflicts.rows.length)throw review("existing settlement batch requires review");
  const matches=await client.query(`SELECT id,candidate_type,candidate_source,candidate_id,status
    FROM bank_reconciliation_matches WHERE (mutation_id=$1 OR
    (candidate_type='customer_portal_payment' AND candidate_source='public.payments' AND candidate_id=$2))
    AND status IN ('approved','candidate','matched') FOR UPDATE`,[mutationId,input.paymentId]);
  if(matches.rows.length||m.approved_at||m.approved_by) throw review("existing bank approval requires review");
  await client.query(`INSERT INTO bank_reconciliation_matches
    (mutation_id,candidate_type,candidate_source,candidate_id,status,amount_match,order_id_match,match_reason)
    VALUES($1,'customer_portal_payment','public.payments',$2,'approved',true,true,'Exact independent statement reference')`,[mutationId,input.paymentId]);
  await client.query("UPDATE bank_mutations SET approved_by=$2,approved_at=NOW(),updated_at=NOW() WHERE id=$1",[mutationId,actor]);
  await client.query(`INSERT INTO bank_reconciliation_audit(mutation_id,action,actor,meta)
    VALUES($1,'CUSTOMER_PORTAL_SETTLEMENT_EVIDENCE_APPROVED',$2,jsonb_build_object('payment_id',$3::int,'source','public.payments'))`,[mutationId,actor,input.paymentId]);
  // Only requeue a failed admission for absent bank evidence; never retry
  // a different financial exception or a posted event automatically.
  await client.query(`UPDATE customer_finance_processing SET status='pending',available_at=NOW(),locked_at=NULL,last_error=NULL,updated_at=NOW()
    WHERE source_project='customer_portal' AND source_payment_id=$1 AND event_type='payment_confirmed'
    AND status='manual_review' AND last_error='CUSTOMER_PORTAL_MANUAL_REVIEW: unique approved independent bank mutation required'`,[input.paymentId]);
}
/** Post once, against previously approved independent bank evidence only. */
export async function settleCustomerPortalPayment(client:QueryClient,input:CustomerPortalSettlementInput):Promise<CustomerPortalSettlementResult> {
  const a=amounts(input);
  await client.query("SAVEPOINT cp019b_owner_transaction_check");
  await client.query("RELEASE SAVEPOINT cp019b_owner_transaction_check");
  await lockPayment(client,input);
  const approvals=await client.query(`SELECT mutation_id FROM bank_reconciliation_matches
    WHERE candidate_type='customer_portal_payment' AND candidate_source='public.payments'
     AND candidate_id=$1 AND status='approved' AND amount_match AND order_id_match`,[input.paymentId]);
  if(approvals.rows.length!==1) throw review("unique approved independent bank mutation required");
  const mutationId=Number(approvals.rows[0].mutation_id);
  const m=await importEvidence(client,input,mutationId,a.net);
  const audit=await client.query(`SELECT id FROM bank_reconciliation_audit WHERE mutation_id=$1
    AND action='CUSTOMER_PORTAL_SETTLEMENT_EVIDENCE_APPROVED' AND actor=$2
    AND meta->>'payment_id'=$3 AND meta->>'source'='public.payments' FOR SHARE`,[mutationId,m.approved_by,String(input.paymentId)]);
  if(!m.approved_at||!String(m.approved_by??"").trim()||audit.rows.length!==1) throw review("settlement approval audit missing");
  const others=await client.query("SELECT id,candidate_type,candidate_source,candidate_id,amount_match,order_id_match FROM bank_reconciliation_matches WHERE mutation_id=$1 AND status='approved' FOR UPDATE",[mutationId]);
  if(others.rows.length!==1||others.rows[0].candidate_type!=="customer_portal_payment"||
      others.rows[0].candidate_source!=="public.payments"||String(others.rows[0].candidate_id)!==String(input.paymentId)||
      !others.rows[0].amount_match||!others.rows[0].order_id_match)throw review("bank mutation approval ambiguous");
  const key="customer_portal:payment:"+input.paymentId;
  const batchIdentity=await client.query(`SELECT b.id FROM customer_portal_settlement_batches b
    WHERE b.canonical_bank_mutation_id=$1 OR b.canonical_key=$2 OR EXISTS
      (SELECT 1 FROM customer_portal_settlement_items i WHERE i.settlement_id=b.id AND i.payment_id=$3)
    FOR UPDATE OF b`,[mutationId,key,input.paymentId]);
  const existing=await client.query(`SELECT b.*,i.payment_id,i.gross_amount AS item_gross,i.status AS item_status,
    b.settlement_date::text AS bank_date
    FROM customer_portal_settlement_batches b JOIN customer_portal_settlement_items i ON i.settlement_id=b.id
    WHERE i.payment_id=$1 OR b.canonical_bank_mutation_id=$2 OR b.canonical_key=$3 FOR UPDATE OF b,i`,[input.paymentId,mutationId,key]);
  const prior=existing.rows[0];
  if(existing.rows.length>1||batchIdentity.rows.length!==existing.rows.length||prior&&String(batchIdentity.rows[0]?.id)!==String(prior.id))throw review("settlement identity ambiguous or orphaned");
  if(prior){
    if(prior.company_id!==input.companyId||prior.provider_code!==input.providerCode||
      String(prior.bank_account_id)!==String(input.config.bankAccountId)||prior.bank_date!==m.bank_date||
      Number(prior.payment_id)!==input.paymentId||prior.canonical_key!==key||
      prior.canonical_bank_mutation_id!==mutationId||prior.status!=="reconciled"||prior.item_status!=="active"||
      Number(prior.item_gross)!==a.g||Number(prior.gross_amount)!==a.g||Number(prior.mdr_amount)!==a.mdr||
      Number(prior.fixed_fee_amount)!==a.fixed||Number(prior.fee_tax_amount)!==a.tax||Number(prior.net_amount)!==a.net||
      !prior.settlement_journal_id||m.journal_entry_id!==prior.settlement_journal_id||
      m.original_journal!==prior.settlement_journal_id||m.linked_transaction_type!=="customer_portal_payment"||
      m.linked_transaction_id!==input.paymentId||m.original_linked_type!=="customer_portal_payment"||
      m.original_linked_id!==input.paymentId||m.status!=="approved"||m.accounting_posted!==true) throw review("settlement replay conflict");
  }else assertUnposted(m);
  const journalEntryId=await postCustomerPortalSettlementAtomic(drizzle(client) as unknown as AtomicPostingClient,{
    companyId:input.companyId,paymentId:input.paymentId,mutationId,bankAccountId:input.config.bankAccountId,
    bankCoaId:input.config.accountIds.RECEIVING_BANK??0,feeCoaId:input.config.accountIds.MDR_EXPENSE??0,
    providerCode:input.providerCode,settlementDate:m.bank_date,gross:a.g,net:a.net,fee:a.fee,actor:m.approved_by,
  });
  if(prior&&prior.settlement_journal_id!==journalEntryId)throw review("settlement journal replay conflict");
  let settlementId=Number(prior?.id);
  if(!prior){
    const b=await client.query(`INSERT INTO customer_portal_settlement_batches
      (company_id,provider_code,bank_account_id,settlement_date,gross_amount,mdr_amount,fixed_fee_amount,fee_tax_amount,
       net_amount,status,settlement_journal_id,canonical_bank_mutation_id,canonical_key,cp022_admitted)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'reconciled',$10,$11,$12,true) RETURNING id`,
      [input.companyId,input.providerCode,String(input.config.bankAccountId),m.bank_date,a.g,a.mdr,a.fixed,a.tax,a.net,journalEntryId,mutationId,key]);
    settlementId=Number(b.rows[0].id);
    await client.query("INSERT INTO customer_portal_settlement_items(settlement_id,payment_id,gross_amount) VALUES($1,$2,$3)",[settlementId,input.paymentId,a.g]);
    await client.query(`UPDATE bank_mutations SET status='approved',accounting_posted=true,journal_entry_id=$2,
      reconciliation_status='MATCHED',linked_transaction_type='customer_portal_payment',linked_transaction_id=$3,updated_at=NOW()
      WHERE id=$1`,[mutationId,journalEntryId,input.paymentId]);
    await client.query(`UPDATE bank_mutation_imports SET status='IMPORTED',journal_entry_id=$2,
      reconciliation_status='MATCHED',linked_transaction_type='customer_portal_payment',linked_transaction_id=$3
      WHERE id=$1`,[m.original_id,journalEntryId,input.paymentId]);
    await client.query(`INSERT INTO bank_reconciliation_audit(mutation_id,action,actor,meta)
      VALUES($1,'CUSTOMER_PORTAL_SETTLEMENT_POSTED',$2,jsonb_build_object('payment_id',$3::int,'journal_id',$4::int))`,
      [mutationId,m.approved_by,input.paymentId,journalEntryId]);
  }
  return {settlementId,journalEntryId,publicMutationId:mutationId,skipped:!!prior,grossAmount:a.g,mdrAmount:a.mdr,netAmount:a.net};
}
