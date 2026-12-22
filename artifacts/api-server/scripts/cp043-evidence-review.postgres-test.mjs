import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const {Client}=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json")("pg");
const opts={host:"127.0.0.1",port:55433,user:"cp019b_fixture",password:"cp019b-fixture-only",ssl:false};
const read=async name=>readFile(new URL(name,import.meta.url),"utf8");
const flatten=r=>(Array.isArray(r)?r:[r]).flatMap(x=>(x.rows??[]).map(y=>Object.values(y)[0]));
test("CP043 independent proof candidates: missing, stale, duplicate and company mismatch HOLD",async()=>{
 const admin=new Client({...opts,database:"cp019b_fixture"});await admin.connect();
 let db,created=false;
 try{
  assert.equal((await admin.query("select current_database() db")).rows[0].db,"cp019b_fixture");
  await admin.query("create database cp043_fixture");created=true;
  db=new Client({...opts,database:"cp043_fixture"});await db.connect();
  await db.query(await read("./cp035-evidence-fixture.sql"));await db.query(await read("./cp036-evidence-fixture.sql"));
  const audit=await read("./cp043-evidence-review.sql");
  await assert.rejects(db.query(audit),/CP043_INDEPENDENT_EVIDENCE_MISSING/);await db.query("rollback");
  await db.query(`CREATE TABLE cp043_invoice_proofs(document_id int,company_id int,issued_on date,gross numeric,currency text,source_kind text,sha256 text);
    CREATE TABLE cp043_payment_refs(payment_id int,company_id int,reference_sha256 text);
    CREATE TABLE cp043_bank_proofs(payment_id int,company_id int,mutation_id int,reference_sha256 text,statement_sha256 text,statement_row int,bank_date date,net_amount numeric,currency text,direction text,source_kind text)`);
  const check=async()=>flatten(await db.query(audit));
  const expect=async(...expected)=>{const result=await check();for(const v of expected)assert.ok(result.includes(v),v+" "+JSON.stringify(result));assert.ok(result.includes("CP043_AR_RECONSTRUCTION_AUTHORIZED|false"));};
  await expect("CP043_INVOICE_HOLD|3","CP043_BANK_HOLD|1");
  await db.query(`INSERT INTO cp043_invoice_proofs VALUES(101,1,'2026-12-21',100,'IDR','original_issued_invoice',repeat('a',64));
    INSERT INTO cp043_payment_refs VALUES(1,1,repeat('b',64));
    INSERT INTO cp043_bank_proofs VALUES(1,1,1,repeat('b',64),repeat('c',64),5,'2026-12-22',98,'IDR','IN','independent_bank_statement')`);
  await expect("CP043_ORIGINAL_INVOICE_REVIEW_CANDIDATE|1","CP043_INDEPENDENT_BANK_REVIEW_CANDIDATE|1");
  await db.query("update cp043_invoice_proofs set issued_on='2026-12-22'; update cp043_bank_proofs set reference_sha256=repeat('d',64)");
  await expect("CP043_ORIGINAL_INVOICE_REVIEW_CANDIDATE|0","CP043_INDEPENDENT_BANK_REVIEW_CANDIDATE|0");
  await db.query("update cp043_invoice_proofs set issued_on='2026-12-21'; update cp043_bank_proofs set reference_sha256=repeat('b',64); update cp036_bank_evidence set owner_company_id=null");
  await expect("CP043_ORIGINAL_INVOICE_REVIEW_CANDIDATE|1","CP043_INDEPENDENT_BANK_REVIEW_CANDIDATE|0");
  await db.query("update cp036_bank_evidence set owner_company_id=1; insert into cp043_bank_proofs select * from cp043_bank_proofs; insert into cp043_invoice_proofs select * from cp043_invoice_proofs");
  await expect("CP043_ORIGINAL_INVOICE_REVIEW_CANDIDATE|0","CP043_INDEPENDENT_BANK_REVIEW_CANDIDATE|0");
  assert.equal((await db.query("select count(*)::int n from ar_subledger")).rows[0].n,0);
  console.log("CP043_INDEPENDENT_EVIDENCE_MISSING_MISMATCH_DUPLICATE_REVIEW_ONLY_PASS");
 }finally{if(db)await db.end();if(created)await admin.query("drop database cp043_fixture");await admin.end();}
});
