import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {DEV_REF,protectedTables,assessCustomerPortalDevReleaseFence as assess,inspectCustomerPortalRuntimeRoleFence as inspect} from "../src/lib/customerPortalDevReleaseFence.ts";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const {Client}=require("pg");
const dsn="postgresql://postgres:fixture-only-not-real@db."+DEV_REF+".supabase.co:5432/postgres?sslmode=verify-full";
const valid={APP_ENV:"development",NODE_ENV:"development",CUSTOMER_PORTAL_EXPECTED_DEV_PROJECT_REF:DEV_REF,
 SUPABASE_DATABASE_URL_DEV:dsn,SUPABASE_MIGRATION_URL:dsn,SUPABASE_URL_DEV:"https://"+DEV_REF+".supabase.co",
 DISABLE_BACKGROUND_WORKERS:"true",DISABLE_WORKERS:"true",RECONCILIATION_WORKER_ENABLED:"false",
 SAFE_DEV_TEST_MODE:"true",DISABLE_WHATSAPP:"true",DISABLE_EMAIL:"true",DISABLE_WEBHOOKS:"true",MOCK_PAYMENT:"true",MOCK_STORAGE:"true",
 CUSTOMER_PORTAL_FINANCE_MODE:"central",CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS:"enabled",CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID:"fixture-owner",
 CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN:"https://dev-bizportal.cstlogistic.co.id"};
