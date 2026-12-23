import React, {useState,useRef} from "react";

type Action="recognize-invoice"|"reconcile"|"refund-reconcile"|"credit-note"|"cancel-invoice"|"correct-fee"|"aging-gl"|"legacy-settlement-triage";
type Fields={paymentId:string;mutationId:string;invoiceId:string;reference:string;amount:string;creditDate:string;reason:string;entryId:string;targetAccountId:string};
const empty:Fields={paymentId:"",mutationId:"",invoiceId:"",reference:"",amount:"",creditDate:"",reason:"",entryId:"",targetAccountId:""};
const legacyFindings:Record<string,string>={
 MUTATION_LINK_MISSING:"Tautan mutasi hilang",CROSS_COMPANY_GROUP:"Kelompok lintas perusahaan",DUPLICATE_MUTATION:"Mutasi digunakan beberapa batch",
 ORPHAN_BATCH:"Batch tanpa item",ITEM_MISMATCH:"Item tidak cocok",PAYMENT_MISSING:"Pembayaran tidak ditemukan",PAYMENT_MISMATCH:"Pembayaran tidak cocok",
 INVOICE_MISSING:"Invoice tidak ditemukan",INVOICE_MISMATCH:"Invoice tidak cocok",FINANCE_EVENT_UNVERIFIED:"Finance event belum terbukti",
 PROCESSING_UNVERIFIED:"Processing belum terbukti",BANK_MUTATION_MISSING:"Mutasi bank tidak ditemukan",BANK_DIRECTION_MISMATCH:"Arah mutasi bukan penerimaan",
 BANK_AMOUNT_MISMATCH:"Nominal mutasi berbeda",BANK_ACCOUNT_MISMATCH:"Rekening bank berbeda",BANK_DATE_MISMATCH:"Tanggal mutasi berbeda",
 INDEPENDENT_BANK_IMPORT_UNVERIFIED:"Bukti impor bank independen belum terbukti",BANK_APPROVAL_UNVERIFIED:"Persetujuan mutasi belum terbukti",
 JOURNAL_MISSING:"Jurnal tidak ditemukan",JOURNAL_VOIDED:"Jurnal dibatalkan/voided",JOURNAL_NOT_POSTED:"Jurnal belum posted",
 JOURNAL_PROVENANCE_UNVERIFIED:"Asal jurnal Customer Portal belum terbukti",JOURNAL_LINES_MISMATCH:"Baris jurnal tidak cocok",
 RECONCILIATION_NOT_CERTIFIED:"Rekonsiliasi belum disahkan"
};
const legacyStatuses:Record<string,string>={
 QUARANTINE_CANDIDATE:"Kandidat karantina — review saja",QUARANTINED_NOT_RECONCILED:"Dikarantina — belum direkonsiliasi",
 HOLD_STALE_QUARANTINE:"HOLD — bukti karantina berubah",HOLD_AMBIGUOUS_GROUP:"HOLD — kelompok ambigu",
 HOLD_PAYMENT_EVIDENCE:"HOLD — bukti pembayaran",HOLD_JOURNAL_EVIDENCE:"HOLD — bukti jurnal",
 HOLD_BANK_EVIDENCE:"HOLD — bukti bank",HOLD_MANUAL_RECONCILIATION:"HOLD — rekonsiliasi manual"
};
const own=(o:Record<string,string>,key:unknown)=>typeof key==="string"&&Object.prototype.hasOwnProperty.call(o,key);
const readOnly=(a:Action)=>a==="aging-gl"||a==="legacy-settlement-triage";
export function validateLegacyReview(data:any){
 const fail=()=>{throw Error("Respons audit anomali tidak terverifikasi.")};
 if(!data||data.scope!=="customer_portal_legacy_review"||data.companyId!==1||data.financialReconciliationProven!==false||
 data.release!=="HOLD"||!Array.isArray(data.groups)||!data.summary)fail();
 const keys=new Set<string>(),ids=new Set<string>();
 let total=0,orphan=0,duplicate=0,missing=0,voided=0,importMissing=0,reviewed=0;
 for(const g of data.groups){
  if(!g||typeof g.key!=="string"||keys.has(g.key)||typeof g.duplicate!=="boolean"||
   !own(legacyStatuses,g.status)||!Array.isArray(g.batches)||g.batches.length===0)fail();
  if(g.mutationId===null){if(g.batches.length!==1||g.key!=="batch:"+g.batches[0]?.batchId||g.duplicate)fail()}
  else if(!Number.isSafeInteger(g.mutationId)||g.mutationId<=0||g.key!=="mutation:"+g.mutationId)fail();
  keys.add(g.key);if(g.duplicate)duplicate++;if(g.status==="QUARANTINED_NOT_RECONCILED")reviewed++;
  for(const b of g.batches){
   if(!b||typeof b.batchId!=="string"||!/^[1-9][0-9]*$/.test(b.batchId)||ids.has(b.batchId)||typeof b.hasItem!=="boolean"||
    !Array.isArray(b.findings)||b.findings.length===0||new Set(b.findings).size!==b.findings.length||
    !b.findings.every((x:unknown)=>own(legacyFindings,x))||b.hasItem===b.findings.includes("ORPHAN_BATCH"))fail();
   ids.add(b.batchId);total++;if(!b.hasItem)orphan++;if(b.findings.includes("PAYMENT_MISSING"))missing++;
   if(b.findings.includes("JOURNAL_VOIDED"))voided++;if(b.findings.includes("INDEPENDENT_BANK_IMPORT_UNVERIFIED"))importMissing++;
  }
  if((g.status==="QUARANTINED_NOT_RECONCILED"||g.status==="QUARANTINE_CANDIDATE")&&g.batches.some((b:any)=>b.hasItem))fail();
 }
 const computed={totalBatches:total,totalGroups:keys.size,duplicateGroups:duplicate,orphanBatches:orphan,
  batchesWithItem:total-orphan,missingPayments:missing,voidedJournals:voided,unverifiedBankImport:importMissing,reviewedQuarantines:reviewed};
 for(const [k,v] of Object.entries(computed))if(data.summary[k]!==v)fail();
 return data;
}
const validId=(v:string)=>/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)>0;
const validAmount=(v:string)=>/^\d{1,12}(?:\.\d{1,2})?$/.test(v)&&Number(v)>0;
const validRef=(v:string)=>/^[A-Za-z0-9_-]{4,160}$/.test(v);
export function ownerRequest(action:Action,fields:Fields,companyId:number){
  if(companyId!==1)throw Error("Perusahaan tidak diizinkan");
  if(action==="recognize-invoice"){if(!validId(fields.invoiceId))throw Error("ID invoice wajib valid.");return {invoiceId:Number(fields.invoiceId)};}
  if(action==="legacy-settlement-triage")return {};
  if(action==="aging-gl"){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.creditDate))throw Error("Tanggal laporan wajib valid.");
    return {asOf:fields.creditDate};
  }
  if(action==="cancel-invoice"||action==="correct-fee"){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.creditDate)||!fields.reason.trim()||fields.reason.length>300)throw Error("Tanggal dan alasan wajib valid.");
    if(action==="cancel-invoice"){
      if(!validId(fields.invoiceId))throw Error("ID invoice wajib valid.");
      return {invoiceId:Number(fields.invoiceId),reversalDate:fields.creditDate,reason:fields.reason.trim()};
    }
    if(!validId(fields.entryId)||!validId(fields.targetAccountId))throw Error("ID jurnal dan akun tujuan wajib valid.");
    return {entryId:Number(fields.entryId),targetAccountId:Number(fields.targetAccountId),correctionDate:fields.creditDate,reason:fields.reason.trim()};
  }
  if(action==="credit-note"){
    if(!validId(fields.invoiceId)||!validRef(fields.reference)||!validAmount(fields.amount)||!/^\d{4}-\d{2}-\d{2}$/.test(fields.creditDate)||!fields.reason.trim()||fields.reason.length>300)throw Error("Lengkapi data credit note yang valid.");
    return {invoiceId:Number(fields.invoiceId),reference:fields.reference,amount:fields.amount,creditDate:fields.creditDate,reason:fields.reason.trim()};
  }
  if(!validId(fields.paymentId)||!validId(fields.mutationId))throw Error("ID pembayaran dan mutasi wajib valid.");
  if(action==="refund-reconcile"&&(!validRef(fields.reference)||!validAmount(fields.amount)))throw Error("Referensi dan nominal refund wajib valid.");
  return {paymentId:Number(fields.paymentId),mutationId:Number(fields.mutationId),...(action==="refund-reconcile"?{refundReference:fields.reference,amount:fields.amount}:{})};
}
const calendarDay=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
export function validateCertifiedAging(data:any,asOf:unknown){
  const fail=()=>{throw Error("Respons laporan tidak terverifikasi.")};
  const cents=(v:unknown)=>{if(typeof v!=="string"||!/^\d+\.\d{2}$/.test(v))return fail();return BigInt(v.replace(".",""));};
  if(!calendarDay(asOf)||!data||data.scope!=="customer_portal"||data.companyId!==1||data.asOf!==asOf||data.businessReportEligible!==true||
    data.reconciled!==true||data.balanced!==true||data.issuanceEventSchemaInstalled!==true||data.coverageGaps!==0||
    data.unrecognizedInvoiceAmount!=="0.00"||data.settlementAnomalies?.duplicate_groups!==0||data.settlementAnomalies?.orphan_batches!==0||
    !Array.isArray(data.rows)||data.rows.length===0||!Array.isArray(data.issues)||data.issues.length!==0)fail();
  const sums:Record<string,bigint>={current:0n,"1_30":0n,"31_60":0n,"61_90":0n,over_90:0n,unknown:0n};
  const ids=new Set<number>();let total=0n;
  for(const row of data.rows){
    if(!row||!Number.isSafeInteger(row.invoiceId)||row.invoiceId<=0||ids.has(row.invoiceId)||typeof row.number!=="string"||!row.number||
      row.reconciled!==true||!Object.prototype.hasOwnProperty.call(sums,row.bucket)||cents(row.outstanding)!==cents(row.glAr))fail();
    if(row.dueDate!==null&&!calendarDay(row.dueDate))fail();
    const days=row.dueDate===null?null:(Date.parse(String(asOf)+"T00:00:00Z")-Date.parse(row.dueDate+"T00:00:00Z"))/86400000;
    const expectedBucket=days===null?"unknown":days<=0?"current":days<=30?"1_30":days<=60?"31_60":days<=90?"61_90":"over_90";
    if(row.daysOverdue!==days||row.bucket!==expectedBucket)fail();
    ids.add(row.invoiceId);const amount=cents(row.outstanding);sums[row.bucket]+=amount;total+=amount;
  }
  for(const k of Object.keys(sums))if(cents(data.buckets?.[k])!==sums[k])fail();
  if(total!==cents(data.totalOutstanding)||total!==cents(data.glAr)||cents(data.totalDebit)!==cents(data.totalCredit))fail();
  return data;
}
export async function callOwner(action:Action|"capability",body:object,companyId:number,transport=fetch){
  if(companyId!==1)throw Error("Perusahaan tidak diizinkan");
  const response=await transport("/api/accounting/governance/customer-portal/"+action+"?company_id=1",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!response.ok)throw Error(response.status===403?"Akses Owner/OTP aktif diperlukan.":response.status===404?"Jalur Finance Owner belum diaktifkan.":"Data tidak dapat direkonsiliasi. Periksa bukti dan jurnal.");
  const data=await response.json();
  if(action==="capability"){if(data.eligible!==true)throw Error("Akses belum terverifikasi.");}
  else if(action==="legacy-settlement-triage")validateLegacyReview(data);
  else if(action==="aging-gl"){if(data.scope!=="customer_portal"||data.companyId!==1||typeof data.reconciled!=="boolean"||typeof data.balanced!=="boolean"||typeof data.issuanceEventSchemaInstalled!=="boolean"||typeof data.unrecognizedInvoiceAmount!=="string"||!Number.isSafeInteger(data.settlementAnomalies?.duplicate_groups)||data.settlementAnomalies.duplicate_groups<0||!Number.isSafeInteger(data.settlementAnomalies?.orphan_batches)||data.settlementAnomalies.orphan_batches<0||data.reconciled&&(data.businessReportEligible!==true||data.balanced!==true||data.issuanceEventSchemaInstalled!==true||data.unrecognizedInvoiceAmount!=="0.00"||data.settlementAnomalies.duplicate_groups!==0||data.settlementAnomalies.orphan_batches!==0)||!Array.isArray(data.rows)||!Array.isArray(data.issues))throw Error("Respons laporan tidak terverifikasi.");}
  else if(!Number.isSafeInteger(data.journalEntryId)||data.journalEntryId<=0||data.status!==({"recognize-invoice":"posted",reconcile:"posted","refund-reconcile":"refunded","credit-note":"credited","cancel-invoice":"cancelled","correct-fee":"corrected"}[action]))throw Error("Respons jurnal tidak terverifikasi.");
  if(action==="aging-gl"&&data.businessReportEligible===true)validateCertifiedAging(data,(body as {asOf?:unknown}).asOf);
  return data;
}
export default function CustomerPortalFinanceOwner({companyId}:{companyId:number}){
  const [eligible,setEligible]=useState(false),[action,setAction]=useState<Action>("reconcile"),[fields,setFields]=useState<Fields>(empty);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const guard=useRef(false);
  const [report,setReport]=useState<any>(null),[legacyReport,setLegacyReport]=useState<any>(null);
  const update=(name:keyof Fields,value:string)=>{setFields(s=>({...s,[name]:value}));setConfirmed(false);setMessage("");setReport(null);};
  async function probe(){if(guard.current)return;guard.current=true;setBusy(true);setEligible(false);setMessage("");setReport(null);setLegacyReport(null);setConfirmed(false);try{await callOwner("capability",{},companyId);setEligible(true);}catch(e){setMessage(e instanceof Error?e.message:"Pemeriksaan gagal");}finally{guard.current=false;setBusy(false)}}
  async function submit(e:React.FormEvent){e.preventDefault();if(!eligible||(!readOnly(action)&&!confirmed)||guard.current)return;guard.current=true;setBusy(true);setMessage("");setReport(null);setLegacyReport(null);try{
    const data=await callOwner(action,ownerRequest(action,fields,companyId),companyId);
    if(action==="aging-gl")setReport(data);else if(action==="legacy-settlement-triage")setLegacyReport(data);else setMessage("Jurnal #"+data.journalEntryId+(data.replayed?" (sudah tercatat)":" berhasil tercatat."));setConfirmed(false);
  }catch(e){setMessage(e instanceof Error?e.message:"Permintaan gagal");setEligible(false);setConfirmed(false)}finally{guard.current=false;setBusy(false)}}
  if(companyId!==1)return null;
  const field=(name:keyof Fields,label:string,type="text")=><label className="grid gap-1 text-sm">{label}<input className="border rounded px-2 py-1 bg-background" type={type} value={fields[name]} onChange={e=>update(name,e.target.value)} required/></label>;
  return <section className="border rounded-lg p-4 space-y-3" aria-label="Finance Owner Customer Portal">
    <h2 className="font-semibold">Finance Owner — Customer Portal</h2>
    <p className="text-sm text-muted-foreground">Rekonsiliasi dengan mutasi bank independen atau credit note AR. Tidak mengirim pembayaran/refund ke bank.</p>
    <button className="border rounded px-3 py-2" type="button" disabled={busy} onClick={probe}>Periksa akses Owner</button>
    <p role="status" className="text-sm">{eligible?"Akses terverifikasi; server memeriksa kembali setiap tindakan.": "Tindakan terkunci sampai akses terverifikasi."}</p>
    <form onSubmit={submit} className="space-y-3">
      <fieldset disabled={!eligible||busy} className="grid gap-3">
        <label className="grid gap-1 text-sm">Tindakan<select className="border rounded px-2 py-1 bg-background" value={action} onChange={e=>{setAction(e.target.value as Action);setFields(empty);setConfirmed(false);setMessage("");setReport(null);setLegacyReport(null)}}>
          <option value="recognize-invoice">Posting invoice terbit (AR/GL)</option><option value="reconcile">Rekonsiliasi pembayaran</option><option value="refund-reconcile">Rekonsiliasi refund parsial/penuh</option><option value="credit-note">Credit note</option><option value="legacy-settlement-triage">Audit anomali settlement (baca saja)</option><option value="cancel-invoice">Batalkan invoice belum dibayar</option><option value="correct-fee">Koreksi klasifikasi biaya provider</option><option value="aging-gl">AR Aging dan GL</option>
        </select></label>
        {action==="legacy-settlement-triage"?<p className="text-sm">Audit sumber bank, pembayaran dan jurnal tanpa mengubah transaksi. Karantina tidak membuktikan rekonsiliasi.</p>:action==="recognize-invoice"?field("invoiceId","ID invoice"):action==="aging-gl"?field("creditDate","Tanggal laporan","date"):action==="cancel-invoice"?<>{field("invoiceId","ID invoice")}{field("creditDate","Tanggal reversal","date")}{field("reason","Alasan")}</>:action==="correct-fee"?<>{field("entryId","ID jurnal settlement")}{field("targetAccountId","ID akun expense tujuan")}{field("creditDate","Tanggal koreksi","date")}{field("reason","Alasan")}</>:action==="credit-note"?<>{field("invoiceId","ID invoice")}{field("reference","Referensi credit note")}{field("amount","Nominal (IDR)")}{field("creditDate","Tanggal credit note","date")}{field("reason","Alasan")}</>:<>{field("paymentId","ID pembayaran")}{field("mutationId","ID mutasi bank")}{action==="refund-reconcile"&&<>{field("reference","Referensi refund")}{field("amount","Nominal refund (IDR)")}</>}</>}
        {!readOnly(action)&&<label className="text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Saya telah memeriksa bukti dan menyetujui pencatatan jurnal.</label>}
        <button className="bg-primary text-primary-foreground rounded px-3 py-2" type="submit" disabled={!eligible||(!readOnly(action)&&!confirmed)||busy}>{action==="legacy-settlement-triage"?"Tampilkan audit anomali":action==="aging-gl"?"Tampilkan laporan":"Konfirmasi tindakan"}</button>
      </fieldset>
    </form>
    {report&&report.businessReportEligible!==true&&<p role="status">Laporan ditahan — bukti penerbitan dan rekonsiliasi belum lengkap.</p>}
    {report&&report.businessReportEligible===true&&report.reconciled===true&&<div className="space-y-2 overflow-auto"><p role="status">{report.reconciled?"AR/GL sesuai":"Perlu rekonsiliasi — jangan gunakan sebagai laporan final"}</p><p>Piutang: IDR {report.totalOutstanding} · GL AR: IDR {report.glAr}</p><p>Invoice belum diposting: IDR {report.unrecognizedInvoiceAmount??"—"}</p><p>Settlement ambigu: {report.settlementAnomalies.duplicate_groups} kelompok · Batch tanpa item: {report.settlementAnomalies.orphan_batches}</p><p>Total debit: {report.totalDebit} · Total kredit: {report.totalCredit}</p><table className="text-sm w-full"><thead><tr><th>Invoice</th><th>Jatuh tempo</th><th>Bucket</th><th>Piutang (IDR)</th><th>GL AR</th></tr></thead><tbody>{report.rows.map((x:any)=><tr key={x.invoiceId}><td>{x.number}</td><td>{x.dueDate??"–"}</td><td>{x.bucket}</td><td>{x.outstanding}</td><td>{x.glAr}</td></tr>)}</tbody></table>{report.issues.map((issue:string,i:number)=><p key={i} className="text-red-700 text-sm">{issue}</p>)}</div>}
    {legacyReport&&<div className="space-y-3 overflow-auto" aria-label="Audit anomali settlement">
      <p role="status" className="font-semibold text-amber-700">HOLD — rekonsiliasi keuangan belum terbukti</p>
      <p>{legacyReport.summary.totalBatches} batch · {legacyReport.summary.totalGroups} kelompok · {legacyReport.summary.duplicateGroups} duplikasi · {legacyReport.summary.orphanBatches} tanpa item · {legacyReport.summary.batchesWithItem} beritem</p>
      <p>{legacyReport.summary.missingPayments} pembayaran hilang · {legacyReport.summary.voidedJournals} jurnal voided · {legacyReport.summary.unverifiedBankImport} bukti impor bank belum terbukti · {legacyReport.summary.reviewedQuarantines} kelompok dikarantina</p>
      <table className="text-sm w-full"><thead><tr><th scope="col">Mutasi bank</th><th scope="col">Keputusan review</th><th scope="col">Batch dan bukti yang belum terpenuhi</th></tr></thead><tbody>
      {legacyReport.groups.map((g:any)=><tr key={g.key}><td>{g.mutationId??"Tidak ditemukan"}</td><td>{legacyStatuses[g.status]}</td><td>
        <ul>{g.batches.map((b:any)=><li key={b.batchId}>Batch {b.batchId}: {b.findings.map((code:string)=>legacyFindings[code]).join("; ")}</li>)}</ul>
      </td></tr>)}
      </tbody></table>
      <p className="text-sm">Tidak membuat item pengganti, jurnal reversal atau tautan bank. Perlu bukti independen dan persetujuan maintenance terpisah.</p>
    </div>}
    {message&&<p role="status" className="text-sm">{message}</p>}
  </section>;
}

/** Separate read-only view; existing capability and report checks remain server enforced. */
export function VerifiedCustomerPortalAging({companyId}:{companyId:number}){
  return <ScopedCustomerPortalAging key={companyId} companyId={companyId}/>;
}
function ScopedCustomerPortalAging({companyId}:{companyId:number}){
  const [date,setDate]=useState(""),[busy,setBusy]=useState(false),[report,setReport]=useState<any>(null),[message,setMessage]=useState("");
  const guard=useRef(false);
  async function submit(e:React.FormEvent){
    e.preventDefault();if(companyId!==1||guard.current||!calendarDay(date))return;
    guard.current=true;setBusy(true);setReport(null);setMessage("");
    try{
      await callOwner("capability",{},companyId);
      const data=await callOwner("aging-gl",{asOf:date},companyId);
      setReport(validateCertifiedAging(data,date));
    }catch{setMessage("Laporan ditahan — akses atau bukti penerbitan dan rekonsiliasi belum terverifikasi.");}
    finally{guard.current=false;setBusy(false);}
  }
  if(companyId!==1)return <p role="status">Pilih perusahaan CST untuk laporan Customer Portal. Tidak ada saldo yang ditampilkan.</p>;
  return <section aria-label="AR Aging Customer Portal terverifikasi" className="space-y-4">
    <h2 className="font-semibold">AR Aging Customer Portal — invoice dan GL</h2>
    <p className="text-sm">Khusus transaksi Customer Portal CST, bukan seluruh piutang perusahaan. Akses Finance Owner diperiksa untuk setiap permintaan.</p>
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm">Tanggal laporan<input type="date" required disabled={busy} value={date} onChange={e=>{setDate(e.target.value);setReport(null);setMessage("");}} className="border rounded px-2 py-1 bg-background"/></label>
      <button type="submit" disabled={busy||!calendarDay(date)} className="bg-primary text-primary-foreground rounded px-3 py-2">{busy?"Memeriksa…":"Tampilkan laporan terverifikasi"}</button>
    </form>
    {message&&<p role="status">{message}</p>}
    {report&&<div className="space-y-3 overflow-auto"><p role="status">AR/GL sesuai — {report.asOf}</p>
      <p>Piutang: IDR {report.totalOutstanding} · GL AR: IDR {report.glAr}</p>
      <table className="w-full text-sm"><thead><tr><th>Invoice</th><th>Jatuh tempo</th><th>Umur piutang</th><th>Piutang (IDR)</th><th>GL AR (IDR)</th></tr></thead>
      <tbody>{report.rows.map((r:any)=><tr key={r.invoiceId}><td>{r.number}</td><td>{r.dueDate??"—"}</td><td>{({current:"Belum jatuh tempo","1_30":"1–30 hari","31_60":"31–60 hari","61_90":"61–90 hari",over_90:">90 hari",unknown:"Tidak diketahui"} as Record<string,string>)[r.bucket]}</td><td>{r.outstanding}</td><td>{r.glAr}</td></tr>)}</tbody></table>
    </div>}
  </section>;
}
