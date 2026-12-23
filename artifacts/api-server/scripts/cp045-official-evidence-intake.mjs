import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat,open} from "node:fs/promises";
import {resolve,basename} from "node:path";
import {pathToFileURL} from "node:url";

const MAX_FILE=50*1024*1024, MAX_ENTRIES=500;
const sha=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const day=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const fail=code=>{throw Error(code)};
const safeFile=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v)&&basename(v)===v&&!v.includes("..");
const privateDir=s=>s.isDirectory()&&!s.isSymbolicLink()&&(s.mode&0o077)===0;

// Byte custody preflight, NOT authenticity verification. Owner manifests must
// be acquired independently of file transfers and never committed with data.
export async function verifyOfflineEvidence(root,manifest){
 if(!manifest||manifest.companyId!==1||!sha(manifest.ownerReviewReceiptSha256)||
   !Array.isArray(manifest.files)||manifest.files.length>MAX_ENTRIES)fail("CP045_MANIFEST_INVALID");
 const directory=resolve(root);
 const ds=await lstat(directory);
 if(!privateDir(ds))fail("CP045_PRIVATE_DIRECTORY_REQUIRED");
 if(manifest.files.length===0)return {status:"HOLD_EVIDENCE_ABSENT",filesVerified:0,invoiceFiles:0,bankFiles:0,releaseAllowed:false,arReconstructionAuthorized:false};
 const names=new Set(),digests=new Set(),invoiceIds=new Set(),statementKeys=new Set();
 let invoiceFiles=0,bankFiles=0;
 for(const item of manifest.files){
   if(!item||item.companyId!==manifest.companyId||!safeFile(item.file)||!sha(item.expectedSha256)||
      names.has(item.file)||digests.has(item.expectedSha256))fail("CP045_DUPLICATE_OR_INVALID_EVIDENCE");
   if(item.sourceKind==="original_issued_invoice"){
     if(!positive(item.documentId)||!day(item.issuedOn)||invoiceIds.has(item.documentId)||!item.file.toLowerCase().endsWith(".pdf"))fail("CP045_INVOICE_SCOPE_INVALID");
     invoiceIds.add(item.documentId);invoiceFiles++;
   }else if(item.sourceKind==="independent_bank_statement"){
     if(!sha(item.accountFingerprint)||!day(item.periodStart)||!day(item.periodEnd)||item.periodStart>item.periodEnd||
        !/\.(pdf|csv|xlsx)$/i.test(item.file))fail("CP045_BANK_SCOPE_INVALID");
     const k=[item.accountFingerprint,item.periodStart,item.periodEnd].join(":");
     if(statementKeys.has(k))fail("CP045_DUPLICATE_STATEMENT_SCOPE");
     statementKeys.add(k);bankFiles++;
   }else fail("CP045_UNKNOWN_SOURCE_KIND");
   names.add(item.file);digests.add(item.expectedSha256);
   const target=resolve(directory,item.file);
   const prior=await lstat(target,{bigint:true});
   if(!prior.isFile()||prior.isSymbolicLink()||(prior.mode&0o077n)!==0n||prior.size<1n||prior.size>BigInt(MAX_FILE))fail("CP045_FILE_CUSTODY_INVALID");
   const h=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{
     const before=await h.stat({bigint:true});
     if(!before.isFile()||before.size<1n||before.size>BigInt(MAX_FILE)||before.ino!==prior.ino||before.dev!==prior.dev||(before.mode&0o077n)!==0n)fail("CP045_FILE_CHANGED");
     const bytes=Buffer.alloc(Number(before.size));
     let offset=0;
     while(offset<bytes.length){const r=await h.read(bytes,offset,bytes.length-offset,offset);if(!r.bytesRead)fail("CP045_FILE_CHANGED");offset+=r.bytesRead;}
     if((await h.read(Buffer.alloc(1),0,1,bytes.length)).bytesRead!==0)fail("CP045_FILE_CHANGED");
     const after=await h.stat({bigint:true});
     if(after.size!==before.size||after.mtimeNs!==before.mtimeNs||after.ctimeNs!==before.ctimeNs||BigInt(bytes.length)!==before.size)fail("CP045_FILE_CHANGED");
     if(createHash("sha256").update(bytes).digest("hex")!==item.expectedSha256)fail("CP045_SHA256_MISMATCH");
     if(item.file.toLowerCase().endsWith(".pdf")&&bytes.subarray(0,5).toString("ascii")!=="%PDF-")fail("CP045_PDF_HEADER_INVALID");
     if(item.file.toLowerCase().endsWith(".xlsx")&&bytes.subarray(0,4).toString("hex")!=="504b0304")fail("CP045_XLSX_HEADER_INVALID");
     if(item.file.toLowerCase().endsWith(".csv")&&bytes.includes(0))fail("CP045_CSV_HEADER_INVALID");
   }finally{await h.close()}
 }
 return {status:"HOLD_BYTES_VERIFIED_REVIEW_ONLY",filesVerified:manifest.files.length,invoiceFiles,bankFiles,releaseAllowed:false,arReconstructionAuthorized:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
   if(process.argv.length!==4)fail("CP045_USAGE_PRIVATE_DIR_OWNER_MANIFEST");
   const manifestPath=resolve(process.argv[3]),m=await lstat(manifestPath);
   if(!m.isFile()||m.isSymbolicLink()||(m.mode&0o077)!==0||m.size>1024*1024)fail("CP045_PRIVATE_MANIFEST_REQUIRED");
   const handle=await open(manifestPath,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{console.log(JSON.stringify(await verifyOfflineEvidence(process.argv[2],JSON.parse(await handle.readFile("utf8")))))}finally{await handle.close()}
 }catch(e){const marker=typeof e?.message==="string"&&/^CP045_[A-Z0-9_]+$/.test(e.message)?e.message:"CP045_INTAKE_FAILED";console.error(marker);process.exitCode=1}
}
