import {createHash} from "node:crypto";
import type {PoolClient} from "pg";
type Client=Pick<PoolClient,"query">;
const reject=(reason:string)=>new Error("CP023_REVIEW_REQUIRED: "+reason);
const validId=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
type Evidence={
 batchId:string; mutationId:number; groupOtherCompany:boolean; admitted:boolean; status:string;
 paymentId:number|null; journalId:number|null; itemCount:number; paymentItem:boolean;
 paymentExists:boolean; eventExists:boolean; processingExists:boolean; journalExists:boolean;
 cpJournal:boolean; ledgerExists:boolean; importEvidence:boolean; cpBank:boolean; bankExists:boolean;
 externalPaymentJournal:boolean; batchHash:string; bankHash:string|null; auditHash:string|null; matchHash:string|null;
};
// No raw bank descriptions, personal data, or other-company records leave this query.
// Full hashes of the linked evidence make the Owner's review stale on any change.
const evidenceSql=`
WITH b AS (
 SELECT b.*,CASE WHEN canonical_key ~ '^customer_portal:payment:[1-9][0-9]{0,9}$'
 THEN CASE WHEN split_part(canonical_key,':',3)::bigint<=2147483647
 THEN split_part(canonical_key,':',3)::integer END END AS payment_id
 FROM public.customer_portal_settlement_batches b
 WHERE company_id=$1 AND canonical_bank_mutation_id IS NOT NULL
 AND ($2::int IS NULL OR canonical_bank_mutation_id=$2)
)
SELECT b.id::text AS "batchId", b.canonical_bank_mutation_id AS "mutationId",
 EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches x WHERE x.canonical_bank_mutation_id=b.canonical_bank_mutation_id AND x.company_id IS DISTINCT FROM b.company_id) AS "groupOtherCompany",
 b.cp022_admitted AS admitted,b.status,b.payment_id AS "paymentId",b.settlement_journal_id AS "journalId",
 (SELECT count(*)::int FROM public.customer_portal_settlement_items i WHERE i.settlement_id=b.id) AS "itemCount",
 EXISTS(SELECT 1 FROM public.customer_portal_settlement_items i WHERE i.payment_id=b.payment_id) AS "paymentItem",
 EXISTS(SELECT 1 FROM public.payments p WHERE p.id=b.payment_id) AS "paymentExists",
 EXISTS(SELECT 1 FROM public.customer_payment_finance_events e WHERE e.source_project='customer_portal' AND e.source_payment_id=b.payment_id) AS "eventExists",
 EXISTS(SELECT 1 FROM public.customer_finance_processing p WHERE p.source_project='customer_portal' AND p.source_payment_id=b.payment_id) AS "processingExists",
 EXISTS(SELECT 1 FROM public.accounting_entries a WHERE a.id=b.settlement_journal_id) AS "journalExists",
 EXISTS(SELECT 1 FROM public.accounting_entries a WHERE
 (a.source::text='sales_payment' AND a.source_id=b.payment_id)
 OR (a.source_module='customer_portal' AND a.source_payment_id=b.payment_id)) AS "cpJournal",
 EXISTS(SELECT 1 FROM public.accounting_entries a WHERE a.source_payment_id=b.payment_id AND a.source_module IS DISTINCT FROM 'customer_portal' AND a.source::text<>'sales_payment') AS "externalPaymentJournal",
 EXISTS(SELECT 1 FROM public.ledger_events l WHERE l.entry_id=b.settlement_journal_id OR l.ledger_entry_id=b.settlement_journal_id) AS "ledgerExists",
 EXISTS(SELECT 1 FROM public.bank_mutation_imports i WHERE i.journal_entry_id=b.settlement_journal_id OR (i.linked_transaction_type LIKE 'customer_portal%' AND i.linked_transaction_id=b.payment_id)) AS "importEvidence",
 m.id IS NOT NULL AS "bankExists",
 ((m.id IS NOT NULL AND m.company_id IS DISTINCT FROM b.company_id) OR COALESCE(m.linked_transaction_type LIKE 'customer_portal%',false)
 OR COALESCE(m.source_module='customer_portal',false) OR COALESCE(m.matched_payment_id=b.payment_id,false)
 OR EXISTS(SELECT 1 FROM public.bank_reconciliation_matches r WHERE r.mutation_id=b.canonical_bank_mutation_id AND r.candidate_type LIKE 'customer_portal%')
 OR EXISTS(SELECT 1 FROM public.bank_reconciliation_audit r WHERE r.mutation_id=b.canonical_bank_mutation_id AND r.action LIKE 'CUSTOMER_PORTAL%')) AS "cpBank",
 encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex') AS "batchHash",
 CASE WHEN m.id IS NOT NULL THEN encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex') END AS "bankHash",
 (SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(r) ORDER BY r.id)::text,'UTF8')),'hex') FROM public.bank_reconciliation_audit r WHERE r.mutation_id=b.canonical_bank_mutation_id) AS "auditHash",
 (SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(r) ORDER BY r.id)::text,'UTF8')),'hex') FROM public.bank_reconciliation_matches r WHERE r.mutation_id=b.canonical_bank_mutation_id) AS "matchHash"
FROM b LEFT JOIN public.bank_mutations m ON m.id=b.canonical_bank_mutation_id
ORDER BY b.canonical_bank_mutation_id,b.id`;
const eligible=(r:Evidence)=>!r.groupOtherCompany&&!r.admitted&&r.status==="posted"&&r.paymentId!==null&&
 r.journalId!==null&&r.itemCount===0&&!r.paymentItem&&!r.paymentExists&&!r.eventExists&&!r.processingExists&&
 !r.journalExists&&!r.cpJournal&&!r.ledgerExists&&!r.importEvidence&&!r.cpBank&&r.auditHash!==null;
