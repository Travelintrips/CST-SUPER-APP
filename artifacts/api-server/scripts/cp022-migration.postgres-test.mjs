import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const {Client}=require("pg");
const dsn="postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture";
const file=async name=>readFile(new URL("../../../lib/db/migrations/"+name,import.meta.url),"utf8");
const files=["cp022-preflight-DRAFT.sql","cp019c-customer-portal-refunds-DRAFT.sql","cp020-customer-portal-ledger-DRAFT.sql","cp021-customer-portal-invoice-event-DRAFT.sql","cp022-admission-DRAFT.sql"];
test("CP-022 exact DRAFT migrations on disposable PostgreSQL public schema with DEV types, ACLs, legacy records and rollback",async()=>{
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  const client=new Client({connectionString:dsn,ssl:false});
  await client.connect();
  try{
    assert.deepEqual((await client.query("select current_database() db,current_user owner")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture"});
    assert.equal((await client.query("select to_regclass('public.sales_documents') is null as clean")).rows[0].clean,true);
    assert.equal((await client.query("select current_setting('server_version_num')::int as version")).rows[0].version,170006);
    console.log("CP022_POSTGRES_17_6_PARITY_PASS");
    await client.query("BEGIN");
    // These are deliberately synthetic tables with types/constraints reproduced
    // from read-only CST-DEV catalog inspection; no active records/credentials.
    await client.query(`
CREATE TYPE public.accounting_entry_source AS ENUM ('manual','sales_invoice','purchase_bill','sales_payment','purchase_payment','pos_sale','ecommerce_order','stock_received','manual_payment','reversal','cogs_delivery','sport_center_refund','sport_center_membership','sport_center_booking_refund','sport_center_operational_expense','purchase_return','sales_return','opname_adjust','damage_adjust','grn_receipt','sport_center_booking','sport_center_booking_reversal','logistic_vendor_cost','bank_mutation_import','closing_entry','payroll','tenant_rent_payment','tenant_sc_payment','fleet_cash_payment','logistics_payment','trading_payment','travel_payment','hrd_salary_payment','tenant_rent_reversal','other_income','kasbon','sport_center_ppn_correction','sport_center_amount_correction','bank_reconciliation','bank_reconciliation_void','fund_transfer','sport_center_qris_mdr','sport_center_payment','historical_duplicate_reversal','operational_expense','sport_center_invoice');
CREATE TYPE public.accounting_entry_status AS ENUM ('draft','posted','pending_approval','approved','rejected','voided');
CREATE TYPE public.payment_provider AS ENUM ('paylabs');
CREATE TYPE public.payment_ref_kind AS ENUM ('sales','purchase','logistic','trucking');
CREATE TYPE public.payment_status AS ENUM ('pending','paid','expired','cancelled','failed');
CREATE TYPE public.sales_doc_status AS ENUM ('draft','sent','confirmed','done','cancelled');
CREATE TYPE public.sales_invoice_status AS ENUM ('none','to_invoice','invoiced');
      CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE service_role NOLOGIN NOSUPERUSER BYPASSRLS;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
      CREATE TABLE public.sales_documents(id integer PRIMARY KEY,company_id integer,customer_id integer,status public.sales_doc_status,invoice_status public.sales_invoice_status,invoice_date date,due_date date);
      CREATE TABLE public.payments(id integer PRIMARY KEY,company_id integer,ref_id integer,ref_kind public.payment_ref_kind,provider public.payment_provider,paid_at timestamp);
      CREATE TABLE public.bank_mutations(id integer PRIMARY KEY,company_id integer,bank_account_id text,transaction_date text,amount numeric,credit_amount numeric,debit_amount numeric,direction text,mutation_key text,source text,import_batch_id int,import_row_id int,status text,journal_entry_id int,accounting_posted bool,linked_transaction_type text,linked_transaction_id int,approved_by text,approved_at timestamptz);
      CREATE TABLE public.bank_mutation_imports(id integer PRIMARY KEY,import_batch_id int,unique_key text,description text,credit numeric,debit numeric,bank_account_id integer,transaction_date date,status text,journal_entry_id int,linked_transaction_type text,linked_transaction_id int);
      CREATE TABLE public.bank_reconciliation_matches(id integer PRIMARY KEY,candidate_type text,candidate_source text,candidate_id text,status text);
      CREATE TABLE public.customer_finance_processing(id bigint PRIMARY KEY);
      CREATE TABLE public.customer_payment_finance_events(id bigint PRIMARY KEY,paid_at timestamptz);
      CREATE TABLE public.customer_portal_settlement_batches(id bigserial PRIMARY KEY,company_id int,canonical_bank_mutation_id int,canonical_key text UNIQUE);
      CREATE TABLE public.customer_portal_settlement_items(id bigserial PRIMARY KEY,settlement_id bigint REFERENCES public.customer_portal_settlement_batches(id));
      CREATE TABLE public.accounting_entries(id integer PRIMARY KEY,company_id int,journal_id int,date date,ref text,description text,source public.accounting_entry_source,source_id int,source_module text,source_event_id text,status public.accounting_entry_status,total_debit numeric,total_credit numeric,created_by_id text,bank_account_id text,payment_method text,payment_provider text,checksum_hash text);
      CREATE TABLE public.accounting_entry_lines(id integer PRIMARY KEY,entry_id integer REFERENCES public.accounting_entries(id));
      INSERT INTO public.sales_documents VALUES(1,1,42,'confirmed','invoiced','2026-12-21','2027-01-21'),(2,2,43,'confirmed','invoiced','2026-12-21','2027-01-21');
      INSERT INTO public.payments VALUES(1,1,1,'sales','paylabs','2026-12-21'),(2,2,2,'sales','paylabs','2026-12-21');
      INSERT INTO public.bank_mutations(id,company_id,bank_account_id,transaction_date) VALUES(51,1,'8','2026-12-21'),(52,1,'8','2026-12-21');
      INSERT INTO public.accounting_entries(id,company_id,source,status,source_module) VALUES(1,1,'manual','posted','fixture_legacy'),(2,1,'manual','posted','fixture_legacy');
      INSERT INTO public.customer_portal_settlement_batches(company_id,canonical_bank_mutation_id,canonical_key) VALUES(1,51,'legacy-orphan-a'),(1,51,'legacy-orphan-b');
    `);
    const q=(sql,args)=>client.query(sql,args);
    const one=async(sql,args)=>(await q(sql,args)).rows[0];
    const apply=async()=>{for(const name of files)await q(await file(name));};
    const rollback=async()=>q(await file("cp022-rollback-DRAFT.sql"));
    const sp=async fn=>{await q("SAVEPOINT cp022_test");try{const v=await fn();await q("RELEASE SAVEPOINT cp022_test");return v;}catch(e){await q("ROLLBACK TO SAVEPOINT cp022_test; RELEASE SAVEPOINT cp022_test");throw e;}};
    const clean=async()=>{
      assert.deepEqual(await one("select to_regclass('public.customer_portal_invoice_finance_events') is null AS no_events,to_regclass('public.customer_portal_payment_refunds') is null AS no_refunds,to_regclass('public.customer_portal_credit_notes') is null AS no_credits"),{no_events:true,no_refunds:true,no_credits:true});
      assert.equal((await one("select count(*)::int n from public.customer_portal_settlement_batches")).n,2);
      assert.equal((await one("select count(*)::int n from pg_roles where rolname in ('cp022_portal_producer','cp022_finance_consumer')")).n,0);
    };
    await assert.rejects(sp(async()=>{await apply();await q("SELECT 1/0");}),{code:"22012"});
    await clean();
    // Wrong shape and repeated installation fail closed; no silent IF NOT EXISTS.
    await assert.rejects(sp(async()=>{await q("alter table public.bank_mutations alter column bank_account_id type integer using bank_account_id::integer");await apply()}),/CP022_SCHEMA_DRIFT/);
    await apply();
    await assert.rejects(sp(apply),/CP022_PARTIAL_OR_PRIOR_INSTALL/);
    assert.equal((await one("select count(*)::int n from public.customer_portal_settlement_batches where not cp022_admitted")).n,2);
    await rollback();await clean();await apply();
    console.log("CP022_EXACT_MIGRATION_ATOMIC_FAILURE_EMPTY_ROLLBACK_REAPPLY_PASS");
    const protectedTables=await q("select relname,relrowsecurity,relforcerowsecurity from pg_class where oid in ('public.customer_portal_invoice_finance_events'::regclass,'public.customer_portal_payment_refunds'::regclass,'public.customer_portal_credit_notes'::regclass) order by relname");
    assert.equal(protectedTables.rows.length,3);assert.ok(protectedTables.rows.every(x=>x.relrowsecurity&&x.relforcerowsecurity));
    for(const role of ["anon","authenticated","service_role"]){
      for(const table of ["customer_portal_invoice_finance_events","customer_portal_payment_refunds","customer_portal_credit_notes"]){
        for(const privilege of ["SELECT","INSERT","UPDATE","DELETE","TRUNCATE"]){
          assert.equal((await one("select has_table_privilege($1,$2,$3) allowed",[role,"public."+table,privilege])).allowed,false);
        }
      }
      await q("SET LOCAL ROLE "+role);
      await assert.rejects(sp(()=>q("select * from public.customer_portal_invoice_finance_events")),{code:"42501"});
      await q("RESET ROLE");
    }
    const insert="insert into public.customer_portal_invoice_finance_events(sales_document_id,company_id,customer_id,correlation_id,doc_number,invoice_number,invoice_date,due_date,net_amount,tax_amount,gross_amount,currency,product_scope,tax_rule_id,tax_rate,tax_treatment) values($1::int,$2::int,42,'customer_portal:invoice:'||($1::int)::text||':issued','QA','INV-QA','2026-12-21','2027-01-21',90,10,100,'IDR','goods',44,.1,'exclusive')";
    await q("SET LOCAL ROLE cp022_portal_producer");
    await q(insert,[1,1]);
    await assert.rejects(sp(()=>q(insert,[2,2])),{code:"42501"});
    await assert.rejects(sp(()=>q(insert,[2,1])),{code:"23503"}); // forged company field cannot relabel another company's document
    assert.equal((await one("select count(*)::int n from public.customer_portal_invoice_finance_events")).n,1);
    await assert.rejects(sp(()=>q("update public.customer_portal_invoice_finance_events set doc_number='wrong'")),{code:"42501"});
    await assert.rejects(sp(()=>q("insert into public.customer_portal_credit_notes(sales_document_id) values(1)")),{code:"42501"});
    await q("RESET ROLE; SET LOCAL ROLE cp022_finance_consumer");
    assert.equal((await one("select count(*)::int n from public.customer_portal_invoice_finance_events")).n,1);
    await assert.rejects(sp(()=>q(insert,[2,1])),{code:"42501"});
    await assert.rejects(sp(()=>q("insert into public.customer_portal_credit_notes(sales_document_id,company_id,credit_reference,amount,net_amount,tax_amount,journal_entry_id,owner_id,credit_date,reason) values(2,1,'CN-FORGED',10,9,1,1,'owner-fixture','2026-12-21','QA')")),{code:"23503"});
    await assert.rejects(sp(()=>q("insert into public.customer_portal_payment_refunds(payment_id,company_id,sales_document_id,bank_mutation_id,refund_reference,amount,journal_entry_id,owner_id,bank_date) values(2,1,1,52,'RF-FORGED',15,2,'owner-fixture','2026-12-21')")),{code:"23503"});
    await q("insert into public.customer_portal_credit_notes(sales_document_id,company_id,credit_reference,amount,net_amount,tax_amount,journal_entry_id,owner_id,credit_date,reason) values(1,1,'CN-TEST',10,9,1,1,'owner-fixture','2026-12-21','QA')");
    await q("insert into public.customer_portal_payment_refunds(payment_id,company_id,sales_document_id,bank_mutation_id,refund_reference,amount,journal_entry_id,owner_id,bank_date) values(1,1,1,52,'RF-TEST',15,2,'owner-fixture','2026-12-21')");
    await assert.rejects(sp(()=>q("delete from public.customer_portal_credit_notes")),{code:"42501"});
    await q("RESET ROLE");
    assert.equal((await one("select count(*)::int n from public.customer_portal_payment_refunds")).n,1);
    await q("insert into public.customer_portal_settlement_batches(company_id,canonical_bank_mutation_id,canonical_key,cp022_admitted) values(1,52,'customer_portal:payment:1',true)");
    await assert.rejects(sp(()=>q("insert into public.customer_portal_settlement_batches(company_id,canonical_bank_mutation_id,canonical_key,cp022_admitted) values(1,52,'customer_portal:payment:2',true)")),{code:"23505"});
    console.log("CP022_FORCE_RLS_EXPLICIT_API_REVOKE_LEAST_PRIVILEGE_NEW_LINK_UNIQUE_PASS\nCP022_COMPOSITE_FOREIGN_KEYS_TENANT_SPOOF_DENIED_PASS");
    await assert.rejects(sp(rollback),/CP022_ROLLBACK_BLOCKED_FINANCIAL_HISTORY/);
    assert.equal((await one("select count(*)::int n from public.customer_portal_invoice_finance_events")).n,1);
    assert.equal((await one("select count(*)::int n from public.customer_portal_settlement_batches")).n,3);
    console.log("CP022_POST_FINANCIAL_HISTORY_DESTRUCTIVE_ROLLBACK_DENIED_PASS");
  }finally{await client.query("ROLLBACK").catch(()=>{});await client.end();}
});
