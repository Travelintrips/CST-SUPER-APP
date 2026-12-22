import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {dirname,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {mkdtemp,rm} from "node:fs/promises";
const require=createRequire(process.env.CP019B_PG_PACKAGE+"/package.json");
const deps=dirname(dirname(process.env.CP019B_PG_PACKAGE));
const {build}=require("esbuild");
const {JSDOM}=require("jsdom");
const React=require("react");
const rootDir=fileURLToPath(new URL("../../../",import.meta.url));
test("CP019D Finance Owner component: real render, explicit capability probe, fail-closed requests",async()=>{
  const tmp=await mkdtemp(resolve(deps,"cp019d-owner-ui-"));
  const dom=new JSDOM('<div id="root"></div>',{url:"https://fixture.invalid"});
  const restoreFetch=globalThis.fetch;
  const saved={window:globalThis.window,document:globalThis.document,IS_REACT_ACT_ENVIRONMENT:globalThis.IS_REACT_ACT_ENVIRONMENT};
  try{
    globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
    const {createRoot}=require("react-dom/client");
    const out=resolve(tmp,"ui.mjs");
    await build({entryPoints:[resolve(rootDir,"artifacts/bizportal/src/pages/accounting/customer-portal-finance-owner.tsx")],outfile:out,format:"esm",platform:"node",bundle:true,packages:"external"});
    const {default:Owner,ownerRequest,callOwner,validateLegacyReview,VerifiedCustomerPortalAging,validateCertifiedAging}=await import(pathToFileURL(out).href);
    const requests=[];
    globalThis.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,status:200,json:async()=>({eligible:true})}};
    const root=createRoot(dom.window.document.getElementById("root"));
    await React.act(async()=>root.render(React.createElement(Owner,{companyId:1})));
    assert.equal(requests.length,0);
    assert.equal(document.querySelector("fieldset").disabled,true);
    assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    await React.act(async()=>document.querySelector('button[type="button"]').click());
    assert.equal(requests.length,1);
    assert.equal(requests[0].url,"/api/accounting/governance/customer-portal/capability?company_id=1");
    assert.equal(document.querySelector("fieldset").disabled,false);
    assert.deepEqual(Array.from(document.querySelector("select").options).map(x=>x.value).slice(-3),["cancel-invoice","correct-fee","aging-gl"]);
    assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    assert.ok(Array.from(document.querySelector("select").options).some(x=>x.value==="recognize-invoice"));
    await React.act(async()=>{const select=document.querySelector("select");select.value="recognize-invoice";select.dispatchEvent(new dom.window.Event("change",{bubbles:true}));});
    assert.ok(document.querySelector("form").textContent.includes("ID invoice"));
    assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    const review={scope:"customer_portal_legacy_review",companyId:1,financialReconciliationProven:false,release:"HOLD",
      groups:[{key:"mutation:410",mutationId:410,duplicate:false,status:"HOLD_BANK_EVIDENCE",batches:[{batchId:"9001",hasItem:true,findings:["INDEPENDENT_BANK_IMPORT_UNVERIFIED","JOURNAL_PROVENANCE_UNVERIFIED"]}]},
        {key:"mutation:411",mutationId:411,duplicate:true,status:"QUARANTINED_NOT_RECONCILED",batches:[
          {batchId:"9002",hasItem:false,findings:["ORPHAN_BATCH","PAYMENT_MISSING","INDEPENDENT_BANK_IMPORT_UNVERIFIED"]},
          {batchId:"9003",hasItem:false,findings:["ORPHAN_BATCH","PAYMENT_MISSING","INDEPENDENT_BANK_IMPORT_UNVERIFIED"]}]}],
      summary:{totalBatches:3,totalGroups:2,duplicateGroups:1,orphanBatches:2,batchesWithItem:1,missingPayments:2,voidedJournals:0,unverifiedBankImport:3,reviewedQuarantines:1}};
    globalThis.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,status:200,json:async()=>review}};
    await React.act(async()=>{const select=document.querySelector("select");select.value="legacy-settlement-triage";select.dispatchEvent(new dom.window.Event("change",{bubbles:true}));});
    assert.equal(document.querySelector('input[type="checkbox"]'),null);
    assert.equal(document.querySelector('button[type="submit"]').disabled,false);
    await React.act(async()=>document.querySelector('button[type="submit"]').click());
    assert.equal(requests.at(-1).url,"/api/accounting/governance/customer-portal/legacy-settlement-triage?company_id=1");
    assert.equal(requests.at(-1).options.body,"{}");
    const legacy=document.querySelector('[aria-label="Audit anomali settlement"]');
    assert.ok(legacy.textContent.includes("HOLD — rekonsiliasi keuangan belum terbukti"));
    assert.ok(legacy.textContent.includes("Dikarantina — belum direkonsiliasi"));
    assert.ok(legacy.textContent.includes("Bukti impor bank independen belum terbukti"));
    assert.equal(legacy.querySelectorAll("tbody tr").length,2);
    assert.throws(()=>validateLegacyReview({...review,companyId:2}),/tidak terverifikasi/);
    assert.throws(()=>validateLegacyReview({...review,financialReconciliationProven:true}),/tidak terverifikasi/);
    assert.throws(()=>validateLegacyReview({...review,release:"PASS"}),/tidak terverifikasi/);
    assert.throws(()=>validateLegacyReview({...review,summary:{...review.summary,orphanBatches:0}}),/tidak terverifikasi/);
    assert.throws(()=>validateLegacyReview({...review,groups:[review.groups[0],review.groups[0]]}),/tidak terverifikasi/);
    globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({...review,release:"PASS"})});
    await React.act(async()=>document.querySelector('button[type="submit"]').click());
    assert.equal(document.querySelector('[aria-label="Audit anomali settlement"]'),null);
    assert.equal(document.querySelector("fieldset").disabled,true);
    assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    let blockedRequests=0;globalThis.fetch=async()=>{blockedRequests++;throw Error("must not call")};
    await React.act(async()=>document.querySelector('button[type="submit"]').click());assert.equal(blockedRequests,0);
    console.log("CP024_OWNER_UI_READ_ONLY_TRIAGE_HOLD_AND_TAMPERED_RESPONSE_FAIL_CLOSED_PASS");
    await React.act(async()=>root.render(React.createElement(Owner,{companyId:2})));
    assert.equal(document.querySelector("form"),null);
    await React.act(async()=>root.render(React.createElement(VerifiedCustomerPortalAging,{companyId:2})));
    assert.equal(document.querySelector("form"),null);
    await React.act(async()=>root.render(React.createElement(VerifiedCustomerPortalAging,{companyId:1})));
    assert.ok(document.querySelector('[aria-label="AR Aging Customer Portal terverifikasi"]'));
    assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    assert.equal(document.querySelector("table"),null);
    const certified={scope:"customer_portal",companyId:1,asOf:"2026-12-24",businessReportEligible:true,reconciled:true,balanced:true,issuanceEventSchemaInstalled:true,coverageGaps:0,
      unrecognizedInvoiceAmount:"0.00",settlementAnomalies:{duplicate_groups:0,orphan_batches:0},issues:[],totalOutstanding:"5.00",glAr:"5.00",totalDebit:"225.00",totalCredit:"225.00",
      buckets:{current:"5.00","1_30":"0.00","31_60":"0.00","61_90":"0.00",over_90:"0.00",unknown:"0.00"},
      rows:[{invoiceId:907,number:"CP021-UNPAID",dueDate:"2027-01-21",daysOverdue:-28,bucket:"current",outstanding:"5.00",glAr:"5.00",reconciled:true}]};
    assert.equal(validateCertifiedAging(certified,"2026-12-24"),certified);
    assert.equal((await callOwner("aging-gl",{asOf:"2026-12-24"},1,async()=>({ok:true,json:async()=>certified}))).glAr,"5.00");
    for(const tampered of [{...certified,coverageGaps:1},{...certified,glAr:"6.00"},{...certified,asOf:"2026-12-25"},{...certified,rows:[...certified.rows,...certified.rows]},{...certified,buckets:{...certified.buckets,current:"0.00"}},{...certified,issues:["UNMAPPED_GL"]}])
      await assert.rejects(callOwner("aging-gl",{asOf:"2026-12-24"},1,async()=>({ok:true,json:async()=>tampered})),/tidak terverifikasi/);
    console.log("CP042_READ_ONLY_AGING_VIEW_SCOPE_AND_EXACT_RESPONSE_CONTRACT_PASS");
    const wrongAge={...certified,rows:[{...certified.rows[0],dueDate:"2026-11-24",daysOverdue:30}]};
    assert.throws(()=>validateCertifiedAging(wrongAge,"2026-12-24"),/tidak terverifikasi/);
    assert.throws(()=>validateCertifiedAging({...certified,asOf:"2026-02-30"},"2026-02-30"),/tidak terverifikasi/);
    const setDate=async(value)=>React.act(async()=>{
      const input=document.querySelector('input[type="date"]');
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,"value").set.call(input,value);
      input.dispatchEvent(new dom.window.Event("input",{bubbles:true}));
      input.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
    });
    await setDate("2026-12-24");
    assert.equal(document.querySelector('button[type="submit"]').disabled,false);
    const reportRequests=[];let mode="pass";
    globalThis.fetch=async(url,options)=>{
      reportRequests.push({url,options});
      if(url.includes("/capability"))return {ok:mode!=="forbidden",status:mode==="forbidden"?403:200,json:async()=>({eligible:true})};
      return mode==="held"?{ok:false,status:409}: {ok:true,status:200,json:async()=>mode==="tampered"?wrongAge:certified};
    };
    await React.act(async()=>document.querySelector('button[type="submit"]').click());
    assert.equal(reportRequests.length,2);
    assert.equal(reportRequests[0].url,"/api/accounting/governance/customer-portal/capability?company_id=1");
    assert.equal(reportRequests[1].url,"/api/accounting/governance/customer-portal/aging-gl?company_id=1");
    assert.deepEqual(JSON.parse(reportRequests[1].options.body),{asOf:"2026-12-24"});
    assert.match(document.querySelector("table").textContent,/CP021-UNPAID/);
    assert.match(document.querySelector("table").textContent,/5\.00/);
    await setDate("2026-12-25");assert.equal(document.querySelector("table"),null);
    await setDate("2026-12-24");
    for(const m of ["held","tampered","forbidden"]){
      mode=m;const n=reportRequests.length;
      await React.act(async()=>document.querySelector('button[type="submit"]').click());
      assert.equal(reportRequests.length-n,m==="forbidden"?1:2);
      assert.equal(document.querySelector("table"),null);
      assert.match(document.querySelector('[role="status"]').textContent,/Laporan ditahan/);
    }
    mode="pass";await React.act(async()=>document.querySelector('button[type="submit"]').click());
    assert.ok(document.querySelector("table"));
    await React.act(async()=>root.render(React.createElement(VerifiedCustomerPortalAging,{companyId:2})));
    assert.equal(document.querySelector("table"),null);assert.equal(document.querySelector("form"),null);
    await React.act(async()=>root.render(React.createElement(VerifiedCustomerPortalAging,{companyId:1})));
    assert.equal(document.querySelector("table"),null);assert.equal(document.querySelector('button[type="submit"]').disabled,true);
    console.log("CP043_OWNER_AGING_DATE_SUBMIT_POSITIVE_HTTP409_403_WRONG_BUCKET_SCOPE_RESET_PASS");
    await React.act(async()=>root.unmount());
    const fields={paymentId:"405",mutationId:"207",invoiceId:"904",reference:"REFUND-405",amount:"15.00",creditDate:"2026-12-24",reason:"Fixture"};
    const body=ownerRequest("refund-reconcile",fields,1);
    assert.deepEqual(body,{paymentId:405,mutationId:207,refundReference:"REFUND-405",amount:"15.00"});
    assert.throws(()=>ownerRequest("refund-reconcile",{...fields,amount:"1.001"},1));
    assert.throws(()=>ownerRequest("credit-note",fields,2));
    await assert.rejects(callOwner("refund-reconcile",body,1,async()=>({ok:false,status:403})),/Akses Owner/);
    await assert.rejects(callOwner("refund-reconcile",body,1,async()=>({ok:false,status:409})),/tidak dapat direkonsiliasi/);
    await assert.rejects(callOwner("credit-note",body,1,async()=>({ok:true,json:async()=>({status:"credited",journalEntryId:0})})),/tidak terverifikasi/);
    const result=await callOwner("refund-reconcile",body,1,async()=>({ok:true,json:async()=>({status:"refunded",journalEntryId:71})}));
    assert.equal(result.journalEntryId,71);
    console.log("CP019D_OWNER_REACT_RENDER_CAPABILITY_AND_REQUEST_FAIL_CLOSED_PASS");
    assert.deepEqual(ownerRequest("cancel-invoice",fields,1),{invoiceId:904,reversalDate:"2026-12-24",reason:"Fixture"});
    assert.deepEqual(ownerRequest("correct-fee",{...fields,entryId:"71",targetAccountId:"17"},1),{entryId:71,targetAccountId:17,correctionDate:"2026-12-24",reason:"Fixture"});
    assert.deepEqual(ownerRequest("aging-gl",fields,1),{asOf:"2026-12-24"});
    assert.throws(()=>ownerRequest("correct-fee",{...fields,entryId:"0",targetAccountId:"17"},1));
    await assert.rejects(callOwner("aging-gl",{},1,async()=>({ok:true,json:async()=>({scope:"customer_portal",companyId:2,reconciled:true,rows:[],issues:[]})})),/tidak terverifikasi/);
    assert.equal((await callOwner("aging-gl",{asOf:"2026-12-24"},1,async()=>({ok:true,json:async()=>({scope:"customer_portal",companyId:1,reconciled:false,balanced:true,issuanceEventSchemaInstalled:true,unrecognizedInvoiceAmount:"0.00",settlementAnomalies:{duplicate_groups:0,orphan_batches:0},rows:[],issues:["UNSETTLED_PAYMENT:1"]})}))).reconciled,false);
    assert.equal((await callOwner("cancel-invoice",{},1,async()=>({ok:true,json:async()=>({status:"cancelled",journalEntryId:81})}))).journalEntryId,81);
    await assert.rejects(callOwner("correct-fee",{},1,async()=>({ok:false,status:409})),/tidak dapat direkonsiliasi/);
    console.log("CP020_OWNER_UI_CANCELLATION_CORRECTION_REPORT_CONTRACT_PASS");
    assert.deepEqual(ownerRequest("recognize-invoice",fields,1),{invoiceId:904});
    assert.throws(()=>ownerRequest("recognize-invoice",{...fields,invoiceId:"0"},1));
    assert.throws(()=>ownerRequest("recognize-invoice",fields,2));
    await assert.rejects(callOwner("recognize-invoice",{invoiceId:904},1,async()=>({ok:false,status:403})),/Akses Owner/);
    assert.equal((await callOwner("recognize-invoice",{invoiceId:904},1,async()=>({ok:true,json:async()=>({status:"posted",journalEntryId:91,replayed:false})}))).journalEntryId,91);
    await assert.rejects(callOwner("aging-gl",{},1,async()=>({ok:true,json:async()=>({scope:"customer_portal",companyId:1,reconciled:true,balanced:true,issuanceEventSchemaInstalled:false,unrecognizedInvoiceAmount:"0.00",settlementAnomalies:{duplicate_groups:0,orphan_batches:0},rows:[],issues:[]})})),/tidak terverifikasi/);
    console.log("CP021_OWNER_RECOGNITION_UI_RELEASE_REPORT_FAIL_CLOSED_PASS");
    const anomaly={scope:"customer_portal",companyId:1,reconciled:false,balanced:true,issuanceEventSchemaInstalled:true,unrecognizedInvoiceAmount:"0.00",settlementAnomalies:{duplicate_groups:1,orphan_batches:2},rows:[],issues:["ORPHAN_SETTLEMENT_BATCHES:2"]};
    assert.equal((await callOwner("aging-gl",{asOf:"2026-12-24"},1,async()=>({ok:true,json:async()=>anomaly}))).reconciled,false);
    await assert.rejects(callOwner("aging-gl",{},1,async()=>({ok:true,json:async()=>({...anomaly,reconciled:true})})),/tidak terverifikasi/);
    await assert.rejects(callOwner("capability",{},1,async()=>({ok:false,status:409})),/tidak dapat direkonsiliasi/);
    console.log("CP022_OWNER_UI_AMBIGUOUS_SETTLEMENT_AND_MISSING_SCHEMA_GATE_PASS");
  }finally{globalThis.fetch=restoreFetch;Object.assign(globalThis,saved);dom.window.close();await rm(tmp,{recursive:true,force:true});}
});
