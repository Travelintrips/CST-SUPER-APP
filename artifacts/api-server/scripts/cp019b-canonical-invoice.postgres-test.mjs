import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {resolve,dirname} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {withCustomerPortalFinanceSavepoint} from "../src/lib/customerPortalFinanceSavepoint.ts";

const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const deps=dirname(dirname(process.env.CP019B_PG_PACKAGE));
const {Client}=require("pg");
const {build}=require("esbuild");
const {drizzle}=require("drizzle-orm/node-postgres");
const {getTableColumns}=require("drizzle-orm");
const repo=fileURLToPath(new URL("../../../",import.meta.url));
const accounting=resolve(repo,"artifacts/api-server/src/lib/accounting.ts");
const adapter=resolve(repo,"artifacts/api-server/src/lib/customerPortalSettlementAdapter.ts");
const owner=resolve(repo,"artifacts/api-server/src/lib/customerPortalFinanceOwner.ts");
const lib=dirname(owner);
const schema=resolve(repo,"lib/db/src/schema/accounting.ts");
const currency=resolve(repo,"artifacts/api-server/src/lib/currencyTolerance.ts");
const portalDir=process.env.CP021_PORTAL_DIR;
const expectedPortal=process.env.CP021_PORTAL_SHA;
assert.ok(portalDir&&/^[a-f0-9]{40}$/.test(expectedPortal??""),"paired Portal checkout required");
assert.equal(execFileSync("git",["-C",portalDir,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),expectedPortal);
const portal=resolve(portalDir,"server/billing-operations.mjs");
const connectionString="postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture";

test("CP-019B actual canonical invoice GL adapter on disposable PostgreSQL (no global DB)",async()=>{
  const tmp=await mkdtemp(resolve(deps,"cp019b-invoice-"));
  const client=new Client({connectionString,ssl:false});
  try{
    // Bundle the exact source under test and actual Drizzle schema. Global
    // DB and seed/worker dependencies are deny-by-default, so any accidental
    // nontransactional fallback immediately fails the test.
    const output=resolve(tmp,"candidate.mjs");
    await build({
      stdin:{contents:
        "export {postCustomerPortalSalesInvoiceAtomic,postCustomerPortalInvoiceReversalAtomic,lockCustomerPortalPostingPeriod} from "+JSON.stringify(accounting)+";\n"+
        "export {settleCustomerPortalPayment,approveCustomerPortalSettlementEvidence} from "+JSON.stringify(adapter)+";\n"+
        "export {recognizeCustomerPortalInvoice,approveAndReconcileCustomerPortal,reconcileCustomerPortalRefund,customerPortalOwnerActionsEnabled,issueCustomerPortalCreditNote,verifyCustomerPortalOwner,cancelCustomerPortalInvoice,correctCustomerPortalFee} from "+JSON.stringify(owner)+";\n"+
        "export {customerPortalAgingAndGl} from "+JSON.stringify(resolve(lib,"customerPortalFinanceReport.ts"))+";\n"+
        "export {syncArFromSalesDocsAtomic} from "+JSON.stringify(resolve(lib,"arApEngine.ts"))+";\n"+
        "export {issuedInvoiceEvent,manualFinanceEvent} from "+JSON.stringify(portal)+";\n"+
        "export {accountingEntriesTable,accountingEntryLinesTable} from "+JSON.stringify(schema)+";",
        resolveDir:repo,sourcefile:"cp019b-test-entry.ts",loader:"ts"},
      bundle:true,platform:"node",format:"esm",packages:"external",outfile:output,
      plugins:[{name:"isolated-fixture-boundary",setup(b){
        b.onResolve({filter:/^\.\/(db|storage|notification-service)\.mjs$/},args=>args.importer.startsWith(portalDir+"/")?{path:"portal-deny-"+args.path,namespace:"fixture"}:null);
        b.onResolve({filter:/^@workspace\/db$/},()=>({path:"db",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/accountingSeed\.js$/},()=>({path:"seed",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/logger\.js$/},()=>({path:"logger",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/currencyTolerance\.js$/},()=>({path:currency}));
        b.onResolve({filter:/^\.\/accounting\.js$/},()=>({path:accounting}));
        b.onResolve({filter:/^\.\/(financeBoundary|customerPortalFinanceConsumer|customerPortalSettlementAdapter|customerPortalNetTotals|customerPortalArContract|customerPortalFinanceSavepoint|financeProjectConfigResolver)\.js$/},args=>({path:resolve(lib,args.path.replace(/\.js$/,".ts"))}));
        b.onResolve({filter:/^\./},args=>args.importer===accounting?{path:args.path,external:true}:null);
        b.onLoad({filter:/.*/,namespace:"fixture"},args=>{
          if(args.path==="portal-deny-./db.mjs")return {contents:"export const pool=new Proxy({}, {get(){throw Error('PORTAL_GLOBAL_DB_FORBIDDEN')}});export function query(){throw Error('PORTAL_GLOBAL_DB_FORBIDDEN')}"};
          if(args.path==="portal-deny-./storage.mjs")return {contents:"export function signedPaymentProofUrl(){throw Error('STORAGE_FORBIDDEN')}"};
          if(args.path==="portal-deny-./notification-service.mjs")return {contents:"export function notifyAdmins(){throw Error('NOTIFY_FORBIDDEN')} export function notifyPortalCustomers(){throw Error('NOTIFY_FORBIDDEN')} export function bestEffortNotificationWrite(){throw Error('NOTIFY_FORBIDDEN')}"};
          if(args.path==="db")return {contents:
            "export * from "+JSON.stringify(schema)+";\n"+
            "export const db=new Proxy({}, {get(){throw Error('GLOBAL_DB_FORBIDDEN_IN_CP019B')}});",
            resolveDir:repo,loader:"ts"};
          if(args.path==="seed")return {contents:"export function ensureAccountingSettings(){throw Error('SEED_FORBIDDEN')} export function applyAccountingEnumPatches(){throw Error('MIGRATION_FORBIDDEN')}"};
          return {contents:"export const logger={info(){},warn(){},error(){},debug(){}}"};
        });
      }}],
    });
    const {recognizeCustomerPortalInvoice:recognize,issuedInvoiceEvent:produceInvoice,manualFinanceEvent:producePayment,postCustomerPortalSalesInvoiceAtomic:post,postCustomerPortalInvoiceReversalAtomic:reverse,lockCustomerPortalPostingPeriod:lockPeriod,settleCustomerPortalPayment:settle,approveCustomerPortalSettlementEvidence:approve,approveAndReconcileCustomerPortal:ownerApprove,reconcileCustomerPortalRefund:ownerRefund,customerPortalOwnerActionsEnabled:enabled,issueCustomerPortalCreditNote:creditNote,verifyCustomerPortalOwner:verifyOwner,cancelCustomerPortalInvoice:cancelInvoice,correctCustomerPortalFee:correctFee,customerPortalAgingAndGl:aging,syncArFromSalesDocsAtomic:syncAr,accountingEntriesTable,accountingEntryLinesTable}=await import(pathToFileURL(output).href);
    await client.connect();
    assert.deepEqual((await client.query("select current_database() as db,current_user as owner")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture"});
    await client.query("BEGIN");
    const qc=drizzle(client);
    // Derive table columns from actual schema descriptors. Fixture tables are
    // TEMP, and retain the relevant identity and FK constraints. This is not
    // a production schema migration or a proof of every live trigger.
    function createColumns(table) {
      return Object.values(getTableColumns(table)).map(column=>{
        const name='"'+column.name+'"';
        if(column.name==="id")return name+" serial primary key";
        const type=table===accountingEntriesTable&&column.name==="source"?"pg_temp.accounting_entry_source":table===accountingEntriesTable&&column.name==="status"?"pg_temp.accounting_entry_status":column.enumValues?.length?"text":column.getSQLType();
        return name+" "+type;
      }).join(",");
    }
    await client.query(`
      CREATE TEMP TABLE cp022_fixture_anchor(id int);
      CREATE TYPE pg_temp.accounting_entry_source AS ENUM ('manual','sales_invoice','purchase_bill','sales_payment','purchase_payment','pos_sale','ecommerce_order','stock_received','manual_payment','reversal','cogs_delivery','sport_center_refund','sport_center_membership','sport_center_booking_refund','sport_center_operational_expense','purchase_return','sales_return','opname_adjust','damage_adjust','grn_receipt','sport_center_booking','sport_center_booking_reversal','logistic_vendor_cost','bank_mutation_import','closing_entry','payroll','tenant_rent_payment','tenant_sc_payment','fleet_cash_payment','logistics_payment','trading_payment','travel_payment','hrd_salary_payment','tenant_rent_reversal','other_income','kasbon','sport_center_ppn_correction','sport_center_amount_correction','bank_reconciliation','bank_reconciliation_void','fund_transfer','sport_center_qris_mdr','sport_center_payment','historical_duplicate_reversal','operational_expense','sport_center_invoice');
      CREATE TYPE pg_temp.accounting_entry_status AS ENUM ('draft','posted','pending_approval','approved','rejected','voided');
      CREATE TYPE pg_temp.payment_provider AS ENUM ('paylabs');
      CREATE TYPE pg_temp.payment_ref_kind AS ENUM ('sales','purchase','logistic','trucking');
      CREATE TYPE pg_temp.payment_status AS ENUM ('pending','paid','expired','cancelled','failed');
      CREATE TYPE pg_temp.sales_doc_status AS ENUM ('draft','sent','confirmed','done','cancelled');
      CREATE TYPE pg_temp.sales_invoice_status AS ENUM ('none','to_invoice','invoiced');
      CREATE TEMP TABLE chart_of_accounts(id int primary key,company_id int,type text,is_active boolean,is_postable boolean,is_header boolean,status text);
      CREATE TEMP TABLE accounting_journals(id int primary key,company_id int,is_active boolean,type text);
      CREATE TEMP TABLE accounting_settings(company_id int,ar_account_id int,sales_journal_id int,bank_journal_id int);
      CREATE TEMP TABLE financial_periods(company_id int,year int,month int,is_closed boolean,override_allowed boolean);
      CREATE TEMP TABLE journal_sequences(journal_prefix text,company_id int,year int,next_seq int,primary key(journal_prefix,company_id,year));
      CREATE TEMP TABLE accounting_entries(${createColumns(accountingEntriesTable)},checksum_hash text,unique(entry_number));
      CREATE UNIQUE INDEX fixture_company_source_id ON accounting_entries(company_id,source,source_id) WHERE source<>'manual' AND source_id IS NOT NULL;
      CREATE UNIQUE INDEX fixture_company_source_ref ON accounting_entries(company_id,source,ref) WHERE status IN ('posted','pending_approval','approved');
      CREATE FUNCTION pg_temp.cp022_fixture_posted_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF OLD.status='posted' THEN RAISE EXCEPTION 'CP022_FIXTURE_POSTED_ENTRY_UPDATE_DENIED'; END IF; RETURN NEW; END $f$;
      CREATE TRIGGER zz_cp022_fixture_posted_entry_guard BEFORE UPDATE ON accounting_entries FOR EACH ROW EXECUTE FUNCTION pg_temp.cp022_fixture_posted_entry_guard();
      CREATE TEMP TABLE accounting_entry_lines(${createColumns(accountingEntryLinesTable)},foreign key(entry_id) references accounting_entries(id));
      CREATE TEMP TABLE ledger_events(company_id int,event_type text,period text,entry_id int references accounting_entries(id),actor text,payload jsonb);
      INSERT INTO chart_of_accounts VALUES(11,1,'asset',true,true,false,'ACTIVE'),(12,1,'revenue',true,true,false,'ACTIVE'),(13,1,'liability',true,true,false,'ACTIVE'),(14,2,'revenue',true,true,false,'ACTIVE');
      INSERT INTO chart_of_accounts VALUES(15,1,'asset',true,true,false,'ACTIVE'),(16,1,'expense',true,true,false,'ACTIVE');
      INSERT INTO accounting_journals VALUES(21,1,true,'sales'),(22,1,true,'bank');
      INSERT INTO accounting_settings VALUES(1,11,21,22);
      CREATE TEMP TABLE sales_documents(id int primary key,company_id int,doc_number text,amount_paid numeric,status pg_temp.sales_doc_status);
      CREATE TEMP TABLE payments(id int primary key,company_id int,ref_kind pg_temp.payment_ref_kind,ref_id int,status pg_temp.payment_status,amount numeric);
      CREATE TEMP TABLE customer_payment_finance_events(source_payment_id int,company_id int,source_project text,event_type text,payment_provider text,provider_reference text,amount numeric,currency text);
      CREATE TEMP TABLE customer_finance_processing(id bigserial primary key,source_project text,source_payment_id int,event_type text,status text,last_error text,available_at timestamptz,locked_at timestamptz,updated_at timestamptz);
      INSERT INTO customer_finance_processing(source_project,source_payment_id,event_type,status,last_error) VALUES
        ('customer_portal',301,'payment_confirmed','manual_review','CUSTOMER_PORTAL_MANUAL_REVIEW: unique approved independent bank mutation required'),
        ('customer_portal',302,'payment_confirmed','manual_review','CUSTOMER_PORTAL_MANUAL_REVIEW: AR balance requires reconciliation'),
        ('other_project',301,'payment_confirmed','manual_review','CUSTOMER_PORTAL_MANUAL_REVIEW: unique approved independent bank mutation required');
      CREATE TEMP TABLE bank_mutation_import_batches(id int primary key,company_id int);
      CREATE TEMP TABLE bank_mutation_imports(id int primary key,import_batch_id int,transaction_date date,unique_key text,description text,credit numeric,debit numeric,bank_account_id int,journal_entry_id int,status text,linked_transaction_type text,linked_transaction_id int,reconciliation_status text);
      CREATE TEMP TABLE bank_mutations(id int primary key,company_id int,bank_account_id text,transaction_date text,credit_amount numeric,debit_amount numeric,amount numeric,direction text,mutation_key text,source text,import_batch_id int,import_row_id int,status text,journal_entry_id int,accounting_posted boolean,linked_transaction_type text,linked_transaction_id int,reconciliation_status text,approved_by text,approved_at timestamptz,updated_at timestamptz);
      CREATE TEMP TABLE bank_reconciliation_matches(id serial primary key,mutation_id int,candidate_type text,candidate_source text,candidate_id text,status text,amount_match boolean,order_id_match boolean,match_reason text);
      CREATE TEMP TABLE bank_reconciliation_audit(id serial primary key,mutation_id int,action text,actor text,meta jsonb);
      CREATE TEMP TABLE customer_portal_settlement_batches(id bigserial primary key,company_id int,provider_code text,bank_account_id text,settlement_date date,gross_amount numeric,mdr_amount numeric,fixed_fee_amount numeric,fee_tax_amount numeric,net_amount numeric,status text,settlement_journal_id int,canonical_bank_mutation_id int,canonical_key text unique,cp022_admitted boolean not null default false);
      CREATE UNIQUE INDEX cp022_admitted_bank_unique ON customer_portal_settlement_batches(canonical_bank_mutation_id) WHERE cp022_admitted;
      CREATE TEMP TABLE customer_portal_settlement_items(id bigserial primary key,settlement_id bigint references customer_portal_settlement_batches(id),payment_id int unique,gross_amount numeric,status text default 'active');
      INSERT INTO sales_documents VALUES(901,1,'CP019B-FIXTURE',0,'cancelled'),(903,1,'CP019B-PAID',100,'cancelled');
      INSERT INTO payments VALUES(301,1,'sales',903,'paid',40),(302,1,'sales',903,'paid',60),(303,1,'sales',903,'paid',40),(304,1,'sales',901,'pending',10);
      INSERT INTO customer_payment_finance_events VALUES(301,1,'customer_portal','payment_confirmed','fixture','PAYREF-301',40,'IDR'),(302,1,'customer_portal','payment_confirmed','fixture','PAYREF-302',60,'IDR'),(303,1,'customer_portal','payment_confirmed','fixture','PAYREF-303',40,'IDR');
      INSERT INTO bank_mutation_import_batches VALUES(77,1),(78,2);
      INSERT INTO bank_mutation_imports(id,import_batch_id,transaction_date,unique_key,description,credit,debit,bank_account_id,status) VALUES
        (101,77,'2026-12-22','BANK-101','Settlement PAYREF-301',39,0,8,'DRAFT'),
        (102,77,'2026-12-23','BANK-102','Settlement PAYREF-302',58.5,0,8,'DRAFT'),
        (103,78,'2026-12-22','BANK-103','Settlement PAYREF-303',39,0,8,'DRAFT');
      INSERT INTO bank_mutations(id,company_id,bank_account_id,transaction_date,credit_amount,debit_amount,amount,direction,mutation_key,source,import_batch_id,import_row_id,status) VALUES
        (201,1,8,'2026-12-22',39,0,39,'IN','BANK-101','bank_import',77,101,'unmatched'),
        (202,1,8,'2026-12-23',58.5,0,58.5,'IN','BANK-102','bank_import',77,102,'unmatched'),
        (203,1,8,'2026-12-22',39,0,39,'IN','BANK-103','bank_import',78,103,'unmatched');

      INSERT INTO financial_periods VALUES(1,2026,12,false,false);
    `);
    const args={salesDocId:901,docNumber:"CP019B-FIXTURE",customerName:"Fixture",netAmount:90,taxAmount:10,grandTotal:100,invoiceDate:"2026-12-21",taxAccountId:13,revenueAccountId:12,companyId:1};
    const count=async table=>(await client.query("select count(*)::int n from "+table)).rows[0].n;
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await post(qc,args);
      // Real FK failure after actual invoice GL and audit writes.
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal(await count("accounting_entries"),0);
    assert.equal(await count("accounting_entry_lines"),0);
    assert.equal(await count("ledger_events"),0);
    const id=await withCustomerPortalFinanceSavepoint(client,()=>post(qc,args));
    assert.equal(await withCustomerPortalFinanceSavepoint(client,()=>post(qc,args)),id);
    assert.equal(await count("accounting_entries"),1);
    assert.equal(await count("ledger_events"),1);
    assert.equal((await client.query("select count(*)::int n from accounting_entry_lines where company_id=1")).rows[0].n,3);
    for(const invalidCompany of [null,2]) {
      await client.query("update accounting_entry_lines set company_id=$1 where entry_id=$2",[invalidCompany,id]);
      await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,args)),/JOURNAL_REPLAY_CONFLICT/);
      await client.query("update accounting_entry_lines set company_id=1 where entry_id=$1",[id]);
    }
    assert.equal(await withCustomerPortalFinanceSavepoint(client,()=>post(qc,args)),id);
    console.log("CP034_NEW_GL_LINE_COMPANY_AND_STRICT_REPLAY_PASS");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("UPDATE accounting_entries SET checksum_hash='forbidden' WHERE id=$1",[id])),/CP022_FIXTURE_POSTED_ENTRY_UPDATE_DENIED/);
    console.log("CP022_EXISTING_POSTED_UPDATE_GUARD_CHECKSUM_BEFORE_FINAL_STATUS_PASS");
    assert.deepEqual((await client.query("select account_id,debit::text,credit::text from accounting_entry_lines order by account_id")).rows,[
      {account_id:11,debit:"100.00",credit:"0.00"},
      {account_id:12,debit:"0.00",credit:"90.00"},
      {account_id:13,debit:"0.00",credit:"10.00"},
    ]);
    assert.deepEqual((await client.query("select source,source_id,status,total_debit::text,total_credit::text,checksum_hash is not null as has_checksum from accounting_entries where id=$1",[id])).rows[0],
      {source:"sales_invoice",source_id:901,status:"posted",total_debit:"100.00",total_credit:"100.00",has_checksum:true});
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,netAmount:89,taxAmount:11})),/JOURNAL_REPLAY_CONFLICT/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,revenueAccountId:14})),/BLOCKED_CONFIG_CUSTOMER_PORTAL_COA/);
    await client.query("update financial_periods set is_closed=true");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,salesDocId:902,docNumber:"CLOSED"})),/PERIOD_CLOSED/);
    await client.query("update financial_periods set is_closed=false");
    const reversal={salesDocId:901,companyId:1,docNumber:"CP019B-FIXTURE",reversalDate:"2026-12-22",actor:"fixture-owner",reason:"synthetic cancellation"};
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,reversal)),/PAYMENT_REQUIRES_REVIEW/);
    await client.query("update payments set status='failed' where id=304");
    await client.query("update financial_periods set is_closed=true");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,reversal)),/PERIOD_CLOSED/);
    await client.query("update financial_periods set is_closed=false");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await reverse(qc,reversal);
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal(await count("accounting_entries"),1);
    const reversalId=await withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,reversal));
    assert.equal(await withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,reversal)),reversalId);
    assert.equal(await count("accounting_entries"),2);
    assert.deepEqual((await client.query("select account_id,debit::text,credit::text from accounting_entry_lines where entry_id=$1 order by account_id",[reversalId])).rows,[
      {account_id:11,debit:"0.00",credit:"100.00"},{account_id:12,debit:"90.00",credit:"0.00"},{account_id:13,debit:"10.00",credit:"0.00"}
    ]);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,args)),/REVERSED_REQUIRES_REVIEW/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,{...reversal,salesDocId:903,docNumber:"CP019B-PAID"})),/NOT_UNPAID_CANCELLED/);
    console.log("CP019B_ACTUAL_INVOICE_REVERSAL_PASS");

    const cfg={bankAccountId:8,currency:"IDR",mdrRate:.025,fixedProviderFee:0,feeTaxRate:0,feeTaxInclusive:false,accountIds:{RECEIVING_BANK:15,MDR_EXPENSE:16}};
    const p1={paymentId:301,companyId:1,providerCode:"fixture",providerReference:"PAYREF-301",settlementDate:"2026-12-21",grossAmount:40,config:cfg};
    const p2={...p1,paymentId:302,providerReference:"PAYREF-302",grossAmount:60};
    const p3={...p1,paymentId:303,providerReference:"PAYREF-303"};
    const paidInvoice=await withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,salesDocId:903,docNumber:"CP019B-PAID"}));
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>settle(client,p1)),/unique approved independent/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>approve(client,p3,203,"fixture-owner")),/independent bank statement/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>approve(client,p2,201,"fixture-owner")),/independent bank statement/);
    await withCustomerPortalFinanceSavepoint(client,()=>approve(client,p1,201,"fixture-owner"));
    assert.deepEqual((await client.query("select status from customer_finance_processing order by id")).rows.map(x=>x.status),["pending","manual_review","manual_review"]);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>approve(client,p1,201,"fixture-owner")),/existing bank approval/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await settle(client,p1);
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal(await count("customer_portal_settlement_batches"),0);
    assert.equal(await count("customer_portal_settlement_items"),0);
    assert.equal((await client.query("select journal_entry_id from bank_mutations where id=201")).rows[0].journal_entry_id,null);
    const deposit=await withCustomerPortalFinanceSavepoint(client,()=>settle(client,p1));
    assert.equal(deposit.netAmount,39);
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>settle(client,p1))).journalEntryId,deposit.journalEntryId);
    assert.equal(await count("customer_portal_settlement_batches"),1);
    assert.equal((await client.query("select date::text as d from accounting_entries where id=$1",[deposit.journalEntryId])).rows[0].d,"2026-12-22");
    await withCustomerPortalFinanceSavepoint(client,()=>approve(client,p2,202,"fixture-owner"));
    assert.deepEqual((await client.query("select status from customer_finance_processing order by id")).rows.map(x=>x.status),["pending","manual_review","manual_review"]);
    const final=await withCustomerPortalFinanceSavepoint(client,()=>settle(client,p2));
    assert.equal(final.netAmount,58.5);
    assert.equal(await count("bank_mutations"),3);
    assert.equal(await count("customer_portal_settlement_batches"),2);
    assert.equal(await count("customer_portal_settlement_items"),2);
    assert.deepEqual((await client.query("select account_id,sum(debit-credit)::text as balance from accounting_entry_lines where entry_id=any($1::int[]) group by account_id order by account_id",[[paidInvoice,deposit.journalEntryId,final.journalEntryId]])).rows,[
      {account_id:11,balance:"0.00"},{account_id:12,balance:"-90.00"},{account_id:13,balance:"-10.00"},{account_id:15,balance:"97.50"},{account_id:16,balance:"2.50"}
    ]);
    assert.equal(await count("accounting_entries"),5);
    console.log("CP019B_ACTUAL_BANK_EVIDENCE_DP_FINAL_AR_GL_ROLLBACK_PASS");
    // CP-019C exercises real owner service, actual consumer and canonical posting.
    // Only fixture-specific config SQL is supplied; no real resolver/DB credentials.
    await client.query(`
      CREATE TYPE pg_temp.sales_payment_status AS ENUM ('unpaid','partial','paid');
      ALTER TABLE sales_documents ADD COLUMN payment_status pg_temp.sales_payment_status DEFAULT 'unpaid',
        ADD COLUMN invoice_status pg_temp.sales_invoice_status DEFAULT 'invoiced',ADD COLUMN total_amount numeric DEFAULT 90,
        ADD COLUMN tax_amount numeric DEFAULT 10,ADD COLUMN grand_total numeric DEFAULT 100,
        ADD COLUMN customer_name text DEFAULT 'CP019C fixture',ADD COLUMN invoice_date date DEFAULT '2026-12-21',
        ADD COLUMN updated_at timestamptz,ADD COLUMN customer_id int DEFAULT 42,ADD COLUMN product_scope text DEFAULT 'goods',
        ADD COLUMN tax_rate_id int DEFAULT 44,ADD COLUMN tax_treatment text DEFAULT 'exclusive';
      ALTER TABLE payments ADD COLUMN provider pg_temp.payment_provider,ADD COLUMN provider_order_id text,ADD COLUMN provider_merchant_trade_no text,
        ADD COLUMN payment_method text,ADD COLUMN payment_url text,ADD COLUMN raw jsonb,ADD COLUMN paid_at timestamp;
      CREATE TEMP TABLE tax_rules(id int primary key,company_id int,tax_rate numeric);
      INSERT INTO tax_rules VALUES(44,1,.1);
      CREATE TEMP TABLE sales_document_lines(document_id int,service_scope text);
      ALTER TABLE customer_finance_processing ADD COLUMN correlation_id text,
        ADD COLUMN attempts int DEFAULT 0,ADD COLUMN processed_at timestamptz,
        ALTER COLUMN available_at SET DEFAULT NOW(),ALTER COLUMN status SET DEFAULT 'pending',ADD UNIQUE(source_project,source_payment_id,event_type);
      ALTER TABLE customer_payment_finance_events ADD COLUMN sales_document_id int,
        ADD COLUMN payment_method text DEFAULT 'qris',ADD COLUMN paid_at timestamptz DEFAULT '2026-12-21T00:00:00Z',
        ADD COLUMN correlation_id text,ADD COLUMN product_scope text DEFAULT 'goods',ADD COLUMN service_scope text,
        ADD COLUMN tax_rule_id int DEFAULT 44,ADD COLUMN tax_rate numeric DEFAULT .1,ADD COLUMN tax_treatment text DEFAULT 'exclusive',
        ADD COLUMN tax_amount numeric DEFAULT 10,ADD COLUMN id bigserial,ADD COLUMN customer_id int,ADD COLUMN confirmed_at timestamptz,
        ADD COLUMN schema_version int,ADD UNIQUE(source_project,source_payment_id,event_type);
      CREATE TEMP TABLE users(id text primary key,role text,company_id int,is_active boolean not null default true);
      CREATE TEMP TABLE sessions(sid text primary key,sess jsonb,expire timestamptz);
      CREATE TEMP TABLE user_allowed_companies(user_id text,company_id int);
      INSERT INTO users VALUES('owner-fixture','admin',1),('other-admin','admin',1),('wrong-company','admin',2);
      INSERT INTO sessions VALUES
        ('owner-session',jsonb_build_object('user',jsonb_build_object('id','owner-fixture'),'access_token','wa-otp','expires_at',EXTRACT(EPOCH FROM NOW())+604800),NOW()+INTERVAL '7 days'),
        ('other-session',jsonb_build_object('user',jsonb_build_object('id','other-admin'),'access_token','wa-otp','expires_at',EXTRACT(EPOCH FROM NOW())+604800),NOW()+INTERVAL '7 days'),
        ('expired-session',jsonb_build_object('user',jsonb_build_object('id','owner-fixture'),'access_token','wa-otp','expires_at',EXTRACT(EPOCH FROM NOW())+604800),NOW()-INTERVAL '1 hour'),
        ('nonotp-session',jsonb_build_object('user',jsonb_build_object('id','owner-fixture'),'access_token','dev','expires_at',EXTRACT(EPOCH FROM NOW())+604800),NOW()+INTERVAL '7 days'),
        ('stale-otp',jsonb_build_object('user',jsonb_build_object('id','owner-fixture'),'access_token','wa-otp','expires_at',EXTRACT(EPOCH FROM NOW())+604800-1800),NOW()+INTERVAL '7 days');
      CREATE FUNCTION public.resolve_customer_portal_finance_config(int,text,text,date) RETURNS TABLE(
        config_id int,config_version int,payment_config_id int,tax_mapping_id int,effective_configuration_identity text,
        tax_rule_id int,tax_rate numeric,tax_direction text,bank_account_id int,bank_account_number text,bank_name text,
        currency_code text,settlement_delay_business_days int,mdr_rate numeric,fixed_provider_fee numeric,fee_tax_rate numeric,fee_tax_inclusive boolean,
        receiving_bank_coa_id int,revenue_coa_id int,tax_output_coa_id int,mdr_expense_coa_id int
      ) LANGUAGE sql AS $fixture$ SELECT 4,1,2,3,'fixture',44,.1,'output',8,'fixture','fixture','IDR',1,CASE WHEN $2='portal_manual' THEN 0::numeric ELSE .025 END,0::numeric,0::numeric,false,15,12,13,16 WHERE $1=1 AND (($2='qris' AND $3='fixture') OR ($2='portal_manual' AND $3='portal_manual')) $fixture$;
      INSERT INTO sales_documents(id,company_id,doc_number,amount_paid,status,payment_status) VALUES(904,1,'CP019C-OWNER',100,'confirmed','paid');
      INSERT INTO payments VALUES(405,1,'sales',904,'paid',40),(406,1,'sales',904,'paid',60);
      INSERT INTO customer_payment_finance_events(source_payment_id,company_id,source_project,event_type,payment_provider,provider_reference,amount,currency,sales_document_id,correlation_id)
        VALUES(405,1,'customer_portal','payment_confirmed','fixture','PAYREF-405',40,'IDR',904,'CP405');
      UPDATE payments SET provider='paylabs',provider_order_id='portal-904-cp019d-manual-event',provider_merchant_trade_no='cp019d-manual-event',
        payment_method='portal_manual',raw='{"source":"customer_portal","idempotencyKey":"cp019d-manual-event"}',paid_at='2026-12-21T00:00:00Z' WHERE id=406;
      INSERT INTO bank_mutation_imports(id,import_batch_id,transaction_date,unique_key,description,credit,debit,bank_account_id,status) VALUES
        (105,77,'2026-12-22','BANK-105','Settlement PAYREF-405',39,0,8,'DRAFT'),
        (106,77,'2026-12-23','BANK-106','Settlement cp019d-manual-event',60,0,8,'DRAFT'),
        (107,77,'2026-12-24','BANK-107','Refund PAYREF-405 REFUND-405',0,15,8,'DRAFT'),
        (108,77,'2026-12-24','BANK-108','Refund cp019d-manual-event WRONG-REF',0,60,8,'DRAFT'),
        (109,77,'2026-12-24','BANK-109','Refund cp019d-manual-event REFUND-406',0,60,8,'DRAFT'),
        (110,77,'2026-12-24','BANK-110','Refund PAYREF-405 REFUND-405B',0,25,8,'DRAFT'),
        (111,77,'2026-12-24','BANK-111','Refund PAYREF-405 REFUND-405C',0,30,8,'DRAFT');
      INSERT INTO bank_mutations(id,company_id,bank_account_id,transaction_date,credit_amount,debit_amount,amount,direction,mutation_key,source,import_batch_id,import_row_id,status) VALUES
        (205,1,8,'2026-12-22',39,0,39,'IN','BANK-105','bank_import',77,105,'unmatched'),
        (206,1,8,'2026-12-23',60,0,60,'IN','BANK-106','bank_import',77,106,'unmatched'),
        (207,1,8,'2026-12-24',0,15,15,'OUT','BANK-107','bank_import',77,107,'unmatched'),
        (208,1,8,'2026-12-24',0,60,60,'OUT','BANK-108','bank_import',77,108,'unmatched'),
        (209,1,8,'2026-12-24',0,60,60,'OUT','BANK-109','bank_import',77,109,'unmatched'),
        (210,1,8,'2026-12-24',0,25,25,'OUT','BANK-110','bank_import',77,110,'unmatched'),
        (211,1,8,'2026-12-24',0,30,30,'OUT','BANK-111','bank_import',77,111,'unmatched');
    `);
    // Execute the actual draft DDL in fixture temp schema only. Keep the
    // canonical candidate-source string literal unchanged.
    const ddl=(await readFile(resolve(repo,"lib/db/migrations/cp019c-customer-portal-refunds-DRAFT.sql"),"utf8"))
      .replace(/public\.(?=(?:customer_portal_payment_refunds|customer_portal_credit_notes|payments|sales_documents|bank_mutations|accounting_entries|bank_mutation_imports|bank_reconciliation_matches|cp019c_protect_))/g,"pg_temp.")
      .replaceAll("'pg_temp.payments'","'public.payments'");
    await client.query(ddl);
    const cp021ddl=await readFile(resolve(repo,"lib/db/migrations/cp021-customer-portal-invoice-event-DRAFT.sql"),"utf8");
    const pairedDdl=await readFile(resolve(portalDir,"docs/cp021-customer-portal-invoice-event-DRAFT.sql"),"utf8");
    assert.equal(cp021ddl,pairedDdl,"paired migration must be identical");
    await client.query(cp021ddl.replaceAll("public.","pg_temp."));
    await client.query("ALTER TABLE customer_portal_payment_refunds FORCE ROW LEVEL SECURITY; ALTER TABLE customer_portal_credit_notes FORCE ROW LEVEL SECURITY");
    const context={userId:"owner-fixture",sessionId:"owner-session",internal:true,companyId:1,origin:"https://fixture.invalid"};
    // Synthetic env only; never read real connection/env secrets.
    process.env.APP_ENV="development";
    process.env.CUSTOMER_PORTAL_FINANCE_MODE="central";
    process.env.CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID="owner-fixture";
    process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN="https://fixture.invalid";
    delete process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS;
    assert.equal(enabled(),false);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205)),/AUTHORIZATION_REQUIRED/);
    process.env.CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS="enabled";
    assert.equal(enabled(),true);
    await client.query("UPDATE users SET is_active=false WHERE id='owner-fixture'");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205)),/AUTHORIZATION_REQUIRED/);
    await client.query("UPDATE users SET is_active=true WHERE id='owner-fixture'");
    // Exact source producer from pinned Portal commit runs on the same transaction.
    // Only fixture schema qualifiers are redirected; no production DB, provider,
    // notifications or worker. Existing Portal CI separately tests full HTTP/handlers.
    const portalDb=(sql,args)=>client.query(sql.replaceAll("public.","pg_temp."),args);
    const manualPayment=(await client.query("select * from payments where id=406")).rows[0];
    const manualInvoice=(await client.query("select * from sales_documents where id=904")).rows[0];
    const eventId=await producePayment(portalDb,manualInvoice,manualPayment,false);
    assert.equal(await producePayment(portalDb,manualInvoice,manualPayment,true),eventId);
    await client.query("update payments set provider_merchant_trade_no='forged-reference' where id=406");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,406,206)),/provenance mismatch/);
    await client.query("update payments set provider_merchant_trade_no='cp019d-manual-event' where id=406");
    await client.query("update customer_payment_finance_events set payment_method='qris',payment_provider='fixture' where source_payment_id=406");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,406,206)),/provenance mismatch/);
    await client.query("update customer_payment_finance_events set payment_method='portal_manual',payment_provider='portal_manual',customer_id=43 where source_payment_id=406");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,406,206)),/provenance mismatch/);
    await client.query("update customer_payment_finance_events set customer_id=42,tax_rate=.2 where source_payment_id=406");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,406,206)),/tax snapshot mismatch/);
    await client.query("update customer_payment_finance_events set tax_rate=.1 where source_payment_id=406");
    console.log("CP021_PAIRED_MANUAL_EVENT_PRODUCER_REPLAY_PROVENANCE_PASS");
    for(const bad of [{...context,userId:"other-admin",sessionId:"other-session"},{...context,sessionId:"expired-session"},
      {...context,sessionId:"nonotp-session"},{...context,sessionId:"stale-otp"},{...context,internal:false},{...context,companyId:2},{...context,origin:"https://wrong.invalid"},{...context,sessionId:"other-session"}]){
      await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,bad,405,205)),/AUTHORIZATION_REQUIRED/);
    }
    await client.query("insert into user_allowed_companies values('owner-fixture',2)");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205)),/AUTHORIZATION_REQUIRED/);
    await client.query("delete from user_allowed_companies where user_id='owner-fixture'");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,206)),/independent bank statement/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await client.query("INSERT INTO customer_portal_settlement_batches(company_id,provider_code,bank_account_id,settlement_date,gross_amount,net_amount,status,canonical_bank_mutation_id,canonical_key) VALUES(1,'legacy','8','2026-12-22',40,39,'posted',205,'legacy-orphan')");
      await ownerApprove(client,context,405,205);
    }),/existing settlement batch requires review/);
    console.log("CP022_ORPHAN_BANK_EVIDENCE_FAIL_CLOSED_PASS");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await ownerApprove(client,context,405,205);
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal((await client.query("select count(*)::int n from customer_finance_processing where source_payment_id=405")).rows[0].n,0);
    assert.equal((await client.query("select journal_entry_id from bank_mutations where id=205")).rows[0].journal_entry_id,null);
    const first=await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205));
    assert.equal(first.status,"posted");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205))).replayed,true);
    const second=await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,406,206));
    assert.equal(second.status,"posted");
    assert.deepEqual((await client.query("select payment_method,payment_provider from accounting_entries where id=$1",[second.journalEntryId])).rows[0],{payment_method:"transfer",payment_provider:"portal_manual"});
    console.log("CP019D_MANUAL_EVENT_ACTUAL_CONSUMER_BANK_AR_GL_PASS");
    const invoiceGL=(await client.query("select id from accounting_entries where source='sales_invoice' and source_id=904")).rows[0].id;
    const bal=async(ids)=>(await client.query("select account_id,sum(debit-credit)::text as balance from accounting_entry_lines where entry_id=any($1::int[]) group by account_id order by account_id",[ids])).rows;
    assert.equal((await bal([invoiceGL,first.journalEntryId,second.journalEntryId]))[0].balance,"0.00");
    console.log("CP019C_OWNER_AUTH_REAL_CONSUMER_DP_FINAL_PASS");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,406,208,"REFUND-406")),/independent outgoing/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await ownerRefund(client,context,405,207,"REFUND-405","15.00");
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal(await count("customer_portal_payment_refunds"),0);
    assert.equal((await client.query("select amount_paid::text a from sales_documents where id=904")).rows[0].a,"100");
    const r1=await withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,405,207,"REFUND-405","15.00"));
    assert.equal(r1.status,"refunded");
    assert.equal((await client.query("select amount_paid::text a from sales_documents where id=904")).rows[0].a,"85");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,405,207,"REFUND-405","15.00"))).replayed,true);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,405,205)),/already refunded/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,405,211,"REFUND-405C","30.00")),/cumulative refund/);
    const r1b=await withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,405,210,"REFUND-405B","25.00"));
    assert.equal((await client.query("select amount_paid::text a from sales_documents where id=904")).rows[0].a,"60");
    const r2=await withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,406,209,"REFUND-406"));
    assert.deepEqual((await client.query("select amount_paid::text a,payment_status::text s from sales_documents where id=904")).rows[0],{a:"0",s:"unpaid"});
    assert.equal((await client.query("select count(*)::int n from payments where id in(405,406) and status='paid'")).rows[0].n,2);
    assert.equal(await count("customer_portal_payment_refunds"),3);
    assert.deepEqual(await bal([invoiceGL,first.journalEntryId,second.journalEntryId,r1.journalEntryId,r1b.journalEntryId,r2.journalEntryId]),[
      {account_id:11,balance:"100.00"},{account_id:12,balance:"-90.00"},{account_id:13,balance:"-10.00"},{account_id:15,balance:"-1.00"},{account_id:16,balance:"1.00"}
    ]);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("update bank_mutations set status='void' where id=207")),/CANONICAL_BANK_LINK_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("update bank_mutation_imports set journal_entry_id=null where id=107")),/CANONICAL_IMPORT_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("delete from bank_reconciliation_matches where mutation_id=205")),/CANONICAL_APPROVAL_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("delete from customer_portal_payment_refunds where payment_id=405")),/REFUND_IMMUTABLE/);
    console.log("CP019D_PARTIAL_REFUND_AR_GL_EVIDENCE_REPLAY_ROLLBACK_IMMUTABILITY_PASS");
    await withCustomerPortalFinanceSavepoint(client,()=>verifyOwner(client,context));
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>verifyOwner(client,{...context,internal:false})),/AUTHORIZATION_REQUIRED/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>creditNote(client,context,904,"CN-OVER","101.00","2026-12-24","Fixture")),/exceeds outstanding/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await creditNote(client,context,904,"CN-904","30.00","2026-12-24","Fixture correction");
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal(await count("customer_portal_credit_notes"),0);
    const cn=await withCustomerPortalFinanceSavepoint(client,()=>creditNote(client,context,904,"CN-904","30.00","2026-12-24","Fixture correction"));
    assert.equal(cn.status,"credited");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>creditNote(client,context,904,"CN-904","30.00","2026-12-24","Fixture correction"))).replayed,true);
    assert.deepEqual(await bal([invoiceGL,first.journalEntryId,second.journalEntryId,r1.journalEntryId,r1b.journalEntryId,r2.journalEntryId,cn.journalEntryId]),[
      {account_id:11,balance:"70.00"},{account_id:12,balance:"-63.00"},{account_id:13,balance:"-7.00"},{account_id:15,balance:"-1.00"},{account_id:16,balance:"1.00"}
    ]);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("delete from customer_portal_credit_notes where sales_document_id=904")),/REFUND_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>reverse(qc,{salesDocId:904,companyId:1,docNumber:"CP019C-OWNER",reversalDate:"2026-12-24",actor:"owner-fixture",reason:"Fixture"})),/CREDIT_NOTE_REQUIRES_REVIEW/);
    console.log("CP019D_CREDIT_NOTE_GL_REPLAY_ROLLBACK_PASS");
    await client.query("CREATE ROLE cp019d_reader NOLOGIN NOSUPERUSER NOBYPASSRLS");
    const schemaName=(await client.query("SELECT nspname FROM pg_namespace WHERE oid=pg_my_temp_schema()")).rows[0].nspname;
    assert.match(schemaName,/^pg_temp_[0-9]+$/);
    await client.query("GRANT USAGE ON SCHEMA "+schemaName+" TO cp019d_reader");
    await client.query("GRANT SELECT,UPDATE,DELETE ON customer_portal_payment_refunds,customer_portal_credit_notes TO cp019d_reader");
    await client.query("SET LOCAL ROLE cp019d_reader");
    assert.equal(await count("customer_portal_credit_notes"),0);
    assert.equal(await count("customer_portal_payment_refunds"),0);
    assert.equal((await client.query("UPDATE customer_portal_credit_notes SET reason='forbidden'")).rowCount,0);
    assert.equal((await client.query("DELETE FROM customer_portal_payment_refunds")).rowCount,0);
    await client.query("RESET ROLE");
    assert.equal(await count("customer_portal_credit_notes"),1);
    assert.equal(await count("customer_portal_payment_refunds"),3);
    console.log("CP019D_SYNTHETIC_RLS_UNPRIVILEGED_ACCESS_DENIED_PASS");
    // CP-020 continues the same actual isolated PostgreSQL lifecycle.
    await client.query(`ALTER TABLE sales_documents ADD COLUMN due_date date,
      ADD COLUMN invoice_number text,ADD COLUMN cancelled_at timestamptz,ADD COLUMN cancelled_by text,ADD COLUMN cancel_reason text;
      UPDATE sales_documents SET due_date='2026-11-01' WHERE id=904;
      INSERT INTO chart_of_accounts VALUES(17,1,'expense',true,true,false,'ACTIVE'),(18,2,'expense',true,true,false,'ACTIVE');
      CREATE TEMP TABLE ar_subledger(id serial primary key,company_id int,invoice_id int,customer_id int,invoice_number text,
        invoice_date date,due_date date,currency text,gross_amount numeric,outstanding_amount numeric,paid_amount numeric,status text,
        period text,updated_at timestamptz,unique(company_id,invoice_id));
      INSERT INTO sales_documents(id,company_id,doc_number,amount_paid,status,invoice_status,payment_status,grand_total,invoice_date,due_date)
        VALUES(905,1,'CP020-CANCEL',0,'confirmed','invoiced','unpaid',100,'2026-12-21','2026-12-24'),
              (906,1,'LEGACY-AR',20,'confirmed','invoiced','partial',100,'2026-12-21','2026-12-24');
    `);
    for(const invalidCompany of [null,2]) {
      await client.query("update accounting_entry_lines set company_id=$1 where entry_id=$2",[invalidCompany,id]);
      const invalid=await aging(client,1,"2026-12-24");
      assert.equal(invalid.reconciled,false);
      assert.ok(invalid.issues.includes("INVALID_GL:"+id));
      await client.query("update accounting_entry_lines set company_id=1 where entry_id=$1",[id]);
    }
    console.log("CP034_LEGACY_GL_COMPANY_MISSING_OR_MISMATCH_REPORT_HOLD_PASS");
    const cp020ddl=(await readFile(resolve(repo,"lib/db/migrations/cp020-customer-portal-ledger-DRAFT.sql"),"utf8"))
      .replace(/public\.(?=(?:accounting_entries|accounting_entry_lines|cp020_protect_))/g,"pg_temp.");
    await client.query(cp020ddl);
    // Replay legacy sync twice: absolute paid snapshot, not payment increment;
    // existing customer portal invoices must never be inserted in legacy AR.
    assert.equal(await syncAr(qc,1,"2026-12"),2); // 905 not yet CP-tagged, 906 legacy
    const newInvoice=await withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,salesDocId:905,docNumber:"CP020-CANCEL"}));
    await client.query("delete from ar_subledger where invoice_id=905"); // isolate legacy test row; no live data
    assert.equal(await syncAr(qc,1,"2026-12"),1);
    assert.equal(await syncAr(qc,1,"2026-12"),1);
    assert.deepEqual((await client.query("select invoice_id,paid_amount::text,outstanding_amount::text from ar_subledger")).rows,[{invoice_id:906,paid_amount:"20",outstanding_amount:"80"}]);
    console.log("CP020_AR_LEGACY_SYNC_ABSOLUTE_REPLAY_AND_CP_EXCLUSION_PASS");
    const historical=await aging(client,1,"2026-12-22");
    assert.equal(historical.rows.find(x=>x.invoiceId===904).outstanding,"60.00");
    assert.equal(historical.rows.find(x=>x.invoiceId===904).glAr,"60.00");
    const after=await aging(client,1,"2026-12-24");
    assert.equal(after.rows.find(x=>x.invoiceId===904).outstanding,"70.00");
    assert.equal(after.rows.find(x=>x.invoiceId===904).bucket,"31_60");
    assert.equal(after.balanced,true);
    assert.ok(after.issues.includes("UNSETTLED_PAYMENT:303"));
    await assert.rejects(aging(client,2,"2026-12-24"),/SCOPE_OR_DATE/);
    await assert.rejects(aging(client,1,"2026-02-30"),/SCOPE_OR_DATE/);
    await client.query("delete from customer_payment_finance_events where source_payment_id=303");
    const report=await aging(client,1,"2026-12-24");
    assert.equal(report.reconciled,true,JSON.stringify(report.issues));
    assert.equal(report.businessReportEligible,false,"legacy internally balanced fixture without exact issuance events must not be published");
    assert.equal(report.totalOutstanding,"170.00");
    assert.equal(report.glAr,"170.00");
    assert.equal(report.buckets["31_60"],"70.00");
    console.log("CP020_HISTORICAL_AR_AGING_GL_EXACT_SOURCE_RECONCILIATION_PASS");
    // A closed period cannot be overridden on the CP strict path. Missing
    // periods fail closed. The unchanged already-posted receipt may replay.
    await client.query("update financial_periods set is_closed=true,override_allowed=true");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,context,905,"2026-12-24","Fixture cancel")),/PERIOD_CLOSED/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>correctFee(client,context,first.journalEntryId,17,"2026-12-24","Fixture fee")),/PERIOD_CLOSED/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,{...args,salesDocId:999,docNumber:"UNDEFINED-PERIOD",invoiceDate:"2027-01-01"})),/PERIOD_UNDEFINED/);
    assert.equal((await client.query("select status from sales_documents where id=905")).rows[0].status,"confirmed");
    await client.query("update financial_periods set is_closed=false,override_allowed=false");
    console.log("CP020_STRICT_PERIOD_CLOSED_OVERRIDE_DENIED_UNDEFINED_PASS");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,{...context,internal:false},905,"2026-12-24","Fixture cancel")),/AUTHORIZATION_REQUIRED/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,context,904,"2026-12-24","Fixture cancel")),/cancellation requires/);
    await client.query("insert into payments values(950,1,'sales',905,'pending',10)");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,context,905,"2026-12-24","Fixture cancel")),/cancellation requires/);
    await client.query("update payments set status='failed' where id=950");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await cancelInvoice(client,context,905,"2026-12-24","Fixture cancel");
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal((await client.query("select status from sales_documents where id=905")).rows[0].status,"confirmed");
    const cancelled=await withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,context,905,"2026-12-24","Fixture cancel"));
    assert.equal(cancelled.status,"cancelled");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>cancelInvoice(client,context,905,"2026-12-24","Fixture cancel"))).replayed,true);
    assert.equal((await bal([newInvoice,cancelled.journalEntryId])).every(x=>Number(x.balance)===0),true);
    assert.equal((await aging(client,1,"2026-12-24")).rows.find(x=>x.invoiceId===905).outstanding,"0.00");
    console.log("CP020_CANCEL_ATOMIC_OWNER_REPLAY_ROLLBACK_AR_ZERO_PASS");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>correctFee(client,context,first.journalEntryId,18,"2026-12-24","Fixture fee")),/TARGET_INVALID/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>correctFee(client,context,second.journalEntryId,17,"2026-12-24","Fixture fee")),/FEE_INVALID/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await correctFee(client,context,first.journalEntryId,17,"2026-12-24","Fixture fee");
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    const correction=await withCustomerPortalFinanceSavepoint(client,()=>correctFee(client,context,first.journalEntryId,17,"2026-12-24","Fixture fee"));
    assert.equal(correction.status,"corrected");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>correctFee(client,context,first.journalEntryId,17,"2026-12-24","Fixture fee"))).replayed,true);
    assert.deepEqual(await bal([correction.journalEntryId]),[{account_id:16,balance:"-1.00"},{account_id:17,balance:"1.00"}]);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("update accounting_entries set status='draft' where id=$1",[first.journalEntryId])),/CANONICAL_ENTRY_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("update accounting_entry_lines set debit=2 where entry_id=$1",[first.journalEntryId])),/CANONICAL_LINE_IMMUTABLE/);
    const finalReport=await aging(client,1,"2026-12-24");
    assert.equal(finalReport.reconciled,true,JSON.stringify(finalReport.issues));
    assert.equal(finalReport.totalOutstanding,"70.00");assert.equal(finalReport.glAr,"70.00");
    assert.equal(finalReport.totalDebit,finalReport.totalCredit);
    console.log("CP020_APPEND_ONLY_FEE_CORRECTION_EXACT_GL_REPLAY_IMMUTABILITY_PASS");

    // No payments seeded for this invoice: independently issued by the real
    // Portal writer and posted by real Owner + canonical GL in one fixture.
    await client.query(`INSERT INTO sales_documents(id,company_id,doc_number,customer_id,amount_paid,status,invoice_status,payment_status,grand_total,invoice_date,due_date,invoice_number)
      VALUES(907,1,'CP021-UNPAID',42,0,'confirmed','invoiced','unpaid',100,'2026-12-21','2027-01-21','INV-CP021-UNPAID')`);
    const issued=(await client.query("select * from sales_documents where id=907")).rows[0];
    await produceInvoice(portalDb,issued,false);
    await produceInvoice(portalDb,issued,true);
    assert.equal(await count("customer_portal_invoice_finance_events"),1);
    await client.query("GRANT SELECT,INSERT,UPDATE,DELETE ON customer_portal_invoice_finance_events TO cp019d_reader");
    await client.query("SET LOCAL ROLE cp019d_reader");
    assert.equal(await count("customer_portal_invoice_finance_events"),0);
    assert.equal((await client.query("UPDATE customer_portal_invoice_finance_events SET doc_number='forbidden'")).rowCount,0);
    assert.equal((await client.query("DELETE FROM customer_portal_invoice_finance_events")).rowCount,0);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("INSERT INTO customer_portal_invoice_finance_events(sales_document_id) VALUES(999)")),/row-level security/);
    await client.query("RESET ROLE");
    assert.equal(await count("customer_portal_invoice_finance_events"),1);
    console.log("CP021_INVOICE_EVENT_RLS_DENY_READ_WRITE_PASS");
    const pendingIssue=await aging(client,1,"2026-12-24");
    assert.equal(pendingIssue.issuanceEventSchemaInstalled,true);
    assert.equal(pendingIssue.reconciled,false);
    assert.equal(pendingIssue.unrecognizedInvoiceAmount,"100.00");
    assert.ok(pendingIssue.issues.includes("UNPOSTED_INVOICE:907"));
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>recognize(client,{...context,companyId:2},907)),/AUTHORIZATION_REQUIRED/);
    await client.query("update sales_documents set tax_amount=11 where id=907");
    assert.ok((await aging(client,1,"2026-12-24")).issues.includes("INVOICE_EVENT_MISMATCH:907"));
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>recognize(client,context,907)),/snapshot mismatch/);
    await client.query("update sales_documents set tax_amount=10 where id=907");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>client.query("UPDATE customer_portal_invoice_finance_events SET gross_amount=101 WHERE sales_document_id=907")),/CP021_INVOICE_EVENT_IMMUTABLE/);
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await recognize(client,context,907);
      await client.query("insert into accounting_entry_lines(entry_id,account_id,debit,credit) values(-999,11,1,0)");
    }));
    assert.equal((await client.query("select count(*)::int n from accounting_entries where source='sales_invoice' and source_id=907")).rows[0].n,0);
    const recognized=await withCustomerPortalFinanceSavepoint(client,()=>recognize(client,context,907));
    assert.equal(recognized.status,"posted");
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>recognize(client,context,907))).replayed,true);
    assert.equal((await client.query("select count(*)::int n from payments where ref_id=907")).rows[0].n,0);
    const release=await aging(client,1,"2026-12-24");
    assert.equal(release.reconciled,true,JSON.stringify(release.issues));assert.equal(release.balanced,true);
    assert.equal(release.rows.find(x=>x.invoiceId===907).outstanding,"100.00");
    assert.equal(release.unrecognizedInvoiceAmount,"0.00");
    assert.equal(release.totalOutstanding,"170.00");assert.equal(release.glAr,"170.00");
    console.log("CP021_PAIRED_UNPAID_INVOICE_OWNER_AR_GL_ROLLBACK_RELEASE_GATE_PASS portal="+expectedPortal);

    // Continue the SAME issued invoice with synthetic confirmed source rows
    // and independent bank import rows. The actual Portal event writer,
    // Owner action, consumer, settlement, refund, credit and report run here.
    await client.query(`INSERT INTO bank_mutation_imports(id,import_batch_id,transaction_date,unique_key,description,credit,debit,bank_account_id,status) VALUES
      (112,77,'2026-12-22','BANK-112','Settlement CP021-DP-907',40,0,8,'DRAFT'),
      (113,77,'2026-12-23','BANK-113','Settlement CP021-FINAL-907',60,0,8,'DRAFT'),
      (114,77,'2026-12-24','BANK-114','Refund CP021-FINAL-907 CP021-REFUND-907',0,15,8,'DRAFT');
      INSERT INTO bank_mutations(id,company_id,bank_account_id,transaction_date,credit_amount,debit_amount,amount,direction,mutation_key,source,import_batch_id,import_row_id,status) VALUES
      (212,1,8,'2026-12-22',40,0,40,'IN','BANK-112','bank_import',77,112,'unmatched'),
      (213,1,8,'2026-12-23',60,0,60,'IN','BANK-113','bank_import',77,113,'unmatched'),
      (214,1,8,'2026-12-24',0,15,15,'OUT','BANK-114','bank_import',77,114,'unmatched')`);
    const sourceConfirmed=async(id,ref,amount,date,total,status)=>{
      await client.query(`INSERT INTO payments(id,company_id,ref_kind,ref_id,status,amount,provider,provider_order_id,provider_merchant_trade_no,payment_method,raw,paid_at)
        VALUES($1,1,'sales',907,'paid',$2,'paylabs','portal-907-'||$3,$3,'portal_manual',jsonb_build_object('source','customer_portal','idempotencyKey',$3::text),$4::timestamptz)`,[id,amount,ref,date]);
      await client.query("UPDATE sales_documents SET amount_paid=$1,payment_status=$2::sales_payment_status WHERE id=907",[total,status]);
      const doc=(await client.query("select * from sales_documents where id=907")).rows[0];
      const pay=(await client.query("select * from payments where id=$1",[id])).rows[0];
      await producePayment(portalDb,doc,pay,false);
      await producePayment(portalDb,doc,pay,true);
    };
    const invoiceReport=async(expected)=>{
      const rep=await aging(client,1,"2026-12-24");
      assert.equal(rep.reconciled,true,JSON.stringify(rep.issues));assert.equal(rep.balanced,true);
      assert.equal(rep.rows.find(x=>x.invoiceId===907).outstanding,expected);
      assert.equal(rep.rows.find(x=>x.invoiceId===907).glAr,expected);
      return rep;
    };
    await sourceConfirmed(960,"CP021-DP-907",40,"2026-12-21T00:00:00Z",40,"partial");
    assert.ok((await aging(client,1,"2026-12-24")).issues.includes("UNSETTLED_PAYMENT:960"));
    await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,960,212));
    assert.equal((await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,960,212))).replayed,true);
    await invoiceReport("60.00");
    await sourceConfirmed(961,"CP021-FINAL-907",60,"2026-12-22T00:00:00Z",100,"paid");
    await withCustomerPortalFinanceSavepoint(client,()=>ownerApprove(client,context,961,213));
    await invoiceReport("0.00");
    await withCustomerPortalFinanceSavepoint(client,()=>ownerRefund(client,context,961,214,"CP021-REFUND-907","15.00"));
    await invoiceReport("15.00");
    await withCustomerPortalFinanceSavepoint(client,()=>creditNote(client,context,907,"CP021-CN-907","10.00","2026-12-24","Synthetic correction"));
    const finalGate=await invoiceReport("5.00");
    assert.equal(finalGate.totalOutstanding,"75.00");assert.equal(finalGate.glAr,"75.00");
    assert.equal(finalGate.totalDebit,finalGate.totalCredit);
    assert.equal((await client.query("select count(*)::int n from accounting_entries where source='sales_invoice' and source_id=907")).rows[0].n,1);
    console.log("CP021_SAME_INVOICE_ISSUE_DP_FINAL_REFUND_CREDIT_NOTE_RECONCILIATION_GATE_PASS gross=100 paid=100 refund=15 credit=10 AR=5");
    // CP042: demonstrate the report on an isolated, read-only copy of the
    // actual synthetic E2E cohort, without certifying the mixed legacy fixture.
    assert.equal(finalGate.businessReportEligible,false);
    await client.query("SAVEPOINT cp042_clean_cohort");
    const cohort=[
      ["accounting_entry_lines","entry_id IN (SELECT id FROM accounting_entries WHERE company_id=1 AND source_module='customer_portal' AND ((source IN ('sales_invoice','sales_return','reversal') AND source_id=907) OR (source='sales_payment' AND source_id IN (960,961)) OR id IN (SELECT journal_entry_id FROM customer_portal_payment_refunds WHERE sales_document_id=907) OR id IN (SELECT journal_entry_id FROM customer_portal_credit_notes WHERE sales_document_id=907)))"],
      ["accounting_entries","id IN (SELECT entry_id FROM accounting_entry_lines)"],
      ["sales_documents","id=907"],
      ["payments","company_id=1 AND ref_kind='sales' AND ref_id=907"],
      ["customer_payment_finance_events","company_id=1 AND sales_document_id=907"],
      ["customer_portal_invoice_finance_events","company_id=1 AND sales_document_id=907"],
      ["customer_portal_settlement_batches","id IN (SELECT settlement_id FROM customer_portal_settlement_items WHERE payment_id IN (960,961))"],
      ["customer_portal_settlement_items","payment_id IN (960,961)"],
      ["customer_portal_payment_refunds","company_id=1 AND sales_document_id=907"],
      ["customer_portal_credit_notes","company_id=1 AND sales_document_id=907"]
    ];
    for(const [table,where] of cohort){
      await client.query(`ALTER TABLE pg_temp.${table} RENAME TO cp042_original_${table}`);
      await client.query(`CREATE TEMP TABLE ${table} AS SELECT * FROM pg_temp.cp042_original_${table} WHERE ${where}`);
    }
    await client.query("ALTER TABLE accounting_entries ADD PRIMARY KEY(id)");
    const certified=await aging(client,1,"2026-12-24");
    assert.equal(certified.businessReportEligible,true,JSON.stringify(certified));
    assert.equal(certified.coverageGaps,0);assert.equal(certified.rows.length,1);
    assert.equal(certified.totalOutstanding,"5.00");assert.equal(certified.glAr,"5.00");
    assert.equal(certified.totalDebit,certified.totalCredit);
    await client.query("INSERT INTO sales_documents SELECT * FROM sales_documents WHERE id=907");
    await client.query("UPDATE sales_documents SET id=908 WHERE ctid=(SELECT ctid FROM sales_documents WHERE id=907 ORDER BY ctid DESC LIMIT 1)");
    const incomplete=await aging(client,1,"2026-12-24");
    assert.equal(incomplete.coverageGaps,1);assert.equal(incomplete.businessReportEligible,false);
    await client.query("DELETE FROM sales_documents WHERE id=908");
    await client.query("INSERT INTO customer_portal_invoice_finance_events SELECT * FROM customer_portal_invoice_finance_events");
    assert.equal((await aging(client,1,"2026-12-24")).businessReportEligible,false);
    await client.query("ROLLBACK TO SAVEPOINT cp042_clean_cohort; RELEASE SAVEPOINT cp042_clean_cohort");
    assert.equal((await aging(client,1,"2026-12-24")).businessReportEligible,false);
    console.log("CP042_ACTUAL_SYNTHETIC_E2E_COHORT_AR5_COVERAGE_DUPLICATE_FAIL_CLOSED_PASS");
    await client.query("SAVEPOINT cp022_legacy_anomaly");
    await client.query(`INSERT INTO customer_portal_settlement_batches(company_id,provider_code,bank_account_id,settlement_date,gross_amount,net_amount,status,canonical_bank_mutation_id,canonical_key)
      VALUES(1,'legacy','8','2026-12-24',10,10,'posted',999,'legacy-orphan-1'),(1,'legacy','8','2026-12-24',10,10,'posted',999,'legacy-orphan-2')`);
    const blocked=await aging(client,1,"2026-12-24");
    assert.equal(blocked.reconciled,false);
    assert.deepEqual(blocked.settlementAnomalies,{duplicate_groups:1,orphan_batches:2});
    assert.ok(blocked.issues.includes("AMBIGUOUS_BANK_LINK_GROUPS:1"));
    assert.ok(blocked.issues.includes("ORPHAN_SETTLEMENT_BATCHES:2"));
    await client.query("ROLLBACK TO SAVEPOINT cp022_legacy_anomaly; RELEASE SAVEPOINT cp022_legacy_anomaly");
    assert.equal((await aging(client,1,"2026-12-24")).reconciled,true);
    console.log("CP022_CST_DEV_TEXT_BIGINT_ENUM_AND_LEGACY_ANOMALY_GATE_PASS");




    await client.query("ROLLBACK");
    // Same real period guard on two separate PostgreSQL connections;
    // dedicated disposable schema, no live database or system service.
    const other=new Client({connectionString,ssl:false});
    await other.connect();
    let periodSchemaCreated=false;
    try{
      assert.equal((await client.query("select to_regnamespace('cp020_period_fixture') IS NULL as clean")).rows[0].clean,true);
      await client.query("CREATE SCHEMA cp020_period_fixture");
      periodSchemaCreated=true;
      await client.query("CREATE TABLE cp020_period_fixture.financial_periods(company_id int,year int,month int,is_closed boolean,override_allowed boolean,PRIMARY KEY(company_id,year,month)); INSERT INTO cp020_period_fixture.financial_periods VALUES(1,2026,12,false,false)");
      await client.query("SET search_path TO cp020_period_fixture");
      await other.query("SET search_path TO cp020_period_fixture");
      await client.query("BEGIN");
      await lockPeriod(qc,1,new Date("2026-12-24T00:00:00Z"));
      await other.query("BEGIN; SET LOCAL lock_timeout='150ms'");
      await assert.rejects(other.query("UPDATE financial_periods SET is_closed=true WHERE company_id=1 AND year=2026 AND month=12"),{code:"55P03"});
      await other.query("ROLLBACK");
      await client.query("COMMIT");
      assert.equal((await other.query("UPDATE financial_periods SET is_closed=true WHERE company_id=1 AND year=2026 AND month=12")).rowCount,1);
      await client.query("BEGIN");
      await assert.rejects(lockPeriod(qc,1,new Date("2026-12-24T00:00:00Z")),/PERIOD_CLOSED/);
      await client.query("ROLLBACK");
      console.log("CP020_PERIOD_CLOSE_CONCURRENCY_REAL_ROW_LOCK_PASS");
    }finally{
      await other.query("ROLLBACK").catch(()=>{});
      await other.end();
      await client.query("ROLLBACK").catch(()=>{});
      await client.query("RESET search_path");
      if(periodSchemaCreated)await client.query("DROP SCHEMA cp020_period_fixture CASCADE");
    }
  }finally{
    await client.query("ROLLBACK").catch(()=>{});
    await client.end().catch(()=>{});
    await rm(tmp,{recursive:true,force:true});
  }
});