test("CP028 target and candidate config is fail-closed without release authority",()=>{
 const v=assess(valid);assert.equal(v.configurationContractMatches,true);assert.equal(v.release,"HOLD");assert.equal(v.deploymentAllowed,false);assert.equal(v.workerActivationAllowed,false);
 assert.ok(!JSON.stringify(v).includes("fixture-only"));assert.ok(!JSON.stringify(v).includes("fixture-owner"));
 const pooled="postgresql://postgres."+DEV_REF+":fixture@aws-0-region.pooler.supabase.com:5432/postgres?sslmode=verify-full";
 assert.equal(assess({...valid,SUPABASE_DATABASE_URL_DEV:pooled}).configurationContractMatches,true);
 for(const bad of [
  {SUPABASE_DATABASE_URL_DEV:dsn.replace("db."+DEV_REF+".supabase.co","db."+DEV_REF+".supabase.co.invalid")},
  {SUPABASE_DATABASE_URL_DEV:dsn.replace(":5432",":6543")},
  {SUPABASE_DATABASE_URL_DEV:dsn+"&host=other.invalid"},
  {SUPABASE_DATABASE_URL_DEV:dsn.replace("verify-full","disable")},
  {SUPABASE_DATABASE_URL_DEV:dsn.replace("/postgres?","/wrong?")},
  {SUPABASE_DATABASE_URL_DEV:pooled.replace("postgres."+DEV_REF,"postgres.notdev")},
  {SUPABASE_MIGRATION_URL:"postgresql://postgres:fixture@db.nzdweipzckfszczzqtuw.supabase.co/postgres"},
  {DATABASE_URL:"postgresql://postgres:fixture@elsewhere.invalid/postgres"},
  {CUSTOMER_PORTAL_EXPECTED_DEV_PROJECT_REF:"nzdweipzckfszczzqtuw"},
  {SUPABASE_URL_DEV:"https://elsewhere.invalid"},
  {REPLIT_DEPLOYMENT:"1"},{NODE_ENV:"production"},{APP_ENV:"production"},
  {DISABLE_BACKGROUND_WORKERS:"false"},{DISABLE_WORKERS:undefined},{KEEP_WORKERS:"true"},{RECONCILIATION_WORKER_ENABLED:"true"},
  {MOCK_PAYMENT:"false"},{ALLOW_DEV_AI_REQUESTS:"true"},{ALLOW_DEV_STORAGE_WRITES:"true"},
  {CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN:"https://bizportal.cstlogistic.co.id"},
  {CUSTOMER_PORTAL_LEGACY_QUARANTINE_ENABLED:"true"}
 ]){const a=assess({...valid,...bad});assert.equal(a.configurationContractMatches,false,JSON.stringify(Object.keys(bad)));assert.equal(a.deploymentAllowed,false)}
 console.log("CP028_FIXED_DEV_TARGET_ALIAS_WORKER_OUTBOUND_FENCE_PASS");
});
test("CP028 catalog checks exact roles, effective privileges, policies and runtime role",async()=>{
 assert.equal(process.env.GITHUB_ACTIONS,"true");
 const c=new Client({connectionString:"postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture",ssl:false});
 await c.connect();
 try{
  assert.deepEqual((await c.query("SELECT current_database() db,current_user owner,current_setting('server_version_num')::int version")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture",version:170006});
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const empty=await inspect(c,1);assert.equal(empty.catalogMatches,false);assert.equal(empty.deploymentAllowed,false);await c.query("ROLLBACK");
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  const roles=["anon","authenticated","service_role","cp022_portal_producer","cp022_finance_consumer","cp028_bridge"];
  for(const role of roles)await c.query("CREATE ROLE "+role+" NOLOGIN NOINHERIT NOSUPERUSER "+(role==="service_role"?"BYPASSRLS":"NOBYPASSRLS"));
  for(const table of protectedTables){
   await c.query("CREATE TABLE public."+table+"(company_id integer NOT NULL,amount integer NOT NULL)");
   await c.query("ALTER TABLE public."+table+" ENABLE ROW LEVEL SECURITY; ALTER TABLE public."+table+" FORCE ROW LEVEL SECURITY");
   await c.query("REVOKE ALL ON public."+table+" FROM PUBLIC,anon,authenticated,service_role");
  }
  const [invoice,refund,credit,quarantine,items]=protectedTables;
  const p="cp022_portal_producer", f="cp022_finance_consumer";
  for(const table of [invoice,refund,credit])await c.query("GRANT SELECT ON "+table+" TO "+p+","+f);
  for(const table of [quarantine,items])await c.query("GRANT SELECT ON "+table+" TO "+f);
  await c.query("GRANT INSERT ON "+invoice+" TO "+p+"; GRANT INSERT ON "+refund+","+credit+" TO "+f);
  for(const [name,table,role] of [["cp022_invoice_read",invoice,p+","+f],["cp022_refund_read",refund,p+","+f],["cp022_credit_read",credit,p+","+f],["cp023_group_read",quarantine,f],["cp023_item_read",items,f]])
   await c.query("CREATE POLICY "+name+" ON "+table+" FOR SELECT TO "+role+" USING(company_id=1)");
  for(const [name,table,role] of [["cp022_invoice_write",invoice,p],["cp022_refund_write",refund,f],["cp022_credit_write",credit,f]])
   await c.query("CREATE POLICY "+name+" ON "+table+" FOR INSERT TO "+role+" WITH CHECK(company_id=1)");
  let a=await inspect(c,1);assert.equal(a.catalogMatches,true);assert.equal(a.runtimeFinanceRoleExact,false);assert.equal(a.deploymentAllowed,false);
  await c.query("SET LOCAL ROLE "+f);a=await inspect(c,1);assert.equal(a.runtimeFinanceRoleExact,true);assert.equal(a.catalogMatches,true);await c.query("RESET ROLE");
  for(const [change,check] of [
   ["GRANT SELECT(amount) ON "+invoice+" TO anon","apiAccessDenied"],
   ["GRANT SELECT ON "+refund+" TO cp028_bridge; GRANT cp028_bridge TO authenticated WITH INHERIT FALSE, SET TRUE","apiAccessDenied"],
   ["GRANT "+p+" TO authenticated WITH INHERIT FALSE, SET TRUE","apiMembershipDenied"],
   ["GRANT DELETE ON "+credit+" TO "+f,"privilegeMatrixExact"],
   ["ALTER TABLE "+refund+" NO FORCE ROW LEVEL SECURITY","catalogMatches"],
   ["CREATE POLICY extra ON "+invoice+" FOR SELECT TO "+p+" USING(true)","policiesExact"],
   ["ALTER ROLE "+f+" BYPASSRLS","internalRolesConstrained"],
   ["REVOKE SELECT ON "+invoice+" FROM "+p,"privilegeMatrixExact"],
   ["GRANT SELECT ON "+invoice+" TO PUBLIC","apiAccessDenied"]
  ]){
   await c.query("SAVEPOINT drift");await c.query(change);a=await inspect(c,1);assert.equal(a[check],false,change);assert.equal(a.catalogMatches,false);assert.equal(a.deploymentAllowed,false);await c.query("ROLLBACK TO SAVEPOINT drift");await c.query("RELEASE SAVEPOINT drift");
  }
  await assert.rejects(inspect(c,2),/scope/);
  await c.query("ROLLBACK");
  console.log("CP028_FORCE_RLS_EFFECTIVE_COLUMN_GRANTS_SET_ROLE_POLICY_DRIFT_PASS");
 }finally{await c.end()}
});
