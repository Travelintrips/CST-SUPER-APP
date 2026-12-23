import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,writeFile,symlink,chmod,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {verifyOfflineEvidence} from "./cp045-official-evidence-intake.mjs";
const digest=b=>createHash("sha256").update(b).digest("hex");
const pdf=Buffer.from("%PDF-1.7 synthetic byte fixture only");
const csv=Buffer.from("date,amount\n2026-09-05,100\n");
const invoice={companyId:1,file:"invoice.pdf",sourceKind:"original_issued_invoice",expectedSha256:digest(pdf),documentId:1,issuedOn:"2026-09-05"};
const bank={companyId:1,file:"bank.csv",sourceKind:"independent_bank_statement",expectedSha256:digest(csv),accountFingerprint:digest("synthetic account"),periodStart:"2026-08-21",periodEnd:"2026-09-05"};
const manifest=files=>({companyId:1,ownerReviewReceiptSha256:digest("synthetic receipt, not approval"),files});
test("CP045 private offline byte custody and source scope fail closed; never releases AR",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"cp045-evidence-fixture-"));
 try{
  const empty=await verifyOfflineEvidence(dir,manifest([]));assert.equal(empty.status,"HOLD_EVIDENCE_ABSENT");assert.equal(empty.releaseAllowed,false);
  await writeFile(join(dir,invoice.file),pdf,{mode:0o600});await writeFile(join(dir,bank.file),csv,{mode:0o600});
  const r=await verifyOfflineEvidence(dir,manifest([invoice,bank]));
  assert.deepEqual(r,{status:"HOLD_BYTES_VERIFIED_REVIEW_ONLY",filesVerified:2,invoiceFiles:1,bankFiles:1,releaseAllowed:false,arReconstructionAuthorized:false});
  await assert.rejects(verifyOfflineEvidence(dir,manifest([{...bank,companyId:2}])),/CP045_DUPLICATE_OR_INVALID_EVIDENCE/);
  await assert.rejects(verifyOfflineEvidence(dir,manifest([{...invoice,file:"../invoice.pdf"}])),/CP045_DUPLICATE_OR_INVALID_EVIDENCE/);
  await assert.rejects(verifyOfflineEvidence(dir,manifest([invoice,invoice])),/CP045_DUPLICATE_OR_INVALID_EVIDENCE/);
  await assert.rejects(verifyOfflineEvidence(dir,manifest([{...bank,periodEnd:"2026-02-30"}])),/CP045_BANK_SCOPE_INVALID/);
  await symlink(join(dir,invoice.file),join(dir,"alias.pdf"));
  await assert.rejects(verifyOfflineEvidence(dir,manifest([{...invoice,file:"alias.pdf"}])),/CP045_FILE_CUSTODY_INVALID/);
  await chmod(join(dir,invoice.file),0o644);
  await assert.rejects(verifyOfflineEvidence(dir,manifest([invoice])),/CP045_FILE_CUSTODY_INVALID/);
  await chmod(join(dir,invoice.file),0o600);
  await writeFile(join(dir,invoice.file),Buffer.from("%PDF-1.7 replaced"),{mode:0o600});
  await assert.rejects(verifyOfflineEvidence(dir,manifest([invoice])),/CP045_SHA256_MISMATCH/);
  console.log("CP045_OFFICIAL_EVIDENCE_BYTE_CUSTODY_SCOPE_DUPLICATE_STALE_FAIL_CLOSED_PASS");
 }finally{await rm(dir,{recursive:true,force:true})}
});
