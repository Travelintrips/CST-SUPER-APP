import React, {useState,useRef} from "react";

type Action="recognize-invoice"|"reconcile"|"refund-reconcile"|"credit-note"|"cancel-invoice"|"correct-fee"|"aging-gl";
type Fields={paymentId:string;mutationId:string;invoiceId:string;reference:string;amount:string;creditDate:string;reason:string;entryId:string;targetAccountId:string};
const empty:Fields={paymentId:"",mutationId:"",invoiceId:"",reference:"",amount:"",creditDate:"",reason:"",entryId:"",targetAccountId:""};
const validId=(v:string)=>/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)>0;
const validAmount=(v:string)=>/^\d{1,12}(?:\.\d{1,2})?$/.test(v)&&Number(v)>0;
const validRef=(v:string)=>/^[A-Za-z0-9_-]{4,160}$/.test(v);
export function ownerRequest(action:Action,fields:Fields,companyId:number){
  if(companyId!==1)throw Error("Perusahaan tidak diizinkan");
  if(action==="recognize-invoice"){if(!validId(fields.invoiceId))throw Error("ID invoice wajib valid.");return {invoiceId:Number(fields.invoiceId)};}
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
export async function callOwner(action:Action|"capability",body:object,companyId:number,transport=fetch){
  if(companyId!==1)throw Error("Perusahaan tidak diizinkan");
  const response=await transport("/api/accounting/governance/customer-portal/"+action+"?company_id=1",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!response.ok)throw Error(response.status===403?"Akses Owner/OTP aktif diperlukan.":response.status===404?"Jalur Finance Owner belum diaktifkan.":"Data tidak dapat direkonsiliasi. Periksa bukti dan jurnal.");
  const data=await response.json();
  if(action==="capability"){if(data.eligible!==true)throw Error("Akses belum terverifikasi.");}
  else if(action==="aging-gl"){if(data.scope!=="customer_portal"||data.companyId!==1||typeof data.reconciled!=="boolean"||typeof data.balanced!=="boolean"||typeof data.issuanceEventSchemaInstalled!=="boolean"||typeof data.unrecognizedInvoiceAmount!=="string"||!Number.isSafeInteger(data.settlementAnomalies?.duplicate_groups)||data.settlementAnomalies.duplicate_groups<0||!Number.isSafeInteger(data.settlementAnomalies?.orphan_batches)||data.settlementAnomalies.orphan_batches<0||data.reconciled&&(data.balanced!==true||data.issuanceEventSchemaInstalled!==true||data.unrecognizedInvoiceAmount!=="0.00"||data.settlementAnomalies.duplicate_groups!==0||data.settlementAnomalies.orphan_batches!==0)||!Array.isArray(data.rows)||!Array.isArray(data.issues))throw Error("Respons laporan tidak terverifikasi.");}
  else if(!Number.isSafeInteger(data.journalEntryId)||data.journalEntryId<=0||data.status!==({"recognize-invoice":"posted",reconcile:"posted","refund-reconcile":"refunded","credit-note":"credited","cancel-invoice":"cancelled","correct-fee":"corrected"}[action]))throw Error("Respons jurnal tidak terverifikasi.");
  return data;
}
export default function CustomerPortalFinanceOwner({companyId}:{companyId:number}){
  const [eligible,setEligible]=useState(false),[action,setAction]=useState<Action>("reconcile"),[fields,setFields]=useState<Fields>(empty);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false);
  const guard=useRef(false);
  const [report,setReport]=useState<any>(null);
  const update=(name:keyof Fields,value:string)=>{setFields(s=>({...s,[name]:value}));setConfirmed(false);setMessage("");setReport(null);};
  async function probe(){if(guard.current)return;guard.current=true;setBusy(true);setEligible(false);setMessage("");try{await callOwner("capability",{},companyId);setEligible(true);}catch(e){setMessage(e instanceof Error?e.message:"Pemeriksaan gagal");}finally{guard.current=false;setBusy(false)}}
  async function submit(e:React.FormEvent){e.preventDefault();if(!eligible||(action!=="aging-gl"&&!confirmed)||guard.current)return;guard.current=true;setBusy(true);setMessage("");try{
    const data=await callOwner(action,ownerRequest(action,fields,companyId),companyId);
    if(action==="aging-gl")setReport(data);else setMessage("Jurnal #"+data.journalEntryId+(data.replayed?" (sudah tercatat)":" berhasil tercatat."));setConfirmed(false);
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
        <label className="grid gap-1 text-sm">Tindakan<select className="border rounded px-2 py-1 bg-background" value={action} onChange={e=>{setAction(e.target.value as Action);setFields(empty);setConfirmed(false);setMessage("");setReport(null)}}>
          <option value="recognize-invoice">Posting invoice terbit (AR/GL)</option><option value="reconcile">Rekonsiliasi pembayaran</option><option value="refund-reconcile">Rekonsiliasi refund parsial/penuh</option><option value="credit-note">Credit note</option><option value="cancel-invoice">Batalkan invoice belum dibayar</option><option value="correct-fee">Koreksi klasifikasi biaya provider</option><option value="aging-gl">AR Aging dan GL</option>
        </select></label>
        {action==="recognize-invoice"?field("invoiceId","ID invoice"):action==="aging-gl"?field("creditDate","Tanggal laporan","date"):action==="cancel-invoice"?<>{field("invoiceId","ID invoice")}{field("creditDate","Tanggal reversal","date")}{field("reason","Alasan")}</>:action==="correct-fee"?<>{field("entryId","ID jurnal settlement")}{field("targetAccountId","ID akun expense tujuan")}{field("creditDate","Tanggal koreksi","date")}{field("reason","Alasan")}</>:action==="credit-note"?<>{field("invoiceId","ID invoice")}{field("reference","Referensi credit note")}{field("amount","Nominal (IDR)")}{field("creditDate","Tanggal credit note","date")}{field("reason","Alasan")}</>:<>{field("paymentId","ID pembayaran")}{field("mutationId","ID mutasi bank")}{action==="refund-reconcile"&&<>{field("reference","Referensi refund")}{field("amount","Nominal refund (IDR)")}</>}</>}
        {action!=="aging-gl"&&<label className="text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Saya telah memeriksa bukti dan menyetujui pencatatan jurnal.</label>}
        <button className="bg-primary text-primary-foreground rounded px-3 py-2" type="submit" disabled={(action!=="aging-gl"&&!confirmed)||busy}>{action==="aging-gl"?"Tampilkan laporan":"Konfirmasi tindakan"}</button>
      </fieldset>
    </form>
    {report&&<div className="space-y-2 overflow-auto"><p role="status">{report.reconciled?"AR/GL sesuai":"Perlu rekonsiliasi — jangan gunakan sebagai laporan final"}</p><p>Piutang: IDR {report.totalOutstanding} · GL AR: IDR {report.glAr}</p><p>Invoice belum diposting: IDR {report.unrecognizedInvoiceAmount??"—"}</p><p>Settlement ambigu: {report.settlementAnomalies.duplicate_groups} kelompok · Batch tanpa item: {report.settlementAnomalies.orphan_batches}</p><p>Total debit: {report.totalDebit} · Total kredit: {report.totalCredit}</p><table className="text-sm w-full"><thead><tr><th>Invoice</th><th>Jatuh tempo</th><th>Bucket</th><th>Piutang (IDR)</th><th>GL AR</th></tr></thead><tbody>{report.rows.map((x:any)=><tr key={x.invoiceId}><td>{x.number}</td><td>{x.dueDate??"–"}</td><td>{x.bucket}</td><td>{x.outstanding}</td><td>{x.glAr}</td></tr>)}</tbody></table>{report.issues.map((issue:string,i:number)=><p key={i} className="text-red-700 text-sm">{issue}</p>)}</div>}
    {message&&<p role="status" className="text-sm">{message}</p>}
  </section>;
}
