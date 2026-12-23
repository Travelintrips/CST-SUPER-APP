import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { withCustomerPortalFinanceSavepoint } from "../src/lib/customerPortalFinanceSavepoint.ts";
import { reconcileCustomerPortalAr } from "../src/lib/customerPortalArContract.ts";

// Fixed CI service only: no DEV/PROD or inherited database URL.
const require = createRequire(process.env.CP019B_PG_PACKAGE + "/package.json");
const {Client}=require("pg");
const connectionString="postgresql://cp019b_fixture:cp019b-fixture-only@127.0.0.1:55433/cp019b_fixture";

test("CP-019B actual disposable PostgreSQL savepoint: ledger failure rollback, retry, and balanced fixture",async()=>{
  const client=new Client({connectionString,ssl:false});
  await client.connect();
  try {
    assert.deepEqual((await client.query("select current_database() as db,current_user as owner")).rows[0],{db:"cp019b_fixture",owner:"cp019b_fixture"});
    await client.query("BEGIN");
    await client.query(`
      CREATE TEMP TABLE cp_invoice(id int primary key, total numeric(14,2), amount_paid numeric(14,2), payment_status text);
      CREATE TEMP TABLE cp_payment(id int primary key,amount numeric(14,2),status text);
      CREATE TEMP TABLE cp_entry(id int generated always as identity primary key, source text, source_id int, unique(source,source_id));
      CREATE TEMP TABLE cp_line(entry_id int references cp_entry(id), debit numeric(14,2), credit numeric(14,2));
      INSERT INTO cp_invoice VALUES(1,100,100,'paid');
      INSERT INTO cp_payment VALUES(1,30,'paid'),(2,70,'paid');
    `);
    const inv=(await client.query("select total as grand_total,amount_paid,payment_status from cp_invoice")).rows[0];
    const totals=(await client.query("select sum(amount) filter(where status='paid') paid,coalesce(sum(amount) filter(where status='pending'),0) reserved,0 invalid_amounts from cp_payment")).rows[0];
    assert.deepEqual(reconcileCustomerPortalAr(inv,totals,"30.00",false),{amountPaid:"100.00",status:"paid"});
    async function insertEntry(source,id,value) {
      const result=await client.query("insert into cp_entry(source,source_id) values($1,$2) on conflict do nothing returning id",[source,id]);
      if(result.rows.length) {
        await client.query("insert into cp_line values($1,$2,0),($1,0,$2)",[result.rows[0].id,value]);
      }
    }
    await assert.rejects(withCustomerPortalFinanceSavepoint(client,async()=>{
      await insertEntry("sales_invoice",1,"100.00");
      await insertEntry("sales_payment",1,"30.00");
      // Inject an actual PostgreSQL constraint violation after journal insert.
      await client.query("insert into cp_line values(-999,1,1)");
    }),{code:"23503"});
    assert.equal((await client.query("select count(*)::int n from cp_entry")).rows[0].n,0);
    assert.equal((await client.query("select count(*)::int n from cp_line")).rows[0].n,0);
    for(const [id,value] of [[1,"30.00"],[2,"70.00"],[1,"30.00"]]) {
      await withCustomerPortalFinanceSavepoint(client,async()=>{
        await insertEntry("sales_invoice",1,"100.00");
        await insertEntry("sales_payment",id,value);
      });
    }
    const entries=(await client.query("select e.source,e.source_id,sum(l.debit)::text debit,sum(l.credit)::text credit from cp_entry e join cp_line l on l.entry_id=e.id group by e.id order by e.source,e.source_id")).rows;
    assert.deepEqual(entries,[
      {source:"sales_invoice",source_id:1,debit:"100.00",credit:"100.00"},
      {source:"sales_payment",source_id:1,debit:"30.00",credit:"30.00"},
      {source:"sales_payment",source_id:2,debit:"70.00",credit:"70.00"},
    ]);
    await client.query("ROLLBACK");
    console.log("CP-019B SAVEPOINT_ROLLBACK_RETRY_FIXTURE_PASS (not full canonical journal adapter)");
  } finally {
    await client.query("ROLLBACK").catch(()=>{});
    await client.end();
  }
});
