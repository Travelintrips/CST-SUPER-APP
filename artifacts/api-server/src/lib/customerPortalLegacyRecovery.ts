import {createHash} from "node:crypto";
import type {PoolClient} from "pg";
import {triageCustomerPortalLegacySettlements} from "./customerPortalLegacyTriage.js";
type Client=Pick<PoolClient,"query">;
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
// Evidence is hashed inside PostgreSQL; identifiers / flags in the triage are
// the only information returned. This is NOT a backup or an authorization.
// Include linked rows even if their source tenant is different, but return
// only the opaque combined digest. Triage first verifies source visibility.
const sourceHashSql=`
WITH b AS (
 SELECT x.*,CASE WHEN canonical_key ~ '^customer_portal:payment:[1-9][0-9]{0,9}$'
 THEN CASE WHEN split_part(canonical_key,':',3)::bigint<=2147483647 THEN split_part(canonical_key,':',3)::int END END payment_id
 FROM public.customer_portal_settlement_batches x WHERE company_id=$1 AND NOT cp022_admitted
), p AS (SELECT x.* FROM public.payments x WHERE x.id IN(SELECT payment_id FROM b)),
m AS (SELECT x.* FROM public.bank_mutations x WHERE x.id IN(SELECT canonical_bank_mutation_id FROM b)),
j AS (SELECT x.* FROM public.accounting_entries x WHERE x.id IN(SELECT settlement_journal_id FROM b)
 OR (x.source::text='sales_payment' AND x.source_id IN(SELECT payment_id FROM b))
 OR (x.source_module='customer_portal' AND x.source_payment_id IN(SELECT payment_id FROM b))),
i AS (SELECT x.* FROM public.bank_mutation_imports x WHERE x.id IN(SELECT import_row_id FROM m)
 OR x.journal_entry_id IN(SELECT settlement_journal_id FROM b)
 OR (x.linked_transaction_type LIKE 'customer_portal%' AND x.linked_transaction_id IN(SELECT payment_id FROM b))),
evidence AS (
 SELECT 'batch:'||id key,to_jsonb(b) data FROM b
 UNION ALL SELECT 'sibling:'||x.id,to_jsonb(x) FROM public.customer_portal_settlement_batches x WHERE x.canonical_bank_mutation_id IN(SELECT canonical_bank_mutation_id FROM b)
 UNION ALL SELECT 'item:'||x.id,to_jsonb(x) FROM public.customer_portal_settlement_items x WHERE x.settlement_id IN(SELECT id FROM b) OR x.payment_id IN(SELECT payment_id FROM b)
 UNION ALL SELECT 'payment:'||id,to_jsonb(p) FROM p
 UNION ALL SELECT 'invoice:'||x.id,to_jsonb(x) FROM public.sales_documents x WHERE x.id IN(SELECT ref_id FROM p WHERE ref_kind::text='sales')
 UNION ALL SELECT 'event:'||x.id,to_jsonb(x) FROM public.customer_payment_finance_events x WHERE x.source_project='customer_portal' AND x.source_payment_id IN(SELECT payment_id FROM b)
 UNION ALL SELECT 'processing:'||x.id,to_jsonb(x) FROM public.customer_finance_processing x WHERE x.source_project='customer_portal' AND x.source_payment_id IN(SELECT payment_id FROM b)
 UNION ALL SELECT 'mutation:'||id,to_jsonb(m) FROM m
 UNION ALL SELECT 'import:'||id,to_jsonb(i) FROM i
 UNION ALL SELECT 'import_batch:'||x.id,to_jsonb(x) FROM public.bank_mutation_import_batches x WHERE x.id IN(SELECT import_batch_id FROM i)
 UNION ALL SELECT 'match:'||x.id,to_jsonb(x) FROM public.bank_reconciliation_matches x WHERE x.mutation_id IN(SELECT canonical_bank_mutation_id FROM b) OR (x.candidate_type='customer_portal_payment' AND x.candidate_id IN(SELECT payment_id::text FROM b))
 UNION ALL SELECT 'audit:'||x.id,to_jsonb(x) FROM public.bank_reconciliation_audit x WHERE x.mutation_id IN(SELECT canonical_bank_mutation_id FROM b)
 UNION ALL SELECT 'journal:'||id,to_jsonb(j) FROM j
 UNION ALL SELECT 'line:'||x.id,to_jsonb(x) FROM public.accounting_entry_lines x WHERE x.entry_id IN(SELECT id FROM j)
 UNION ALL SELECT 'ledger:'||x.id,to_jsonb(x) FROM public.ledger_events x WHERE x.entry_id IN(SELECT id FROM j) OR x.ledger_entry_id IN(SELECT id FROM j)
)
SELECT encode(sha256(convert_to(COALESCE(jsonb_agg(jsonb_build_array(key,data) ORDER BY key)::text,'[]'),'UTF8')),'hex') AS fingerprint FROM evidence`;
const requirements=(status:string)=>status==="HOLD_PAYMENT_EVIDENCE"?["ORIGINAL_PAYMENT","INVOICE_AND_FINANCE_EVENT","INDEPENDENT_BANK_STATEMENT"]:
 status==="HOLD_JOURNAL_EVIDENCE"?["ORIGINAL_JOURNAL","REVERSAL_LINEAGE","PERIOD_AND_AR_GL_REVIEW","INDEPENDENT_BANK_STATEMENT"]:
 status==="HOLD_BANK_EVIDENCE"?["ORIGINAL_BANK_STATEMENT","EXACT_IMPORT_AND_REFERENCE","PAYMENT_AND_JOURNAL_LINEAGE"]:
 status==="QUARANTINE_CANDIDATE"||status==="QUARANTINED_NOT_RECONCILED"?["HISTORICAL_SOURCE_EVIDENCE","GROUP_REVIEW","INDEPENDENT_BANK_STATEMENT"]:
 ["FULL_SOURCE_LINEAGE","INDEPENDENT_BANK_STATEMENT","MANUAL_RECONCILIATION"];
