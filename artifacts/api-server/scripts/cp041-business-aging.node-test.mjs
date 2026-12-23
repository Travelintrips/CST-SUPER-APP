import test from "node:test";
import assert from "node:assert/strict";
import {businessArEvidenceEligible as gate} from "../src/lib/cp041BusinessAgingGate.ts";
import {readFile} from "node:fs/promises";
const read=p=>readFile(new URL(p,import.meta.url),"utf8");
test("CP041 exact issuance bidirectional gate rejects legacy, duplicates, imbalance and empty source",()=>{
 const a={invoiceId:1},b={invoiceId:2},x={sales_document_id:1,exact:true,posted:true},y={sales_document_id:2,exact:true,posted:true};
 assert.equal(gate([a,b],[x,y],true,true),true);
 for(const [rows,issued,rec,installed] of [
  [[],[],true,true],[[a,b],[x],true,true],[[a,b],[x,x],true,true],[[a,a],[x,x],true,true],
  [[a],[{...x,exact:false}],true,true],[[a],[{...x,posted:false}],true,true],[[a],[y],true,true],
  [[a],[x],false,true],[[a],[x],true,false]
 ])assert.equal(gate(rows,issued,rec,installed),false);
 console.log("CP041_BUSINESS_AGING_ISSUANCE_BIDIRECTIONAL_FAIL_CLOSED_PASS");
});
test("CP041 report paths never publish legacy order exposure or uncertified diagnostics",async()=>{
 const legacy=await read("../src/routes/reports.ts");
 const route=legacy.slice(legacy.indexOf('router.get("/ar-aging"'),legacy.indexOf('router.get("/ap-aging"'));
 assert.match(route,/requireAdmin/);assert.match(route,/status\(409\)/);assert.doesNotMatch(route,/db\.select|grandTotal|amountPaid|to_invoice"\)/);
 const ui=await read("../../bizportal/src/pages/reports/ar-aging.tsx");assert.match(ui,/ar-evidence-hold/);assert.doesNotMatch(ui,/useGetArAging|data\.total|Tidak ada piutang/);
 const owner=await read("../src/routes/financeGovernance.ts");assert.match(owner,/if\(!result\.businessReportEligible\)return res\.status\(409\)/);
 const ownerUi=await read("../../bizportal/src/pages/accounting/customer-portal-finance-owner.tsx");assert.match(ownerUi,/report\.businessReportEligible===true&&report\.reconciled===true/);
 console.log("CP041_LEGACY_AR_AND_OWNER_REPORT_HOLD_SOURCE_PASS");
});
