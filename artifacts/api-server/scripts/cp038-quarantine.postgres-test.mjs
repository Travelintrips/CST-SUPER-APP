import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const {Client}=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json")("pg");
const opts={host:"127.0.0.1",port:55433,user:"cp019b_fixture",password:"cp019b-fixture-only",ssl:false};
const read=name=>readFile(new URL(name,import.meta.url),"utf8");
test("CP038 retired harnesses fail before dependencies or credentials",async()=>{
 for(const name of ["cf-cp-6-e2e-harness.mjs","cf-cp-6c-jasa-harness.mjs",".cf-cp-6c-jasa-harness.mjs"]){
  const run=spawnSync(process.execPath,[fileURLToPath(new URL(name,import.meta.url))],{env:{},encoding:"utf8"});
  assert.notEqual(run.status,0);assert.match(run.stderr,/CP038_LEGACY_LIVE_QA_DISABLED/);
  assert.doesNotMatch(await read(name),/import |connect\(|load-secrets|process\.env/);
 }
 const pkg=JSON.parse(await read("../package.json"));
 assert.equal(pkg.scripts["cf-cp-6:dev"],"node ./scripts/cf-cp-6-e2e-harness.mjs");
 assert.equal(pkg.scripts["cf-cp-6c:jasa:dev"],"node ./scripts/cf-cp-6c-jasa-harness.mjs");
 console.log("CP038_LIVE_QA_ENTRYPOINTS_FAIL_CLOSED_PASS");
});
test("CP038 append-only quarantine protects history and revalidates evidence",async()=>{
 const admin=new Client({...opts,database:"cp019b_fixture"});await admin.connect();
 let db,created=false,role=false;
 try{
  const ddl=await read("cp038-quarantine-rehearsal.sql");
  await assert.rejects(admin.query(ddl),/CP038_DISPOSABLE_DATABASE_REQUIRED/);await admin.query("rollback");
  await admin.query("create database cp038_fixture");created=true;
  db=new Client({...opts,database:"cp038_fixture"});await db.connect();
  await db.query(await read("cp035-evidence-fixture.sql"));
  await db.query((await read("cp036-evidence-fixture.sql")).split("INSERT INTO")[0]);
  await db.query(await read("cp037-evidence-fixture.sql"));
  await db.query("insert into cp036_company_evidence values(1,true); insert into cp036_invoice_evidence values(101,true,true,false,false,false),(102,false,false,false,false,false),(103,false,false,false,false,false); insert into cp036_entry_evidence values(1,'sales_documents',false,false); insert into sales_documents values(104,0,'order','confirmed','to_invoice',null,null,10,0)");
  const hash=async()=>JSON.stringify((await db.query("select (select jsonb_agg(to_jsonb(d) order by id) from sales_documents d) d,(select jsonb_agg(to_jsonb(p) order by id) from payments p) p,(select jsonb_agg(to_jsonb(e) order by id) from accounting_entries e) g,(select jsonb_agg(to_jsonb(l) order by id) from accounting_entry_lines l) l,(select count(*) from ar_subledger) a")).rows);
  const before=await hash();
  await db.query(ddl);
  const decision=async id=>(await db.query("select decision from cp038_review.document_review where id=$1",[id])).rows[0].decision;
  assert.equal(await decision(101),"QA_REVIEW_ONLY");
  assert.equal(await decision(102),"ISSUANCE_EVIDENCE_HOLD");
  assert.equal(await decision(104),"COMPANY_IDENTITY_HOLD");
  assert.equal((await db.query("select decision from cp038_review.gl_review where id=1")).rows[0].decision,"QA_TYPED_LINK_REVIEW");
  assert.equal(await hash(),before);
  await assert.rejects(db.query("update cp038_review.quarantine set payment_count=2"),/CP038_APPEND_ONLY/);
  await assert.rejects(db.query("delete from cp038_review.quarantine"),/CP038_APPEND_ONLY/);
  await assert.rejects(db.query("truncate cp038_review.quarantine"),/CP038_APPEND_ONLY/);
  await assert.rejects(db.query("insert into cp038_review.quarantine(document_id,company_id,evidence_sha,payment_count,classification) values(102,1,repeat('0',64),1,'QA_CFCP6C_CORROBORATED')"),/CP038_EVIDENCE_REJECTED/);
  await db.query("create role cp038_qa_reader nologin nobypassrls");role=true;
  await db.query("grant usage on schema cp038_review to cp038_qa_reader; grant select,update,delete on cp038_review.quarantine to cp038_qa_reader; set role cp038_qa_reader");
  assert.equal((await db.query("select count(*)::int n from cp038_review.quarantine")).rows[0].n,0);
  assert.equal((await db.query("update cp038_review.quarantine set payment_count=2")).rowCount,0);
  await db.query("reset role");
  await db.query("update cp037_payment_provenance set bank_reference_matches=1 where id=1");
  assert.equal(await decision(101),"STALE_EVIDENCE_HOLD");
  await db.query("update cp037_payment_provenance set bank_reference_matches=0 where id=1; insert into payments values(3,2,'sales',101,'paid',1)");
  assert.equal(await decision(101),"STALE_EVIDENCE_HOLD");
  await db.query("delete from payments where id=3; insert into payments values(4,1,'sales',101,'pending',1)");
  assert.equal(await decision(101),"STALE_EVIDENCE_HOLD");
  await db.query("delete from payments where id=4");
  assert.equal(await decision(101),"QA_REVIEW_ONLY");
  assert.equal(await hash(),before);
  console.log("CP038_QUARANTINE_APPEND_ONLY_RLS_STALE_CROSS_COMPANY_HISTORY_PASS");
 }finally{if(db)await db.end();if(created)await admin.query("drop database cp038_fixture");if(role)await admin.query("drop role cp038_qa_reader");await admin.end();}
});
