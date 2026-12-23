import type pg from "pg";
import { businessArEvidenceEligible } from "./cp041BusinessAgingGate.js";

type Client=Pick<pg.PoolClient,"query">;
const validDay=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
const signed=(v:unknown)=>{const m=/^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(v));if(!m)throw Error("CP020_INVALID_GL_AMOUNT");return (m[1]?-1n:1n)*(BigInt(m[2])*100n+BigInt((m[3]??"").padEnd(2,"0")))};
const decimal=(n:bigint)=>(n<0n?"-":"")+((n<0n?-n:n)/100n).toString()+"."+((n<0n?-n:n)%100n).toString().padStart(2,"0");
export type AgingBucket="current"|"1_30"|"31_60"|"61_90"|"over_90"|"unknown";
function bucket(days:number|null):AgingBucket{return days===null?"unknown":days<=0?"current":days<=30?"1_30":days<=60?"31_60":days<=90?"61_90":"over_90"}

/** Historical report uses actual accounting dates, not today's amount_paid.
 * Only the CP canonical tagged ledger is in scope; transaction must be
 * REPEATABLE READ at the caller. Each source leg independently ties to GL. */
export async function customerPortalAgingAndGl(client:Client,companyId:number,asOf:unknown){
  if(companyId!==1||!validDay(asOf))throw Error("CP020_REPORT_SCOPE_OR_DATE");
  const config=(await client.query(`SELECT s.ar_account_id FROM accounting_settings s JOIN chart_of_accounts c ON c.id=s.ar_account_id
    AND c.company_id=s.company_id AND c.type='asset' WHERE s.company_id=$1`,[companyId])).rows;
  if(config.length!==1)throw Error("CP020_REPORT_AR_CONFIG");
  const ar=config[0].ar_account_id;
  // Explicit source identity; no parsing vague journal descriptions, no company fallback.
  const result=await client.query(`WITH invoices AS (
     SELECT d.id,d.doc_number,d.invoice_date,d.due_date,d.grand_total,d.amount_paid,d.status,
            e.id journal_id,e.date posted_date,e.source_event_id
     FROM sales_documents d JOIN accounting_entries e ON e.company_id=d.company_id
       AND e.source='sales_invoice' AND e.source_id=d.id AND e.source_module='customer_portal'
     WHERE d.company_id=$1 AND e.status='posted' AND e.date<=$2::date
   ), legs AS (
     SELECT i.id invoice_id,i.journal_id,i.posted_date event_date,i.grand_total delta,
       'customer_portal:invoice:'||i.id expected_event,'sales_invoice' expected_source FROM invoices i
     UNION ALL
     SELECT i.id,b.settlement_journal_id,b.settlement_date,-p.amount,
       'customer_portal:payment:'||p.id||':bank_mutation:'||b.canonical_bank_mutation_id,'sales_payment'
       FROM invoices i JOIN payments p ON p.ref_kind='sales' AND p.ref_id=i.id AND p.company_id=$1
       JOIN customer_portal_settlement_items si ON si.payment_id=p.id AND si.status='active'
       JOIN customer_portal_settlement_batches b ON b.id=si.settlement_id AND b.company_id=$1 AND b.status='reconciled'
       WHERE p.status='paid' AND p.amount=si.gross_amount AND p.amount=b.gross_amount AND b.settlement_date<=$2::date
     UNION ALL
     SELECT i.id,r.journal_entry_id,r.bank_date,r.amount,
       'customer_portal:refund:'||r.payment_id||':bank_mutation:'||r.bank_mutation_id,'bank_reconciliation'
       FROM invoices i JOIN customer_portal_payment_refunds r ON r.sales_document_id=i.id AND r.company_id=$1
       JOIN payments p ON p.id=r.payment_id AND p.company_id=$1 AND p.ref_kind='sales' AND p.ref_id=i.id AND p.status='paid'
       WHERE r.bank_date<=$2::date
     UNION ALL
     SELECT i.id,c.journal_entry_id,c.credit_date,-c.amount,
       'customer_portal:credit_note:'||i.id||':'||c.credit_reference,'sales_return'
       FROM invoices i JOIN customer_portal_credit_notes c ON c.sales_document_id=i.id AND c.company_id=$1
       WHERE c.credit_date<=$2::date
     UNION ALL
     SELECT i.id,e.id,e.date,-i.grand_total,
       'customer_portal:invoice:'||i.id||':reversal:'||i.journal_id,'reversal'
       FROM invoices i JOIN accounting_entries e ON e.company_id=$1 AND e.source='reversal'
         AND e.source_id=i.id AND e.source_module='customer_portal' AND e.status='posted'
       WHERE e.date<=$2::date
   ), checked AS (
     SELECT l.*,e.id actual_id,
       coalesce(sum(a.debit-a.credit) FILTER(WHERE a.account_id=$3),0) actual_ar,
       coalesce(sum(a.debit),0) debit,coalesce(sum(a.credit),0) credit,
       count(a.id) line_count,count(a.id) FILTER(WHERE a.company_id IS DISTINCT FROM $1 OR c.id IS NULL OR c.company_id IS DISTINCT FROM $1 OR a.debit<0 OR a.credit<0 OR (a.debit>0 AND a.credit>0)) invalid_lines,
       e.total_debit,e.total_credit,e.source_event_id,e.source::text actual_source,e.date actual_date,
       e.status::text actual_status,e.source_module,e.company_id
     FROM legs l LEFT JOIN accounting_entries e ON e.id=l.journal_id
     LEFT JOIN accounting_entry_lines a ON a.entry_id=e.id LEFT JOIN chart_of_accounts c ON c.id=a.account_id
     GROUP BY l.invoice_id,l.journal_id,l.event_date,l.delta,l.expected_event,l.expected_source,e.id
   )
   SELECT i.id,i.doc_number,i.due_date::text,i.status,i.grand_total::text,i.amount_paid::text,
     ($2::date-i.due_date)::int days_overdue,coalesce(sum(c.delta),0)::text expected,
     coalesce(sum(c.actual_ar),0)::text gl,
     count(c.journal_id)::int legs,
     count(*) FILTER(WHERE c.actual_id IS NULL OR c.company_id IS DISTINCT FROM $1 OR c.source_module IS DISTINCT FROM 'customer_portal'
       OR c.actual_status IS DISTINCT FROM 'posted' OR c.actual_source IS DISTINCT FROM c.expected_source
       OR c.source_event_id IS DISTINCT FROM c.expected_event OR c.actual_date IS DISTINCT FROM c.event_date
       OR c.actual_ar IS DISTINCT FROM c.delta OR c.debit IS DISTINCT FROM c.credit OR c.debit IS DISTINCT FROM c.total_debit
       OR c.credit IS DISTINCT FROM c.total_credit OR c.line_count<2 OR c.invalid_lines<>0)::int bad,
     array_agg(c.journal_id) journal_ids
   FROM invoices i JOIN checked c ON c.invoice_id=i.id
   GROUP BY i.id,i.doc_number,i.due_date,i.status,i.grand_total,i.amount_paid ORDER BY i.id`,[companyId,asOf,ar]);
  const rows=[];const issues:string[]=[];const mapped=new Set<number>();
  const buckets:Record<AgingBucket,bigint>={current:0n,"1_30":0n,"31_60":0n,"61_90":0n,over_90:0n,unknown:0n};
  let total=0n,arGl=0n;
  for(const r of result.rows){
    const expected=signed(r.expected),gl=signed(r.gl),group=bucket(r.days_overdue);
    for(const id of r.journal_ids){if(mapped.has(id))issues.push("DUPLICATE_JOURNAL:"+id);mapped.add(id);}
    if(expected<0n||gl!==expected||r.bad!==0)issues.push("INVOICE_GL_MISMATCH:"+r.id);
    // Positive outstanding only in aging; negative balances are flagged, not hidden in total.
    if(expected>0n)buckets[group]+=expected;
    total+=expected;arGl+=gl;
    rows.push({invoiceId:r.id,number:r.doc_number,dueDate:r.due_date,daysOverdue:r.days_overdue,bucket:group,outstanding:decimal(expected),glAr:decimal(gl),reconciled:r.bad===0&&expected>=0n&&gl===expected});
  }
  const gl=await client.query(`SELECT e.id,e.source::text,e.source_event_id,e.total_debit::text,e.total_credit::text,
    coalesce(sum(l.debit),0)::text debit,coalesce(sum(l.credit),0)::text credit,
    coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=$3),0)::text ar,
    count(l.id)::int lines,count(l.id) FILTER(WHERE c.type='expense')::int expense_lines,count(l.id) FILTER(WHERE l.company_id IS DISTINCT FROM $1 OR c.id IS NULL OR c.company_id IS DISTINCT FROM $1 OR l.debit<0 OR l.credit<0 OR (l.debit>0 AND l.credit>0))::int bad
    FROM accounting_entries e LEFT JOIN accounting_entry_lines l ON l.entry_id=e.id
    LEFT JOIN chart_of_accounts c ON c.id=l.account_id
    WHERE e.company_id=$1 AND e.source_module='customer_portal' AND e.status='posted' AND e.date<=$2::date GROUP BY e.id ORDER BY e.id`,[companyId,asOf,ar]);
  let debit=0n,credit=0n,ledgerAr=0n;
  for(const j of gl.rows){
    const d=signed(j.debit),c=signed(j.credit),a=signed(j.ar);
    if(d!==c||d!==signed(j.total_debit)||c!==signed(j.total_credit)||j.lines<2||j.bad!==0)issues.push("INVALID_GL:"+j.id);
    const correction=/^customer_portal:fee_correction:(\d+)$/.exec(j.source_event_id??"");
    const original=correction?gl.rows.find(x=>x.id===Number(correction[1])&&x.source==="sales_payment"&&mapped.has(x.id)):null;
    if(!mapped.has(j.id)&&!(j.source==="manual"&&original&&a===0n&&d>0n&&j.lines===2&&j.expense_lines===2))issues.push("UNMAPPED_GL:"+j.id);
    debit+=d;credit+=c;ledgerAr+=a;
  }
  const accounts=await client.query(`SELECT c.id account_id,c.type::text,coalesce(sum(l.debit),0)::text debit,
      coalesce(sum(l.credit),0)::text credit,coalesce(sum(l.debit-l.credit),0)::text balance
    FROM accounting_entries e JOIN accounting_entry_lines l ON l.entry_id=e.id JOIN chart_of_accounts c ON c.id=l.account_id AND c.company_id=$1
    WHERE e.company_id=$1 AND e.source_module='customer_portal' AND e.status='posted' AND e.date<=$2::date
    GROUP BY c.id,c.type ORDER BY c.id`,[companyId,asOf]);
  const pending=await client.query(`SELECT DISTINCT e.source_payment_id,e.sales_document_id FROM customer_payment_finance_events e
    LEFT JOIN customer_portal_settlement_items i ON i.payment_id=e.source_payment_id AND i.status='active'
    LEFT JOIN customer_portal_settlement_batches b ON b.id=i.settlement_id AND b.company_id=$1 AND b.status='reconciled' AND b.settlement_date<=$2::date
    WHERE e.company_id=$1 AND e.source_project='customer_portal' AND e.event_type='payment_confirmed' AND e.paid_at::date<=$2::date AND (b.id IS NULL OR NOT EXISTS(SELECT 1 FROM accounting_entries j WHERE j.id=b.settlement_journal_id AND j.company_id=$1 AND j.source='sales_payment' AND j.source_id=e.source_payment_id AND j.source_module='customer_portal' AND j.status='posted' AND j.date<=$2::date))`,[companyId,asOf]);
  for(const p of pending.rows)issues.push("UNSETTLED_PAYMENT:"+p.source_payment_id);
  const legacy=(await client.query(`WITH scoped AS (
    SELECT b.id,b.canonical_bank_mutation_id FROM customer_portal_settlement_batches b
      WHERE b.company_id=$1 AND b.canonical_bank_mutation_id IS NOT NULL AND b.settlement_date<=$2::date
  ) SELECT (SELECT count(*)::int FROM (SELECT canonical_bank_mutation_id FROM scoped GROUP BY canonical_bank_mutation_id HAVING count(*)>1) d) AS duplicate_groups,
    (SELECT count(*)::int FROM scoped b WHERE NOT EXISTS(SELECT 1 FROM customer_portal_settlement_items i WHERE i.settlement_id=b.id)) AS orphan_batches`,[companyId,asOf])).rows[0];
  if(legacy.duplicate_groups>0)issues.push("AMBIGUOUS_BANK_LINK_GROUPS:"+legacy.duplicate_groups);
  if(legacy.orphan_batches>0)issues.push("ORPHAN_SETTLEMENT_BATCHES:"+legacy.orphan_batches);
  const issuanceInstalled=(await client.query("SELECT to_regclass('customer_portal_invoice_finance_events') IS NOT NULL AS installed")).rows[0]?.installed===true;
  let unrecognized=0n;
  let issuanceEvidence:{sales_document_id:unknown;exact:unknown;posted:unknown}[]=[];
  if(!issuanceInstalled)issues.push("INVOICE_EVENT_SCHEMA_MISSING");
  else {
    const issued=await client.query(`SELECT x.sales_document_id,x.gross_amount::text,
      (d.id IS NOT NULL AND d.company_id=x.company_id AND d.customer_id=x.customer_id AND d.doc_number=x.doc_number
       AND d.invoice_number=x.invoice_number AND d.invoice_date=x.invoice_date AND d.due_date=x.due_date
       AND d.total_amount=x.net_amount AND d.tax_amount=x.tax_amount AND d.grand_total=x.gross_amount
       AND d.tax_rate_id=x.tax_rule_id AND d.tax_treatment::text=x.tax_treatment AND d.product_scope::text=x.product_scope) AS exact,
      EXISTS(SELECT 1 FROM accounting_entries j WHERE j.company_id=x.company_id AND j.source='sales_invoice' AND j.source_id=x.sales_document_id
       AND j.source_module='customer_portal' AND j.source_event_id='customer_portal:invoice:'||x.sales_document_id AND j.status='posted' AND j.date=x.invoice_date
       AND j.date<=$2::date) AS posted
      FROM customer_portal_invoice_finance_events x LEFT JOIN sales_documents d ON d.id=x.sales_document_id
      WHERE x.company_id=$1 AND x.invoice_date<=$2::date`,[companyId,asOf]);
    issuanceEvidence=issued.rows;
    for(const x of issued.rows){
      if(x.exact!==true)issues.push("INVOICE_EVENT_MISMATCH:"+x.sales_document_id);
      if(!x.posted){issues.push("UNPOSTED_INVOICE:"+x.sales_document_id);unrecognized+=signed(x.gross_amount);}
    }
  }
  // Unknown origin is deliberately held, not assumed to be non-Portal.
  // An invoiced document with no matching dated issuance evidence prevents
  // certification even if all already-posted journals reconcile.
  const coverageGaps=issuanceInstalled?(await client.query(`SELECT count(*)::int n FROM sales_documents d
    WHERE d.company_id=$1 AND d.invoice_status::text='invoiced'
      AND (d.invoice_date IS NULL OR d.invoice_date<=$2::date)
      AND NOT EXISTS(SELECT 1 FROM customer_portal_invoice_finance_events x
        WHERE x.company_id=d.company_id AND x.sales_document_id=d.id AND x.invoice_date<=$2::date)`,[companyId,asOf])).rows[0].n:null;
  if(total!==ledgerAr||ledgerAr!==arGl||debit!==credit)issues.push("AR_GL_TOTAL_MISMATCH");
  // Current snapshot comparison is separate from historical aging and never
  // rewrites AR from today's status into an older reporting date.
  const current=(await client.query("SELECT CURRENT_DATE::text=$1 AS current",[asOf])).rows[0]?.current===true;
  if(current){
    for(const r of result.rows){
      const note=(await client.query("SELECT coalesce(sum(amount),0)::text amount FROM customer_portal_credit_notes WHERE company_id=$1 AND sales_document_id=$2",[companyId,r.id])).rows[0];
      const documentOutstanding=r.status==="cancelled"?0n:signed(r.grand_total)-signed(r.amount_paid)-signed(note.amount);
      if(documentOutstanding!==signed(r.expected))issues.push("DOCUMENT_AR_MISMATCH:"+r.id);
    }
  }
  return {companyId,asOf,scope:"customer_portal",settlementAnomalies:legacy,rows,buckets:Object.fromEntries(Object.entries(buckets).map(([k,v])=>[k,decimal(v)])),accounts:accounts.rows,
    issuanceEventSchemaInstalled:issuanceInstalled,unrecognizedInvoiceAmount:decimal(unrecognized),totalOutstanding:decimal(total),glAr:decimal(ledgerAr),totalDebit:decimal(debit),totalCredit:decimal(credit),balanced:debit===credit,
    reconciled:issues.length===0,coverageGaps,businessReportEligible:coverageGaps===0&&businessArEvidenceEligible(rows,issuanceEvidence,issues.length===0,issuanceInstalled),issues};
}
