import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const {Client}=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json")("pg");
const opts={host:"127.0.0.1",port:55433,user:"cp019b_fixture",password:"cp019b-fixture-only",ssl:false};
const read=async name=>readFile(new URL(name,import.meta.url),"utf8");
const flatten=r=>(Array.isArray(r)?r:[r]).flatMap(x=>(x.rows??[]).map(y=>Object.values(y)[0]));
test("CP044 historical GL requires signed AR allocation, explicit ownership and canonical source; AR admission always denied",async()=>{
 const admin=new Client({...opts,database:"cp019b_fixture"});await admin.connect();
 let db,created=false;
 try{
  assert.equal((await admin.query("select current_database() db")).rows[0].db,"cp019b_fixture");
  await admin.query("create database cp044_fixture");created=true;
  db=new Client({...opts,database:"cp044_fixture"});await db.connect();
  await db.query(await read("./cp035-evidence-fixture.sql"));await db.query(await read("./cp036-evidence-fixture.sql"));
  const audit=await read("./cp044-historical-ar-gl-review.sql");
  const check=async()=>flatten(await db.query(audit));
  const expect=async(...expected)=>{const result=await check();for(const v of expected)assert.ok(result.includes(v),v+" "+JSON.stringify(result));assert.ok(result.includes("CP044_AR_RECONSTRUCTION_AUTHORIZED|false"));};
  await expect("CP044_PAYMENT|AR_CREDIT_ALLOCATION_HOLD|1","CP044_CANONICAL_LIFECYCLE_COMPLETE|false","CP044_AR_EXISTING|0");
  await db.query("update accounting_entry_lines set company_id=1 where id=1; update accounting_entry_lines set debit=0,credit=100 where id=3; update accounting_entry_lines set debit=100,credit=0 where id=4; insert into chart_of_accounts values (13,1,'asset',true,true,false,'ACTIVE'); update accounting_entry_lines set account_id=13 where id=4");
  await expect("CP044_INVOICE|INVOICE_LEDGER_REVIEW_CANDIDATE|1","CP044_PAYMENT|PAYMENT_LINEAGE_HOLD|1");
  await db.query("update accounting_entries set source_module='customer_portal',source_event_id='customer_portal:payment:1:bank_mutation:1' where id=2");
  await expect("CP044_PAYMENT|PAYMENT_LEDGER_REVIEW_CANDIDATE|1","CP044_CANONICAL_LIFECYCLE_COMPLETE|false");
  await db.query("update accounting_entry_lines set company_id=null where id=3");
  await expect("CP044_PAYMENT|PAYMENT_LINEAGE_HOLD|1");
  await db.query("update accounting_entry_lines set company_id=2 where id=3");
  await expect("CP044_PAYMENT|PAYMENT_LINEAGE_HOLD|1");
  await db.query("update accounting_entry_lines set company_id=1 where id=3; insert into accounting_entries select * from accounting_entries where id=2");
  await assert.rejects(db.query(audit),/CP044_DUPLICATE_SOURCE_ID/);await db.query("rollback");
  assert.equal((await db.query("select count(*)::int n from ar_subledger")).rows[0].n,0);
  console.log("CP044_SIGNED_AR_GL_EXPLICIT_OWNERSHIP_CANONICAL_LINEAGE_REVIEW_ONLY_PASS");
 }finally{if(db)await db.end();if(created)await admin.query("drop database cp044_fixture");await admin.end();}
});
