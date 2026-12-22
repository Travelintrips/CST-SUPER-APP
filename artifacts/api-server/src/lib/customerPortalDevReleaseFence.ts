import type {PoolClient} from "pg";
type Client=Pick<PoolClient,"query">;
export const DEV_REF="xssrfshdrtdfupgqwfdw";
const producer="cp022_portal_producer",consumer="cp022_finance_consumer";
const apiRoles=["anon","authenticated","service_role"];
export const protectedTables=[
 "customer_portal_invoice_finance_events","customer_portal_payment_refunds","customer_portal_credit_notes",
 "customer_portal_legacy_quarantines","customer_portal_legacy_quarantine_items"
] as const;
const privileges=["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER","MAINTAIN"];
// Only standard Supabase direct/session pooler DSNs; no URI query overrides,
// unknown hosts, transaction pooler, fragments, or database-name substitutions.
function exactDevDsn(raw:string|undefined):boolean{
 if(!raw)return false;
 try{
  const u=new URL(raw);
  if(!["postgres:","postgresql:"].includes(u.protocol)||u.pathname!=="/postgres"||
    (u.port!==""&&u.port!=="5432")||u.hash||!u.username||!u.password)return false;
  if([...u.searchParams.keys()].some(k=>k!=="sslmode")||u.searchParams.getAll("sslmode").length>1||
    (u.searchParams.has("sslmode")&&u.searchParams.get("sslmode")!=="verify-full"))return false;
  const username=decodeURIComponent(u.username);
  const direct=u.hostname===`db.${DEV_REF}.supabase.co`&&username==="postgres";
  const pooled=/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)&&username===`postgres.${DEV_REF}`;
  return direct||pooled;
 }catch{return false}
}
/** Inspect proposed settings only; no connection or authority, even when all checks match. */
export function assessCustomerPortalDevReleaseFence(env:Record<string,string|undefined>){
 const yes=(key:string)=>env[key]==="true";
 const off=(key:string)=>env[key]==="false";
 const keys=["DATABASE_URL","SUPABASE_DATABASE_URL","SUPABASE_PG_URL"];
 const checks={
  exactDevEnvironment:env.APP_ENV==="development"&&env.NODE_ENV==="development"&&!env.REPLIT_DEPLOYMENT,
  fixedDevReference:env.CUSTOMER_PORTAL_EXPECTED_DEV_PROJECT_REF===DEV_REF,
  runtimeDsn:exactDevDsn(env.SUPABASE_DATABASE_URL_DEV),
  migrationDsn:exactDevDsn(env.SUPABASE_MIGRATION_URL),
  noConflictingDsnAliases:keys.every(k=>!env[k]||exactDevDsn(env[k])),
  apiUrl:env.SUPABASE_URL_DEV===`https://${DEV_REF}.supabase.co`,
  workersExplicitlyOff:yes("DISABLE_BACKGROUND_WORKERS")&&yes("DISABLE_WORKERS")&&off("RECONCILIATION_WORKER_ENABLED")&&env.KEEP_WORKERS!=="true",
  outboundConfig:yes("SAFE_DEV_TEST_MODE")&&yes("DISABLE_WHATSAPP")&&yes("DISABLE_EMAIL")&&yes("DISABLE_WEBHOOKS")&&yes("MOCK_PAYMENT")&&yes("MOCK_STORAGE")&&env.ALLOW_DEV_STORAGE_WRITES!=="true"&&env.ALLOW_DEV_AI_REQUESTS!=="true",
  quarantineOff:env.CUSTOMER_PORTAL_LEGACY_QUARANTINE_ENABLED!=="true",
  financeOwnerConfigured:env.CUSTOMER_PORTAL_FINANCE_MODE==="central"&&env.CUSTOMER_PORTAL_FINANCE_OWNER_ACTIONS==="enabled"&&!!env.CUSTOMER_PORTAL_FINANCE_OWNER_USER_ID?.trim()&&env.CUSTOMER_PORTAL_FINANCE_OWNER_ORIGIN==="https://dev-bizportal.cstlogistic.co.id"
 };
 return {checks,configurationContractMatches:Object.values(checks).every(Boolean),release:"HOLD" as const,
 deploymentAllowed:false,approvalAllowed:false,workerActivationAllowed:false,
 stillRequired:["VERIFIED_DEV_HOST_AND_IMAGE","TLS_AND_RUNTIME_DSN_READBACK","ACTUAL_BACKUP_AND_RESTORE","RUNTIME_ROLE_AND_OWNER_SESSION","STARTUP_MIGRATION_AND_EGRESS_ISOLATION","INDEPENDENT_BANK_EVIDENCE","SEPARATE_OWNER_AUTHORIZATION"]};
}
function permitted(role:string,table:string,privilege:string){
 if(role===producer)return privilege==="SELECT"&&!table.includes("legacy_")||privilege==="INSERT"&&table===protectedTables[0];
 if(role===consumer)return privilege==="SELECT"||privilege==="INSERT"&&(table===protectedTables[1]||table===protectedTables[2]);
 return false;
}
const expectedPolicies=[
 ["cp022_invoice_read",protectedTables[0],"SELECT",[producer,consumer]],
 ["cp022_invoice_write",protectedTables[0],"INSERT",[producer]],
 ["cp022_refund_read",protectedTables[1],"SELECT",[producer,consumer]],
 ["cp022_refund_write",protectedTables[1],"INSERT",[consumer]],
 ["cp022_credit_read",protectedTables[2],"SELECT",[producer,consumer]],
 ["cp022_credit_write",protectedTables[2],"INSERT",[consumer]],
 ["cp023_group_read",protectedTables[3],"SELECT",[consumer]],
 ["cp023_item_read",protectedTables[4],"SELECT",[consumer]]
] as const;
const norm=(s:unknown)=>typeof s==="string"?s.replace(/[\s()]/g,""):"";
export async function inspectCustomerPortalRuntimeRoleFence(client:Client,companyId:number){
 if(companyId!==1)throw Error("CP028_REVIEW_REQUIRED: scope");
 if((await client.query("SHOW transaction_isolation")).rows[0]?.transaction_isolation!=="repeatable read")throw Error("CP028_REVIEW_REQUIRED: consistent snapshot");
 const result=await client.query(`
 WITH RECURSIVE reach(root,oid) AS(
 SELECT rolname::text,oid FROM pg_roles WHERE rolname=ANY($1::text[])
 UNION SELECT reach.root,m.roleid FROM reach JOIN pg_auth_members m ON m.member=reach.oid
 ),rels AS(
 SELECT c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY($2::text[])
 ),api_access AS(
 SELECT DISTINCT reach.root,r.relname FROM reach CROSS JOIN rels r JOIN pg_roles u ON u.oid=reach.oid
 WHERE reach.root=ANY($3::text[]) AND (u.rolsuper OR r.relowner=u.oid OR
 EXISTS(SELECT 1 FROM unnest($4::text[]) p(priv) WHERE has_table_privilege(u.oid,r.oid,p.priv)) OR
 EXISTS(SELECT 1 FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p(priv) WHERE has_any_column_privilege(u.oid,r.oid,p.priv)))
 )
 SELECT
 (SELECT count(*)::int FROM rels) tables,
 (SELECT count(*)::int FROM rels WHERE relrowsecurity AND relforcerowsecurity) forced,
 (SELECT count(*)::int FROM pg_roles WHERE rolname=ANY($3::text[])) api_roles,
 (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('cp022_portal_producer','cp022_finance_consumer') AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication) internal_roles,
 (SELECT count(*)::int FROM reach WHERE root IN ('cp022_portal_producer','cp022_finance_consumer') AND oid<>(SELECT oid FROM pg_roles WHERE rolname=reach.root)) internal_parent_roles,
 (SELECT count(*)::int FROM api_access) api_access,
 (SELECT count(*)::int FROM reach JOIN pg_roles u ON u.oid=reach.oid WHERE reach.root=ANY($3::text[]) AND u.rolname IN ('cp022_portal_producer','cp022_finance_consumer')) api_internal_membership,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('role',u.rolname,'table',r.relname,'privilege',p.priv,'tableAllowed',has_table_privilege(u.oid,r.oid,p.priv),'columnAllowed',CASE WHEN p.priv IN ('SELECT','INSERT','UPDATE','REFERENCES') THEN has_any_column_privilege(u.oid,r.oid,p.priv) ELSE false END)),'[]') FROM pg_roles u CROSS JOIN rels r CROSS JOIN unnest($4::text[]) p(priv) WHERE u.rolname IN ('cp022_portal_producer','cp022_finance_consumer')) matrix,
 current_user='cp022_finance_consumer' AS runtime_role_exact
 `,[[...apiRoles,producer,consumer],protectedTables,apiRoles,privileges]);
 const row=result.rows[0];
 if(!row||!Array.isArray(row.matrix))throw Error("CP028_REVIEW_REQUIRED: catalog result");
 const policies=(await client.query("SELECT policyname,tablename,cmd,roles::text[] roles,qual,with_check,permissive FROM pg_policies WHERE schemaname='public' AND tablename=ANY($1::text[])",[protectedTables])).rows;
 const policiesExact=policies.length===expectedPolicies.length&&expectedPolicies.every(([name,table,cmd,roles])=>{
  const p=policies.find(p=>p.policyname===name&&p.tablename===table&&p.cmd===cmd);
  return !!p&&p.permissive==="PERMISSIVE"&&Array.isArray(p.roles)&&p.roles.length===roles.length&&roles.every(r=>p.roles.includes(r))&&
    (cmd==="SELECT"?norm(p.qual)==="company_id=1"&&p.with_check===null:norm(p.with_check)==="company_id=1"&&p.qual===null);
 });
 const matrixExact=row.matrix.length===2*protectedTables.length*privileges.length&&row.matrix.every((x:{role:string;table:string;privilege:string;tableAllowed:boolean;columnAllowed:boolean})=>x.tableAllowed===permitted(x.role,x.table,x.privilege)&&(!x.columnAllowed||permitted(x.role,x.table,x.privilege)));
 const catalogMatches=row.tables===protectedTables.length&&row.forced===protectedTables.length&&row.api_roles===3&&row.internal_roles===2&&row.internal_parent_roles===0&&row.api_access===0&&row.api_internal_membership===0&&matrixExact&&policiesExact;
 return {expectedProtectedTables:protectedTables.length,protectedTables:row.tables,forcedRlsTables:row.forced,expectedApiRolesPresent:row.api_roles===3,apiAccessDenied:row.api_access===0&&row.api_roles===3,apiMembershipDenied:row.api_internal_membership===0&&row.api_roles===3,internalRolesConstrained:row.internal_roles===2&&row.internal_parent_roles===0,privilegeMatrixExact:matrixExact,policiesExact,catalogMatches,runtimeFinanceRoleExact:row.runtime_role_exact===true,release:"HOLD" as const,approvalAllowed:false,deploymentAllowed:false};
}
