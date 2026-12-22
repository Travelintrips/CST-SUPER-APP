import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { useCompany } from "@/contexts/CompanyContext";
import { VerifiedCustomerPortalAging } from "../accounting/customer-portal-finance-owner";
import { Link } from "wouter";
import { ArrowLeft, Receipt } from "lucide-react";

export default function ArAgingPage() {
  const {activeCompanyId}=useCompany();
  return (
    <AppShell>
      <div className="space-y-6 p-6">
        <Link href="/reports"><Button variant="ghost" size="icon" aria-label="Kembali"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <h1 className="text-2xl font-bold flex items-center gap-2"><Receipt className="h-6 w-6" /> Piutang (Accounts Receivable)</h1>
        <div role="status" data-testid="ar-evidence-hold" className="rounded-md border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-4 text-sm">
          <p className="font-semibold">Laporan piutang umum ditahan</p>
          <p>Dokumen yang belum diterbitkan sebagai invoice dan data pengujian tidak boleh dihitung sebagai piutang bisnis. Verifikasi bukti penerbitan serta rekonsiliasi AR/GL melalui Finance Owner diperlukan. Saldo belum disertifikasi.</p>
        </div>
        <VerifiedCustomerPortalAging key={String(activeCompanyId)} companyId={typeof activeCompanyId==="number"?activeCompanyId:0}/>
      </div>
    </AppShell>
  );
}
