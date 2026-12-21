import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {auditCustomerPortalLegacySettlements as audit,quarantineCustomerPortalLegacyGroup as quarantine} from "../src/lib/customerPortalLegacyRepair.ts";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const {Client}=require("pg");
const dsn="postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture";
const file=async name=>readFile(new URL("../../../lib/db/migrations/"+name,import.meta.url),"utf8");
const connect=async()=>{const c=new Client({connectionString:dsn,ssl:false});await c.connect();return c};
const tx=async(c,fn)=>{await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");try{const r=await fn();await c.query("COMMIT");return r}catch(e){await c.query("ROLLBACK");throw e}};
const rejectTx=async(c,fn,expected)=>assert.rejects(tx(c,fn),expected);
const applyName="cp023-legacy-settlement-quarantine-DRAFT.sql",downName="cp023-rollback-DRAFT.sql";
const base=async c=>c.query(`
CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOSUPERUSER BYPASSRLS;
CREATE ROLE cp022_portal_producer NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE cp022_finance_consumer NOLOGIN NOSUPERUSER NOBYPASSRLS;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
CREATE TABLE public.customer_portal_settlement_batches(id bigint PRIMARY KEY,company_id int NOT NULL,canonical_bank_mutation_id int,canonical_key text UNIQUE,status text,settlement_journal_id int,cp022_admitted bool NOT NULL DEFAULT false);
CREATE UNIQUE INDEX cp022_admitted_bank_unique ON public.customer_portal_settlement_batches(canonical_bank_mutation_id) WHERE cp022_admitted;
CREATE TABLE public.customer_portal_settlement_items(id bigint PRIMARY KEY,settlement_id bigint REFERENCES public.customer_portal_settlement_batches(id),payment_id int);
CREATE TABLE public.payments(id int PRIMARY KEY,company_id int);
CREATE TABLE public.customer_payment_finance_events(id bigint PRIMARY KEY,source_project text,source_payment_id int);
CREATE TABLE public.customer_finance_processing(id bigint PRIMARY KEY,source_project text,source_payment_id int);
CREATE TABLE public.accounting_entries(id int PRIMARY KEY,company_id int,source text,source_id int,source_module text,source_payment_id bigint);
CREATE TABLE public.ledger_events(id bigint PRIMARY KEY,entry_id int,ledger_entry_id bigint);
CREATE TABLE public.bank_mutation_imports(id int PRIMARY KEY,journal_entry_id int,linked_transaction_type text,linked_transaction_id int);
CREATE TABLE public.bank_mutations(id int PRIMARY KEY,company_id int,linked_transaction_type text,source_module text,matched_payment_id int,source text,note text);
CREATE TABLE public.bank_reconciliation_matches(id int PRIMARY KEY,mutation_id int,candidate_type text,status text);
CREATE TABLE public.bank_reconciliation_audit(id int PRIMARY KEY,mutation_id int,action text);
INSERT INTO customer_portal_settlement_batches
 SELECT i,1,CASE WHEN i<=16 THEN 1000+(i-1)/2 ELSE 1000+i END,'customer_portal:payment:'||(2000+i),'posted',3000+i,false
 FROM generate_series(1,42) i;
-- 8 duplicate groups (16 rows), 26 singleton groups, 42 missing items, 17 missing bank rows.
INSERT INTO bank_mutations SELECT DISTINCT canonical_bank_mutation_id,1,NULL::text,NULL::text,NULL::int,'google_sheet','synthetic'
 FROM customer_portal_settlement_batches WHERE id<=25;
INSERT INTO bank_reconciliation_audit SELECT mutation,mutation,'UNRELATED_HISTORICAL_AUDIT' FROM
 (SELECT DISTINCT canonical_bank_mutation_id mutation FROM customer_portal_settlement_batches) x;
INSERT INTO accounting_entries SELECT 9000+i,1,'sport_center_payment',i,'sport_center',2000+i FROM generate_series(1,8) i;
INSERT INTO bank_reconciliation_matches SELECT i,mutation,'recon_rule','candidate' FROM
 (SELECT row_number() OVER(ORDER BY canonical_bank_mutation_id)::int i,canonical_bank_mutation_id mutation
 FROM (SELECT DISTINCT canonical_bank_mutation_id FROM customer_portal_settlement_batches) x) y WHERE i<=9;
`);
const immutableTables=["customer_portal_settlement_batches","customer_portal_settlement_items","payments","customer_payment_finance_events","customer_finance_processing","accounting_entries","ledger_events","bank_mutation_imports","bank_mutations","bank_reconciliation_matches","bank_reconciliation_audit"];
const fingerprint=async c=>Object.fromEntries(await Promise.all(immutableTables.map(async table=>[table,(await c.query("SELECT encode(sha256(convert_to(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'[]'),'UTF8')),'hex') h FROM public."+table+" t")).rows[0].h])));
const request=g=>({companyId:1,ownerId:"synthetic-owner",mutationId:g.mutationId,expectedDigest:g.digest,reason:"Synthetic reviewed evidence only",decision:"QUARANTINE_ONLY"});
test("CP023 exact synthetic audit, atomic quarantine, immutable financial history, concurrency, ACL and rollback",async()=>{
 assert.equal(process.env.GITHUB_ACTIONS,"true");
 const c=await connect();
 const second=await connect();
 try{
  assert.deepEqual((await c.query("SELECT current_database() db,current_user owner,current_setting('server_version_num')::int version")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture",version:170006});
  assert.equal((await c.query("SELECT to_regclass('public.customer_portal_settlement_batches') IS NULL clean")).rows[0].clean,true);
  await tx(c,()=>base(c));
  const ddl=await file(applyName),down=await file(downName);
  await tx(c,()=>c.query(ddl));
  await tx(c,()=>c.query(down));
  assert.equal((await c.query("SELECT to_regclass('public.customer_portal_legacy_quarantines') IS NULL gone")).rows[0].gone,true);
  await tx(c,()=>c.query(ddl));
  const first=await audit(c,1);
  assert.equal(first.groups.length,34);assert.equal(first.orphanBatches,42);assert.equal(first.duplicateGroups,8);
  assert.equal(first.groups.filter(g=>g.status==="ELIGIBLE_REVIEW_ONLY").length,34);
  assert.equal(first.groups.flatMap(g=>g.evidence).filter(r=>!r.bankExists).length,17);
  assert.equal(first.groups.flatMap(g=>g.evidence).filter(r=>r.externalPaymentJournal).length,8);
  assert.equal(first.groups.flatMap(g=>g.evidence).filter(r=>r.matchHash).length,17);
  await assert.rejects(audit(c,2),/scope/);
  const before=await fingerprint(c);
  const g=first.groups[0];
  // Rollback whole group (including ledger row and links).
  await rejectTx(c,async()=>{await quarantine(c,request(g));throw Error("synthetic failure")},/synthetic failure/);
  assert.equal((await audit(c,1,g.mutationId)).reviewedGroups,0);
  // Competing Owner requests serialize; exactly one append, one idempotent replay.
  const both=await Promise.all([tx(c,()=>quarantine(c,request(g))),tx(second,()=>quarantine(second,request(g)))]);
  assert.deepEqual(both.map(x=>x.replay).sort(),[false,true]);
  assert.equal(both[0].batchCount,2);
  for(const group of first.groups.slice(1))assert.equal((await tx(c,()=>quarantine(c,request(group)))).replay,false);
  const complete=await audit(c,1);
  assert.equal(complete.reviewedGroups,34);assert.equal(complete.unreviewedOrphanBatches,0);
  assert.equal(complete.unreviewedDuplicateGroups,0);assert.equal(complete.orphanBatches,42);
  assert.equal(complete.duplicateGroups,8);assert.equal(complete.financialReconciliationProven,false);
  assert.deepEqual(await fingerprint(c),before);
  assert.deepEqual((await c.query("SELECT (SELECT count(*)::int FROM customer_portal_legacy_quarantines) groups,(SELECT count(*)::int FROM customer_portal_legacy_quarantine_items) items")).rows[0],{groups:34,items:42});
  await rejectTx(c,()=>c.query(down),/CP023_ROLLBACK_BLOCKED_RETAIN_EVIDENCE/);
  for(const sql of ["UPDATE customer_portal_legacy_quarantines SET reason='tampered'","DELETE FROM customer_portal_legacy_quarantine_items","TRUNCATE customer_portal_legacy_quarantine_items"])await rejectTx(c,()=>c.query(sql),/CP023_QUARANTINE_APPEND_ONLY/);
  for(const role of ["anon","authenticated","service_role","cp022_portal_producer"])await rejectTx(c,async()=>{await c.query("SET LOCAL ROLE "+role);await c.query("SELECT * FROM customer_portal_legacy_quarantines")},/permission denied/);
  await tx(c,async()=>{await c.query("SET LOCAL ROLE cp022_finance_consumer");assert.equal((await c.query("SELECT count(*)::int n FROM customer_portal_legacy_quarantines")).rows[0].n,34)});
  await rejectTx(c,async()=>{await c.query("SET LOCAL ROLE cp022_finance_consumer");await c.query("INSERT INTO customer_portal_legacy_quarantine_items VALUES(1,1,1000)")},/permission denied/);
  assert.equal((await c.query("SELECT count(*)::int n FROM pg_class WHERE relname IN ('customer_portal_legacy_quarantines','customer_portal_legacy_quarantine_items') AND relrowsecurity AND relforcerowsecurity")).rows[0].n,2);
  // A tenant-filtered reader cannot mistake hidden source records for missing evidence.
  await c.query("ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.payments TO cp022_finance_consumer; CREATE POLICY cp023_fixture_tenant ON public.payments FOR SELECT TO cp022_finance_consumer USING(company_id=1)");
  await rejectTx(c,async()=>{await c.query("SET LOCAL ROLE cp022_finance_consumer");await audit(c,1)},/incomplete source visibility/);
  console.log("CP023_42_ORPHANS_8_DUPLICATE_GROUPS_34_QUARANTINES_PASS");
  console.log("CP023_IMMUTABLE_BANK_PAYMENT_GL_ROLLBACK_CONCURRENCY_RLS_PASS");
  // Change evidence after review: never hide the unresolved anomaly.
  await c.query("UPDATE bank_mutations SET note='new synthetic evidence' WHERE id=$1",[g.mutationId]);
  const stale=await audit(c,1,g.mutationId);assert.equal(stale.staleGroups,1);assert.equal(stale.unreviewedOrphanBatches,2);
  await rejectTx(c,()=>quarantine(c,request(g)),/stale evidence/);
  // Group with real item, foreign company, canonical evidence, malformed keys,
  // missing evidence and already admitted rows must not be quarantined.
  await c.query(`
  INSERT INTO customer_portal_settlement_batches VALUES
  (101,1,9001,'customer_portal:payment:901','posted',8001,false),
  (102,1,9001,'customer_portal:payment:902','posted',8002,false),
  (103,1,9002,'customer_portal:payment:903','posted',8003,false),
  (104,2,9002,'customer_portal:payment:904','posted',8004,false),
  (105,1,9003,'customer_portal:payment:905','posted',8005,false),
  (106,1,9004,'customer_portal:payment:999999999999','posted',8006,false),
  (107,1,9005,'customer_portal:payment:907','posted',8007,true),
  (108,1,9006,'customer_portal:payment:908','posted',8008,false),
  (109,1,9007,'customer_portal:payment:909','posted',8009,false),
  (110,1,9008,'customer_portal:payment:910','posted',8010,false),
  (111,1,9009,'customer_portal:payment:911','posted',8011,false),
  (112,1,9010,'customer_portal:payment:912','posted',8012,false),
  (113,1,9011,'customer_portal:payment:913','posted',8013,false),
  (114,1,9012,'customer_portal:payment:914','posted',8014,false),
  (115,1,9013,'customer_portal:payment:915','posted',8015,false);
  INSERT INTO customer_portal_settlement_items VALUES(10001,102,902);
  INSERT INTO payments VALUES(905,2);
  INSERT INTO bank_reconciliation_audit SELECT i,i,'LEGACY' FROM generate_series(9001,9012) i;
  INSERT INTO customer_payment_finance_events VALUES(10001,'customer_portal',908);
  INSERT INTO customer_finance_processing VALUES(10001,'customer_portal',909);
  INSERT INTO accounting_entries VALUES(8009,1,'sales_payment',909,'customer_portal',909),(9999,1,'sales_payment',910,'central_finance',910);
  INSERT INTO bank_reconciliation_matches VALUES(10001,9009,'customer_portal_payment','approved');
  INSERT INTO ledger_events VALUES(10001,8012,8012);
  INSERT INTO bank_mutation_imports VALUES(10001,8013,NULL,NULL);
  INSERT INTO bank_mutations VALUES(9012,2,NULL,NULL,NULL,'google_sheet','foreign');
  `);
  for(let id=9001;id<=9013;id++){
   const current=(await audit(c,1,id)).groups[0];assert.equal(current.status,"MANUAL_REVIEW",String(id));
   await rejectTx(c,()=>quarantine(c,request(current)),/ambiguous or incompatible/);
  }
  await rejectTx(c,()=>quarantine(c,{...request(g),companyId:2}),/invalid reviewed decision/);
  // A new admitted row cannot reuse an existing reviewed mutation via the
  // existing CP022 adapter's historical-batch guard (regression also exercised
  // in canonical fixture). Quarantine never deletes those guard rows.
  assert.equal((await c.query("SELECT count(*)::int n FROM customer_portal_settlement_batches WHERE canonical_bank_mutation_id=$1",[g.mutationId])).rows[0].n,2);
  console.log("CP023_FAIL_CLOSED_MIXED_TENANT_MALFORMED_STALE_EVIDENCE_PASS");
 }finally{await second.end();await c.end()}
});
