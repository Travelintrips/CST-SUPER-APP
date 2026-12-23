import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {dirname,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {mkdtemp,rm} from "node:fs/promises";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const {Client}=require("pg"),{build}=require("esbuild");
const root=fileURLToPath(new URL("../../../",import.meta.url));
const sourceDb="cp019b_fixture",restoreDb="cp025_restore_fixture";
const connect=async(db)=>{assert.ok([sourceDb,restoreDb].includes(db));const c=new Client({connectionString:"postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/"+db,ssl:false});await c.connect();assert.deepEqual((await c.query("SELECT current_database() db,current_user owner,current_setting('server_version_num')::int version")).rows[0],{db,owner:"cp019b_fixture",version:170006});return c};
const read=async(c,fn)=>{await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");try{return await fn()}finally{await c.query("ROLLBACK")}};
const quote=s=>'"'+s.replaceAll('"','""')+'"';
async function snapshot(c){
 const tables=(await c.query(`SELECT relname FROM pg_class x JOIN pg_namespace n ON n.oid=x.relnamespace WHERE n.nspname='public' AND relkind='r' ORDER BY relname`)).rows;
 const rows={};
 for(const {relname} of tables){
  rows[relname]=(await c.query(`SELECT count(*)::int n,encode(sha256(convert_to(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]'),'UTF8')),'hex') hash FROM public.${quote(relname)} t`)).rows[0];
 }
 const catalogs={};
 for(const [key,q] of Object.entries({
  acl:`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,COALESCE(c.relacl::text,'') acl,pg_get_userbyid(c.relowner) owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`,
  cols:`SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position`,
  constraints:`SELECT c.relname,k.conname,pg_get_constraintdef(k.oid) definition FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,k.conname`,
  policies:`SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname`,
  indexes:`SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename,indexname`,
  triggers:`SELECT c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`
 })){catalogs[key]=(await c.query(q)).rows}
 return {rows,catalogs};
}
test("CP025 isolated backup/restore, exact recovery manifest, impact and release gate",async()=>{
 assert.equal(process.env.GITHUB_ACTIONS,"true");
 const id=process.env.CP025_FIXTURE_CONTAINER;
 assert.match(id,/^[a-f0-9]{12,64}$/);
 assert.equal(execFileSync("docker",["inspect","--format","{{.Config.Image}}",id],{encoding:"utf8"}).trim(),"postgres:17.6");
 // Only the disposable Actions service container is allowed. No external DSN.
 const source=await connect(sourceDb);
 let restored;
 const tmp=await mkdtemp(resolve(dirname(dirname(process.env.CP019B_PG_PACKAGE)),"cp025-"));
 try{
  assert.equal((await source.query("SELECT count(*)::int n FROM public.customer_portal_legacy_quarantines")).rows[0].n,34);
  assert.equal((await source.query("SELECT count(*)::int n FROM public.customer_portal_settlement_batches WHERE id=700 AND canonical_key='customer_portal:payment:9501'")).rows[0].n,1);
  const baseline=await snapshot(source);
  const out=resolve(tmp,"recovery.mjs");
  await build({entryPoints:[resolve(root,"artifacts/api-server/src/lib/customerPortalLegacyRecovery.ts")],outfile:out,format:"esm",platform:"node",bundle:true,packages:"external"});
  const {prepareCustomerPortalLegacyRecovery:plan,verifyCustomerPortalLegacyRecoverySnapshot:verify}=await import(pathToFileURL(out).href);
  const original=await read(source,()=>plan(source,1));
  assert.equal(original.release,"HOLD");assert.equal(original.approvalAllowed,false);assert.equal(original.mutationAllowed,false);
  assert.ok(original.groups.length>=47);assert.ok(original.groups.every(g=>g.decision==="HOLD"&&g.mayModify===false&&g.requiredEvidence.length>0));
  assert.match(original.manifestDigest,/^[a-f0-9]{64}$/);
  assert.equal((await read(source,()=>verify(source,1,original.manifestDigest))).snapshotMatches,true);
  await assert.rejects(read(source,()=>plan(source,2)),/scope/);
  await assert.rejects(read(source,()=>verify(source,1,"a".repeat(64))),/stale snapshot/);
  const dump=execFileSync("docker",["exec",id,"pg_dump","--format=custom","--username=cp019b_fixture","--dbname="+sourceDb],{maxBuffer:32*1024*1024});
  assert.ok(dump.length>1000);
  execFileSync("docker",["exec",id,"createdb","--username=cp019b_fixture",restoreDb]);
  execFileSync("docker",["exec","-i",id,"pg_restore","--exit-on-error","--username=cp019b_fixture","--dbname="+restoreDb],{input:dump,maxBuffer:32*1024*1024});
  restored=await connect(restoreDb);
  assert.deepEqual(await snapshot(restored),baseline);
  assert.deepEqual(await read(restored,()=>plan(restored,1)),original);
  console.log("CP025_POSTGRES_17_6_LOGICAL_DUMP_RESTORE_EXACT_ROWS_SCHEMA_ACL_RLS_PASS");
  // Deliberately simulate financial changes only inside the restored copy.
  // The bank amount can change while both old and new amounts are still wrong;
  // CP025 must reject a stale review even when CP024 flags do not change.
  await restored.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try{
   await restored.query("UPDATE public.bank_mutations SET amount=46 WHERE id=5001");
   const altered=await plan(restored,1);
   assert.deepEqual(altered.groups,original.groups);
   assert.notEqual(altered.sourceFingerprint,original.sourceFingerprint);
   assert.notEqual(altered.manifestDigest,original.manifestDigest);
   await assert.rejects(verify(restored,1,original.manifestDigest),/stale snapshot/);
   await restored.query("SAVEPOINT cp025_impact");
   await restored.query("UPDATE public.payments SET amount=101 WHERE id=6004");
   await restored.query("UPDATE public.accounting_entry_lines SET debit=101 WHERE id=20008");
   assert.notEqual((await plan(restored,1)).manifestDigest,original.manifestDigest);
   await restored.query("ROLLBACK TO SAVEPOINT cp025_impact");
   assert.equal((await plan(restored,1)).manifestDigest,altered.manifestDigest);
  }finally{await restored.query("ROLLBACK")}
  assert.deepEqual(await snapshot(restored),baseline);
  assert.deepEqual(await snapshot(source),baseline);
  assert.equal((await read(restored,()=>verify(restored,1,original.manifestDigest))).snapshotMatches,true);
  console.log("CP025_STALE_MANIFEST_AND_PAYMENT_GL_BANK_IMPACT_ROLLBACK_PASS");
  // Restoring a database or matching the digest cannot turn a HOLD into PASS.
  assert.equal((await read(restored,()=>verify(restored,1,original.manifestDigest))).approvalAllowed,false);
  await restored.query("BEGIN");
  try{
   await assert.rejects(restored.query("DELETE FROM public.customer_portal_legacy_quarantines"),/CP023_QUARANTINE_APPEND_ONLY/);
  }finally{await restored.query("ROLLBACK")}
  console.log("CP025_RESTORE_HISTORY_IMMUTABILITY_AND_RELEASE_HOLD_PASS");
 }finally{if(restored)await restored.end();await source.end();await rm(tmp,{recursive:true,force:true})}
});
