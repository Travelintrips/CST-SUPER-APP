// CP041: accounting balance alone is not proof of issuance.
type Row={invoiceId:unknown};
type Issuance={sales_document_id:unknown;exact:unknown;posted:unknown};
const identity=(v:unknown):string|null=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==="string"&&/^[1-9][0-9]*$/.test(v)?v:null;
export function businessArEvidenceEligible(rows:readonly Row[],issued:readonly Issuance[],reconciled:boolean,installed:boolean):boolean{
 if(!reconciled||!installed||rows.length===0||rows.length!==issued.length)return false;
 const seen=new Set<string>();
 for(const row of rows){const id=identity(row.invoiceId);if(id===null||seen.has(id))return false;seen.add(id);}
 for(const event of issued){const id=identity(event.sales_document_id);if(id===null||event.exact!==true||event.posted!==true||!seen.delete(id))return false;}
 return seen.size===0;
}
