import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {dirname,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {mkdtemp,rm} from "node:fs/promises";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const {Client}=require("pg"),{build}=require("esbuild");
const root=fileURLToPath(new URL("../../../",import.meta.url));
const quote=s=>'"'+s.replaceAll('"','""')+'"';
test("CP026 catalog-only DEV preflight and fail-closed release config",async()=>{
 assert.equal(process.env.GITHUB_ACTIONS,"true");
 const c=new Client({connectionString:"postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture",ssl:false});
 const tmp=await mkdtemp(resolve(dirname(dirname(process.env.CP019B_PG_PACKAGE)),"cp026-"));
 await c.connect();
 try{
  assert.deepEqual((await c.query("SELECT current_database() db,current_user owner,current_setting('server_version_num')::int version")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture",version:170006});
  assert.equal((await c.query("SELECT to_regclass('public.customer_portal_settlement_batches') IS NULL clean")).rows[0].clean,true);
  const out=resolve(tmp,"preflight.mjs");
  await build({entryPoints:[resolve(root,"artifacts/api-server/src/lib/customerPortalDevPreflight.ts")],outfile:out,format:"esm",platform:"node",bundle:true,packages:"external"});
  const {requiredColumns,inspectCustomerPortalDevSchema:inspect,assessCustomerPortalDevConfig:assess}=await import(pathToFileURL(out).href);
  assert.equal(requiredColumns.length,113);
  // Catalog-only fixture. Actual CP022 migration and real financial adapter
  // are separately tested in the same CI workflow.
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try{
   const enums=["sales_doc_status","sales_invoice_status","payment_ref_kind","payment_provider","payment_status","accounting_entry_status","accounting_entry_source"];
   for(const en of enums)await c.query("CREATE TYPE public."+quote(en)+" AS ENUM ('fixture')");
   for(const r of ["anon","authenticated","service_role"])await c.query("CREATE ROLE "+quote(r)+" NOLOGIN");
   const grouped=Object.groupBy(requiredColumns,x=>x[0]);
   for(const [table,columns] of Object.entries(grouped)){
    await c.query("CREATE TABLE public."+quote(table)+"("+columns.map(([,name,type])=>quote(name)+" "+type).join(",")+")");
    await c.query("ALTER TABLE public."+quote(table)+" ENABLE ROW LEVEL SECURITY");
   }
   const baseline=await inspect(c,1);
   assert.equal(baseline.matchedColumns,113);assert.equal(baseline.expectedTables,14);assert.equal(baseline.rlsEnabledTables,14);
   assert.equal(baseline.preMigrationCatalogReady,true);assert.equal(baseline.state,"CATALOG_COMPATIBLE_NOT_AUTHORIZED");
   await assert.rejects(inspect(c,2),/scope/);
   await c.query("SAVEPOINT drift");
   await c.query("ALTER TABLE public.bank_mutations ALTER COLUMN bank_account_id TYPE integer USING bank_account_id::integer");
   const drift=await inspect(c,1);assert.equal(drift.preMigrationCatalogReady,false);assert.deepEqual(drift.mismatches,["bank_mutations.bank_account_id"]);
   await c.query("ROLLBACK TO SAVEPOINT drift");
   await c.query("ALTER TABLE public.ledger_events DISABLE ROW LEVEL SECURITY");
   assert.equal((await inspect(c,1)).state,"SCHEMA_OR_SECURITY_DRIFT");
   await c.query("ALTER TABLE public.ledger_events ENABLE ROW LEVEL SECURITY");
   await c.query("ALTER TABLE public.customer_portal_settlement_batches ADD COLUMN cp022_admitted boolean");
   const partial=await inspect(c,1);assert.equal(partial.preMigrationCatalogReady,false);assert.equal(partial.state,"INSTALLED_OR_PARTIAL_REVIEW_REQUIRED");
   assert.ok(partial.candidateObjects.includes("cp022_admitted"));
   await c.query("ROLLBACK");
  }catch(e){await c.query("ROLLBACK");throw e}
  assert.equal((await c.query("SELECT to_regclass('public.customer_portal_settlement_batches') IS NULL clean")).rows[0].clean,true);
  console.log("CP026_113_COLUMN_14_TABLE_READ_ONLY_CATALOG_DRIFT_RLS_PARTIAL_INSTALL_PASS");
  const ref="abcdefghijklmnopqrst",good={APP_ENV:"development",NODE_ENV:"development",SUPABASE_DATABASE_URL_DEV:"postgresql://fixture:secret@db."+ref+".supabase.co/postgres",CUSTOMER_PORTAL_FINANCE_MODE:"central",CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS:"enabled",CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID:"fixture-owner",CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN:"https://fixture.invalid"};
  const result=assess(good,ref);
  assert.equal(result.configurationReady,true);assert.equal(result.release,"HOLD");assert.equal(result.deploymentAllowed,false);assert.equal(result.approvalAllowed,false);
  assert.ok(!JSON.stringify(result).includes("secret"));assert.ok(!JSON.stringify(result).includes("fixture-owner"));
  for(const bad of [{...good,NODE_ENV:"production"},{...good,APP_ENV:"production"},{...good,CUSTOMER_PORTAL_FINANCE_MODE:"legacy"},{...good,CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS:"disabled"},{...good,SUPABASE_DATABASE_URL_DEV:"postgresql://fixture:secret@db.zyxwvutsrqponmlkjihg.supabase.co/postgres"},{...good,CUSTOMER_PORTAL_LEGACY_QUARANTINE_ENABLED:"true"}]){
   assert.equal(assess(bad,ref).configurationReady,false);assert.equal(assess(bad,ref).deploymentAllowed,false);
  }
  assert.equal(assess(good,"").configurationReady,false);
  console.log("CP026_CONFIG_TARGET_AND_OWNER_FAIL_CLOSED_NO_DEPLOY_AUTHORITY_PASS");
 }finally{await c.end();await rm(tmp,{recursive:true,force:true})}
});
