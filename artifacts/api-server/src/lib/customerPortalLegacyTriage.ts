import type {PoolClient} from "pg";
import {auditCustomerPortalLegacySettlements} from "./customerPortalLegacyRepair.js";
type Client=Pick<PoolClient,"query">;
type Row={batchId:string;mutationId:number|null;groupOtherCompany:boolean;groupSize:number;itemCount:number;itemExact:boolean;
 paymentPresent:boolean;paymentExact:boolean;invoicePresent:boolean;invoiceExact:boolean;eventExact:boolean;processingExact:boolean;
 bankPresent:boolean;bankDirectionExact:boolean;bankAmountExact:boolean;bankAccountExact:boolean;bankDateExact:boolean;importExact:boolean;approvalExact:boolean;
 journalPresent:boolean;journalPosted:boolean;journalVoided:boolean;journalIdentityExact:boolean;journalLinesExact:boolean;};
const findingCodes=[
 "MUTATION_LINK_MISSING","CROSS_COMPANY_GROUP","DUPLICATE_MUTATION","ORPHAN_BATCH","ITEM_MISMATCH",
 "PAYMENT_MISSING","PAYMENT_MISMATCH","INVOICE_MISSING","INVOICE_MISMATCH","FINANCE_EVENT_UNVERIFIED","PROCESSING_UNVERIFIED",
 "BANK_MUTATION_MISSING","BANK_DIRECTION_MISMATCH","BANK_AMOUNT_MISMATCH","BANK_ACCOUNT_MISMATCH","BANK_DATE_MISMATCH",
 "INDEPENDENT_BANK_IMPORT_UNVERIFIED","BANK_APPROVAL_UNVERIFIED","JOURNAL_MISSING","JOURNAL_VOIDED","JOURNAL_NOT_POSTED",
 "JOURNAL_PROVENANCE_UNVERIFIED","JOURNAL_LINES_MISMATCH","RECONCILIATION_NOT_CERTIFIED"
] as const;
type Finding=typeof findingCodes[number];
const reject=(why:string)=>Error("CP024_REVIEW_REQUIRED: "+why);
// This query reports evidence flags only. It never infers a financial link from
// amount or name, returns bank descriptions, or certifies historical settlement.
const sql=`
WITH b AS (
 SELECT b.*,CASE WHEN canonical_key ~ '^customer_portal:payment:[1-9][0-9]{0,9}$'
 THEN CASE WHEN split_part(canonical_key,':',3)::bigint<=2147483647 THEN split_part(canonical_key,':',3)::int END END payment_id
 FROM public.customer_portal_settlement_batches b WHERE company_id=$1 AND NOT cp022_admitted
)
SELECT b.id::text "batchId",b.canonical_bank_mutation_id "mutationId",
 EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches s WHERE s.canonical_bank_mutation_id=b.canonical_bank_mutation_id AND s.company_id IS DISTINCT FROM b.company_id) "groupOtherCompany",
 (SELECT count(*)::int FROM public.customer_portal_settlement_batches s WHERE s.canonical_bank_mutation_id=b.canonical_bank_mutation_id AND s.company_id=b.company_id) "groupSize",
 items.n "itemCount",COALESCE(items.n=1 AND items.exact=1,false) "itemExact",
 p.id IS NOT NULL "paymentPresent",
 COALESCE(p.company_id=b.company_id AND p.status::text='paid' AND p.ref_kind::text='sales' AND p.amount=b.gross_amount,false) "paymentExact",
 d.id IS NOT NULL "invoicePresent",COALESCE(d.company_id=b.company_id AND d.invoice_status::text='invoiced' AND d.status::text<>'cancelled',false) "invoiceExact",
 COALESCE(ev.n=1 AND ev.provider_reference IS NOT NULL AND length(trim(ev.provider_reference))>0,false) "eventExact",
 (SELECT count(*)=1 FROM public.customer_finance_processing x WHERE x.source_project='customer_portal' AND x.source_payment_id=b.payment_id AND x.event_type='payment_confirmed' AND x.status='posted') "processingExact",
 m.id IS NOT NULL "bankPresent",COALESCE(m.direction='IN',false) "bankDirectionExact",
 COALESCE(m.amount=b.net_amount AND m.credit_amount=b.net_amount AND m.debit_amount=0,false) "bankAmountExact",
 COALESCE(m.company_id=b.company_id AND m.bank_account_id=b.bank_account_id,false) "bankAccountExact",
 COALESCE(m.transaction_date=b.settlement_date::text,false) "bankDateExact",
 COALESCE(m.source='bank_import' AND m.company_id=b.company_id AND ib.company_id=b.company_id
  AND m.bank_account_id=b.bank_account_id AND i.bank_account_id::text=b.bank_account_id
  AND m.direction='IN' AND m.amount=b.net_amount AND m.credit_amount=b.net_amount AND m.debit_amount=0
  AND i.credit=b.net_amount AND i.debit=0 AND i.unique_key=m.mutation_key AND length(i.unique_key)>0
  AND i.transaction_date::text=m.transaction_date AND m.transaction_date=b.settlement_date::text
  AND i.status NOT IN ('REJECTED','DUPLICATE') AND ev.n=1
  AND ev.provider_reference=ANY(regexp_split_to_array(i.description,'[^A-Za-z0-9_-]+')),false) "importExact",
 COALESCE(m.approved_at IS NOT NULL AND length(trim(m.approved_by))>0
  AND (SELECT count(*)=1 FROM public.bank_reconciliation_matches r WHERE r.mutation_id=m.id AND r.status='approved')
  AND (SELECT count(*)=1 FROM public.bank_reconciliation_matches r WHERE r.status='approved' AND r.candidate_type='customer_portal_payment' AND r.candidate_source='public.payments' AND r.candidate_id=b.payment_id::text)
  AND (SELECT count(*)=1 FROM public.bank_reconciliation_matches r WHERE r.mutation_id=m.id AND r.status='approved'
   AND r.candidate_type='customer_portal_payment' AND r.candidate_source='public.payments'
   AND r.candidate_id=b.payment_id::text AND r.amount_match AND r.order_id_match)
  AND (SELECT count(*)=1 FROM public.bank_reconciliation_audit r WHERE r.mutation_id=m.id
   AND r.action='CUSTOMER_PORTAL_SETTLEMENT_EVIDENCE_APPROVED' AND r.actor=m.approved_by
   AND r.meta->>'payment_id'=b.payment_id::text AND r.meta->>'source'='public.payments'),false) "approvalExact",
 a.id IS NOT NULL "journalPresent",COALESCE(a.status::text='posted',false) "journalPosted",
 COALESCE(a.status::text='voided' OR a.is_voided OR a.is_reversed,false) "journalVoided",
 COALESCE(a.company_id=b.company_id AND a.source::text='sales_payment' AND a.source_id=b.payment_id
  AND a.source_module='customer_portal' AND a.source_event_id='customer_portal:payment:'||b.payment_id||':bank_mutation:'||b.canonical_bank_mutation_id
  AND a.date=b.settlement_date,false) "journalIdentityExact",
 COALESCE(a.total_debit=b.gross_amount AND a.total_credit=b.gross_amount AND lines.n>0
  AND lines.company_exact AND lines.debit=a.total_debit AND lines.credit=a.total_credit,false) "journalLinesExact"
FROM b
LEFT JOIN LATERAL(SELECT count(*)::int n,count(*) FILTER(WHERE i.payment_id=b.payment_id AND i.gross_amount=b.gross_amount AND i.status='active')::int exact FROM public.customer_portal_settlement_items i WHERE i.settlement_id=b.id) items ON true
LEFT JOIN public.payments p ON p.id=b.payment_id
LEFT JOIN public.sales_documents d ON p.ref_kind::text='sales' AND d.id=p.ref_id
LEFT JOIN LATERAL(SELECT count(*)::int n,min(e.provider_reference) provider_reference FROM public.customer_payment_finance_events e
 WHERE e.source_project='customer_portal' AND e.source_payment_id=b.payment_id AND e.company_id=b.company_id
 AND e.event_type='payment_confirmed' AND e.sales_document_id=p.ref_id AND e.amount=b.gross_amount
 AND e.currency='IDR' AND e.payment_provider=b.provider_code) ev ON true
LEFT JOIN public.bank_mutations m ON m.id=b.canonical_bank_mutation_id
LEFT JOIN public.bank_mutation_imports i ON i.id=m.import_row_id AND i.import_batch_id=m.import_batch_id
LEFT JOIN public.bank_mutation_import_batches ib ON ib.id=i.import_batch_id
LEFT JOIN public.accounting_entries a ON a.id=b.settlement_journal_id
LEFT JOIN LATERAL(SELECT count(*)::int n,bool_and(l.company_id=b.company_id) company_exact,sum(l.debit) debit,sum(l.credit) credit
 FROM public.accounting_entry_lines l WHERE l.entry_id=a.id) lines ON true
ORDER BY b.id`;
function classify(r:Row):Finding[]{
 const f:Finding[]=[];
 const add=(condition:boolean,code:Finding)=>{if(condition)f.push(code)};
 add(r.mutationId===null,"MUTATION_LINK_MISSING");add(r.groupOtherCompany,"CROSS_COMPANY_GROUP");add(r.groupSize>1,"DUPLICATE_MUTATION");
 add(r.itemCount===0,"ORPHAN_BATCH");add(r.itemCount>0&&!r.itemExact,"ITEM_MISMATCH");
 add(!r.paymentPresent,"PAYMENT_MISSING");add(r.paymentPresent&&!r.paymentExact,"PAYMENT_MISMATCH");
 add(!r.invoicePresent,"INVOICE_MISSING");add(r.invoicePresent&&!r.invoiceExact,"INVOICE_MISMATCH");
 add(!r.eventExact,"FINANCE_EVENT_UNVERIFIED");add(!r.processingExact,"PROCESSING_UNVERIFIED");
 add(!r.bankPresent,"BANK_MUTATION_MISSING");add(r.bankPresent&&!r.bankDirectionExact,"BANK_DIRECTION_MISMATCH");
 add(r.bankPresent&&!r.bankAmountExact,"BANK_AMOUNT_MISMATCH");add(r.bankPresent&&!r.bankAccountExact,"BANK_ACCOUNT_MISMATCH");
 add(r.bankPresent&&!r.bankDateExact,"BANK_DATE_MISMATCH");add(!r.importExact,"INDEPENDENT_BANK_IMPORT_UNVERIFIED");add(!r.approvalExact,"BANK_APPROVAL_UNVERIFIED");
 add(!r.journalPresent,"JOURNAL_MISSING");add(r.journalPresent&&r.journalVoided,"JOURNAL_VOIDED");
 add(r.journalPresent&&!r.journalPosted&&!r.journalVoided,"JOURNAL_NOT_POSTED");
 add(r.journalPresent&&!r.journalIdentityExact,"JOURNAL_PROVENANCE_UNVERIFIED");add(r.journalPresent&&!r.journalLinesExact,"JOURNAL_LINES_MISMATCH");
 // Even complete structural flags do not substitute for independent reviewed accounting reconciliation.
 add(f.length===0,"RECONCILIATION_NOT_CERTIFIED");return f;
}
export async function triageCustomerPortalLegacySettlements(client:Client,companyId:number){
 if(companyId!==1)throw reject("scope");
 // Must run in a single REPEATABLE READ transaction; audit uses several reads.
 if((await client.query("SHOW transaction_isolation")).rows[0].transaction_isolation!=="repeatable read")throw reject("consistent snapshot required");
 const visibility=await client.query(`SELECT bool_or(row_security_active(x::regclass)) AS filtered
 FROM unnest(ARRAY['public.sales_documents','public.accounting_entry_lines','public.bank_mutation_import_batches']) x`);
 if(visibility.rows[0]?.filtered!==false)throw reject("incomplete additional source visibility");
 const quarantine=await auditCustomerPortalLegacySettlements(client,companyId);
 const reviewed=new Map(quarantine.groups.map(g=>[g.mutationId,g]));
 const result=await client.query<Row>(sql,[companyId]);
 const map=new Map<string,Row[]>();
 for(const r of result.rows){const key=r.mutationId===null?"batch:"+r.batchId:"mutation:"+r.mutationId;
  const group=map.get(key)??[];group.push(r);map.set(key,group)}
 const groups=Array.from(map,([key,rows])=>{
   const mutationId=rows[0].mutationId, prior=mutationId===null?undefined:reviewed.get(mutationId);
   const batches=rows.map(r=>({batchId:r.batchId,hasItem:r.itemCount>0,findings:classify(r)}));
   const has=(code:Finding)=>batches.some(b=>b.findings.includes(code));
   const duplicate=rows.some(r=>r.groupSize>1);
   const status=prior?.status==="STALE_QUARANTINE"?"HOLD_STALE_QUARANTINE":
    prior?.status==="QUARANTINED_REVIEW_ONLY"?"QUARANTINED_NOT_RECONCILED":
    prior?.status==="ELIGIBLE_REVIEW_ONLY"?"QUARANTINE_CANDIDATE":
    mutationId===null||rows.some(r=>r.groupOtherCompany)||duplicate||has("ITEM_MISMATCH")||has("ORPHAN_BATCH")?"HOLD_AMBIGUOUS_GROUP":
    has("PAYMENT_MISSING")||has("PAYMENT_MISMATCH")?"HOLD_PAYMENT_EVIDENCE":
    has("JOURNAL_VOIDED")||has("JOURNAL_MISSING")||has("JOURNAL_NOT_POSTED")?"HOLD_JOURNAL_EVIDENCE":
    has("BANK_MUTATION_MISSING")||has("INDEPENDENT_BANK_IMPORT_UNVERIFIED")||has("BANK_APPROVAL_UNVERIFIED")?"HOLD_BANK_EVIDENCE":
    "HOLD_MANUAL_RECONCILIATION";
   return {key,mutationId,duplicate,status,batches};
 });
 const batches=groups.flatMap(g=>g.batches);
 const count=(code:Finding)=>batches.filter(b=>b.findings.includes(code)).length;
 return {scope:"customer_portal_legacy_review",companyId,financialReconciliationProven:false,release:"HOLD",groups,
  summary:{totalBatches:batches.length,totalGroups:groups.length,duplicateGroups:groups.filter(g=>g.duplicate).length,
   orphanBatches:batches.filter(b=>!b.hasItem).length,batchesWithItem:batches.filter(b=>b.hasItem).length,
   missingPayments:count("PAYMENT_MISSING"),voidedJournals:count("JOURNAL_VOIDED"),unverifiedBankImport:count("INDEPENDENT_BANK_IMPORT_UNVERIFIED"),
   reviewedQuarantines:groups.filter(g=>g.status==="QUARANTINED_NOT_RECONCILED").length}};
}