const digest=(rows:Evidence[])=>createHash("sha256").update(JSON.stringify(rows)).digest("hex");
export async function auditCustomerPortalLegacySettlements(client:Client,companyId:number,mutationId?:number){
 if(companyId!==1||(mutationId!==undefined&&!validId(mutationId)))throw reject("scope");
 // A tenant-filtered source view cannot certify that an apparently missing
 // payment or sibling truly does not exist. Do not elevate or bypass RLS.
 const visibility=await client.query(`SELECT bool_or(row_security_active(x::regclass)) AS filtered
 FROM unnest(ARRAY['public.accounting_entries','public.bank_mutation_imports','public.bank_mutations',
 'public.bank_reconciliation_audit','public.bank_reconciliation_matches','public.customer_finance_processing',
 'public.customer_payment_finance_events','public.customer_portal_settlement_batches','public.customer_portal_settlement_items',
 'public.ledger_events','public.payments']) x`);
 if(visibility.rows[0]?.filtered!==false)throw reject("incomplete source visibility");
 const result=await client.query<Evidence>(evidenceSql,[companyId,mutationId??null]);
 const byGroup=new Map<number,Evidence[]>();
 for(const r of result.rows){const group=byGroup.get(r.mutationId)??[]; group.push(r);byGroup.set(r.mutationId,group)}
 const ledger=await client.query(`SELECT q.mutation_id AS "mutationId",q.group_digest AS digest,q.batch_count AS "batchCount",
 ARRAY(SELECT i.batch_id::text FROM public.customer_portal_legacy_quarantine_items i WHERE i.mutation_id=q.mutation_id AND i.company_id=q.company_id ORDER BY i.batch_id) AS "batchIds"
 FROM public.customer_portal_legacy_quarantines q WHERE company_id=$1 AND ($2::int IS NULL OR mutation_id=$2)`,[companyId,mutationId??null]);
 const review=new Map<number,{digest:string;batchCount:number;batchIds:string[]}>(ledger.rows.map(r=>[r.mutationId,r]));
 const groups=Array.from(byGroup,([id,rows])=>{
   const d=digest(rows), prior=review.get(id), ids=rows.map(r=>r.batchId);
   const orphanCount=rows.filter(r=>r.itemCount===0).length;
   const canQuarantine=validId(id)&&rows.every(eligible);
   const status=prior?(prior.digest===d&&prior.batchCount===ids.length&&JSON.stringify(prior.batchIds)===JSON.stringify(ids)&&canQuarantine?"QUARANTINED_REVIEW_ONLY":"STALE_QUARANTINE"):canQuarantine?"ELIGIBLE_REVIEW_ONLY":"MANUAL_REVIEW";
   return {mutationId:id,digest:d,batchIds:ids,orphanCount,duplicate:rows.length>1,status,evidence:rows};
 }).filter(g=>g.duplicate||g.orphanCount>0||review.has(g.mutationId));
 return {groups,orphanBatches:groups.reduce((n,g)=>n+g.orphanCount,0),
  duplicateGroups:groups.filter(g=>g.duplicate).length,
  reviewedGroups:groups.filter(g=>g.status==="QUARANTINED_REVIEW_ONLY").length,
  unreviewedOrphanBatches:groups.filter(g=>g.status!=="QUARANTINED_REVIEW_ONLY").reduce((n,g)=>n+g.orphanCount,0),
  unreviewedDuplicateGroups:groups.filter(g=>g.duplicate&&g.status!=="QUARANTINED_REVIEW_ONLY").length,
  staleGroups:groups.filter(g=>g.status==="STALE_QUARANTINE").length,
  // Quarantine is NOT proof of financial reconciliation or permission to reuse the bank mutation.
  financialReconciliationProven:false};
}
export async function quarantineCustomerPortalLegacyGroup(client:Client,review:{companyId:number;ownerId:string;mutationId:number;expectedDigest:string;reason:string;decision:string}){
 const {companyId,ownerId,mutationId,expectedDigest,reason,decision}=review;
 if(companyId!==1||!validId(mutationId)||typeof ownerId!=="string"||!ownerId.trim()||
 typeof expectedDigest!=="string"||!/^[a-f0-9]{64}$/.test(expectedDigest)||typeof reason!=="string"||
 reason.trim().length<4||reason.trim().length>300||decision!=="QUARANTINE_ONLY")throw reject("invalid reviewed decision");
 // Caller MUST use one READ COMMITTED transaction. Freeze evidence (including
 // absent-row inserts) before rereading. Fail closed on locks/permissions;
 // no runtime role escalation or weaker fallback, no worker.
 await client.query("SAVEPOINT cp023_quarantine_guard");
 if((await client.query("SHOW transaction_isolation")).rows[0].transaction_isolation!=="read committed")throw reject("transaction isolation");
 await client.query("SET LOCAL lock_timeout='2s'");
 await client.query("SELECT pg_advisory_xact_lock(23023,$1)",[mutationId]);
 await client.query(`LOCK TABLE public.accounting_entries,public.bank_mutation_imports,public.bank_mutations,
 public.bank_reconciliation_audit,public.bank_reconciliation_matches,public.customer_finance_processing,
 public.customer_payment_finance_events,public.customer_portal_settlement_batches,public.customer_portal_settlement_items,
 public.ledger_events,public.payments IN SHARE MODE`);
 const audit=await auditCustomerPortalLegacySettlements(client,companyId,mutationId);
 const g=audit.groups[0];
 if(!g||g.digest!==expectedDigest)throw reject("stale evidence");
 if(g.status==="QUARANTINED_REVIEW_ONLY"){await client.query("RELEASE SAVEPOINT cp023_quarantine_guard");return {mutationId,status:g.status,replay:true,batchCount:g.batchIds.length}}
 if(g.status!=="ELIGIBLE_REVIEW_ONLY")throw reject("ambiguous or incompatible evidence");
 await client.query(`INSERT INTO public.customer_portal_legacy_quarantines(mutation_id,company_id,group_digest,batch_count,snapshot,owner_id,reason)
 VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)`,[mutationId,companyId,g.digest,g.batchIds.length,JSON.stringify(g.evidence),ownerId,reason.trim()]);
 const inserted=await client.query(`INSERT INTO public.customer_portal_legacy_quarantine_items(batch_id,company_id,mutation_id)
 SELECT x,$2,$3 FROM unnest($1::bigint[]) x`,[g.batchIds,companyId,mutationId]);
 if(inserted.rowCount!==g.batchIds.length)throw reject("partial group");
 await client.query("RELEASE SAVEPOINT cp023_quarantine_guard");
 return {mutationId,status:"QUARANTINED_REVIEW_ONLY",replay:false,batchCount:g.batchIds.length};
}