export async function prepareCustomerPortalLegacyRecovery(client:Client,companyId:number){
 if(companyId!==1)throw Error("CP025_REVIEW_REQUIRED: scope");
 const triage=await triageCustomerPortalLegacySettlements(client,companyId);
 const fingerprint=(await client.query(sourceHashSql,[companyId])).rows[0]?.fingerprint;
 if(typeof fingerprint!=="string"||!/^[a-f0-9]{64}$/.test(fingerprint))throw Error("CP025_REVIEW_REQUIRED: fingerprint");
 const groups=triage.groups.map(g=>({key:g.key,mutationId:g.mutationId,status:g.status,batchIds:g.batches.map(b=>b.batchId),
  requiredEvidence:requirements(g.status),decision:"HOLD" as const,mayModify:false}));
 const payload={version:"CP025_V1",scope:"customer_portal_legacy_recovery_plan",companyId,sourceFingerprint:fingerprint,groups,summary:triage.summary,release:"HOLD" as const,
  financialReconciliationProven:false,approvalAllowed:false,mutationAllowed:false,
  prerequisites:["INDEPENDENT_ORIGINAL_EVIDENCE","VERIFIED_BACKUP_AND_RESTORE_FOR_TARGET","REVIEWED_AR_GL_AND_BANK_IMPACT","FINANCE_OWNER_MAINTENANCE_APPROVAL","EXACT_CANDIDATE_AND_SCOPE","AUTHORIZED_DEPLOYMENT_WINDOW"]};
 return {...payload,manifestDigest:digest(payload)};
}
// The digest detects stale snapshots. It is not a signature, OTP or permission.
export async function verifyCustomerPortalLegacyRecoverySnapshot(client:Client,companyId:number,expectedDigest:string){
 if(typeof expectedDigest!=="string"||!/^[a-f0-9]{64}$/.test(expectedDigest))throw Error("CP025_REVIEW_REQUIRED: invalid digest");
 const fresh=await prepareCustomerPortalLegacyRecovery(client,companyId);
 if(fresh.manifestDigest!==expectedDigest)throw Error("CP025_REVIEW_REQUIRED: stale snapshot");
 return {scope:fresh.scope,companyId,manifestDigest:expectedDigest,snapshotMatches:true,approvalAllowed:false,mutationAllowed:false,release:"HOLD"};
}
