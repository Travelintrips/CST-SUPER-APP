import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve,dirname} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
import {mkdtemp,rm} from "node:fs/promises";
import {withCustomerPortalFinanceSavepoint} from "../src/lib/customerPortalFinanceSavepoint.ts";

const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const deps=dirname(dirname(process.env.CP019B_PG_PACKAGE));
const {Client}=require("pg");
const {build}=require("esbuild");
const {drizzle}=require("drizzle-orm/node-postgres");
const {getTableColumns}=require("drizzle-orm");
const repo=fileURLToPath(new URL("../../../",import.meta.url));
const accounting=resolve(repo,"artifacts/api-server/src/lib/accounting.ts");
const schema=resolve(repo,"lib/db/src/schema/accounting.ts");
const currency=resolve(repo,"artifacts/api-server/src/lib/currencyTolerance.ts");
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
        "export {postCustomerPortalSalesInvoiceAtomic} from "+JSON.stringify(accounting)+";\n"+
        "export {accountingEntriesTable,accountingEntryLinesTable} from "+JSON.stringify(schema)+";",
        resolveDir:repo,sourcefile:"cp019b-test-entry.ts",loader:"ts"},
      bundle:true,platform:"node",format:"esm",packages:"external",outfile:output,
      plugins:[{name:"isolated-fixture-boundary",setup(b){
        b.onResolve({filter:/^@workspace\/db$/},()=>({path:"db",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/accountingSeed\.js$/},()=>({path:"seed",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/logger\.js$/},()=>({path:"logger",namespace:"fixture"}));
        b.onResolve({filter:/^\.\/currencyTolerance\.js$/},()=>({path:currency}));
        b.onResolve({filter:/^\./},args=>args.importer===accounting?{path:args.path,external:true}:null);
        b.onLoad({filter:/.*/,namespace:"fixture"},args=>{
          if(args.path==="db")return {contents:
            "export * from "+JSON.stringify(schema)+";\n"+
            "export const db=new Proxy({}, {get(){throw Error('GLOBAL_DB_FORBIDDEN_IN_CP019B')}});",
            resolveDir:repo,loader:"ts"};
          if(args.path==="seed")return {contents:"export function ensureAccountingSettings(){throw Error('SEED_FORBIDDEN')} export function applyAccountingEnumPatches(){throw Error('MIGRATION_FORBIDDEN')}"};
          return {contents:"export const logger={info(){},warn(){},error(){},debug(){}}"};
        });
      }}],
    });
    const {postCustomerPortalSalesInvoiceAtomic:post,accountingEntriesTable,accountingEntryLinesTable}=await import(pathToFileURL(output).href);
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
        const type=column.enumValues?.length?"text":column.getSQLType();
        return name+" "+type;
      }).join(",");
    }
    await client.query(`
      CREATE TEMP TABLE chart_of_accounts(id int primary key,company_id int,type text,is_active boolean,is_postable boolean,is_header boolean,status text);
      CREATE TEMP TABLE accounting_journals(id int primary key,company_id int,is_active boolean,type text);
      CREATE TEMP TABLE accounting_settings(company_id int,ar_account_id int,sales_journal_id int);
      CREATE TEMP TABLE financial_periods(company_id int,year int,month int,is_closed boolean,override_allowed boolean);
      CREATE TEMP TABLE journal_sequences(journal_prefix text,company_id int,year int,next_seq int,primary key(journal_prefix,company_id,year));
      CREATE TEMP TABLE accounting_entries(${createColumns(accountingEntriesTable)},checksum_hash text,unique(entry_number),unique(source,source_id));
      CREATE TEMP TABLE accounting_entry_lines(${createColumns(accountingEntryLinesTable)},foreign key(entry_id) references accounting_entries(id));
      CREATE TEMP TABLE ledger_events(company_id int,event_type text,period text,entry_id int references accounting_entries(id),actor text,payload jsonb);
      INSERT INTO chart_of_accounts VALUES(11,1,'asset',true,true,false,'ACTIVE'),(12,1,'revenue',true,true,false,'ACTIVE'),(13,1,'liability',true,true,false,'ACTIVE'),(14,2,'revenue',true,true,false,'ACTIVE');
      INSERT INTO accounting_journals VALUES(21,1,true,'sales');
      INSERT INTO accounting_settings VALUES(1,11,21);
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
    await client.query("insert into accounting_entries(company_id,journal_id,source,source_id,status,entry_number) values(1,21,'reversal',901,'posted','REV-FIXTURE')");
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,()=>post(qc,args)),/REVERSED_REQUIRES_REVIEW/);
    assert.equal(await count("accounting_entry_lines"),3);
    await client.query("ROLLBACK");
    console.log("CP-019B ACTUAL_CANONICAL_INVOICE_GL_PASS (disposable schema fixture; settlement/reversal posting excluded)");
  }finally{
    await client.query("ROLLBACK").catch(()=>{});
    await client.end().catch(()=>{});
    await rm(tmp,{recursive:true,force:true});
  }
});
