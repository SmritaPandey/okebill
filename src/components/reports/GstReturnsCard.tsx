import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download, FileText, Loader2 } from "lucide-react";
import { gstApi } from "@/lib/api-client";
import { toast } from "sonner";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const inr = (n: number | undefined) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(n) || 0);

export function GstReturnsCard() {
  const now = new Date();
  // Returns are usually filed for the month that just ended.
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const [month, setMonth] = useState(String(last.getMonth() + 1));
  const [year, setYear] = useState(String(last.getFullYear()));
  const [loading, setLoading] = useState<"gstr1" | "gstr3b" | null>(null);
  const [summary, setSummary] = useState<any>(null);

  const years = [0, 1, 2].map((d) => String(now.getFullYear() - d));

  const downloadGstr1 = async () => {
    setLoading("gstr1");
    try {
      const res = await gstApi.exportGstr1(Number(month), Number(year));
      if (!res?.success) throw new Error(res?.error || "Could not prepare GSTR-1");
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `GSTR1_${String(month).padStart(2, "0")}${year}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("GSTR-1 file downloaded. Upload it in the GST portal's offline tool.");
    } catch (e: any) {
      toast.error(e?.message || "Could not prepare GSTR-1");
    } finally {
      setLoading(null);
    }
  };

  const loadGstr3b = async () => {
    setLoading("gstr3b");
    try {
      const res = await gstApi.exportGstr3b(Number(month), Number(year));
      if (!res?.success) throw new Error(res?.message || "Could not prepare GSTR-3B");
      setSummary(res.data);
    } catch (e: any) {
      toast.error(e?.message || "Could not prepare GSTR-3B");
    } finally {
      setLoading(null);
    }
  };

  const out = summary?.["3.1a_outward_taxable_supplies"];
  const itc = summary?.["4A_itc_available"];
  const rev = summary?.["4B_itc_reversed"];

  return (
    <Card className="rounded-2xl border-zinc-200" data-testid="gst-returns">
      <CardHeader>
        <CardTitle className="text-base">GST returns</CardTitle>
        <CardDescription>Prepare GSTR-1 and GSTR-3B from your invoices, purchases and credit notes.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Select value={month} onValueChange={(v) => { setMonth(v); setSummary(null); }}>
            <SelectTrigger className="w-40" aria-label="Month"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MONTHS.map((m, i) => <SelectItem key={m} value={String(i + 1)}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={year} onValueChange={(v) => { setYear(v); setSummary(null); }}>
            <SelectTrigger className="w-28" aria-label="Year"><SelectValue /></SelectTrigger>
            <SelectContent>
              {years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={downloadGstr1} disabled={loading !== null} className="gap-2 rounded-xl">
            {loading === "gstr1" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download GSTR-1
          </Button>
          <Button variant="outline" onClick={loadGstr3b} disabled={loading !== null} className="gap-2 rounded-xl">
            {loading === "gstr3b" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
            Show GSTR-3B summary
          </Button>
        </div>

        {summary && (
          <div className="rounded-xl border border-zinc-200 p-4 text-sm space-y-2" data-testid="gstr3b-summary">
            <div className="flex justify-between"><span className="text-zinc-500">GSTIN</span><span>{summary.gstin || "Add your GSTIN in Settings"}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">3.1(a) Taxable outward supplies ({out?.invoiceCount ?? 0} invoices)</span><span>{inr(out?.taxableValue)}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Output tax: IGST / CGST / SGST</span><span>{inr(out?.igst)} / {inr(out?.cgst)} / {inr(out?.sgst)}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Credit notes ({summary.creditNotes?.count ?? 0}) / debit notes ({summary.debitNotes?.count ?? 0})</span><span>-{inr(summary.creditNotes?.tax)} / +{inr(summary.debitNotes?.tax)}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">4(A) Input tax credit ({itc?.purchaseCount ?? 0} purchases)</span><span>{inr((itc?.igst || 0) + (itc?.cgst || 0) + (itc?.sgst || 0))}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">4(B) Credit reversed ({rev?.returnCount ?? 0} returns)</span><span>{inr((rev?.igst || 0) + (rev?.cgst || 0) + (rev?.sgst || 0))}</span></div>
            <div className="flex justify-between font-semibold border-t border-zinc-200 pt-2"><span>Net tax payable</span><span data-testid="net-tax">{inr(summary.netTaxPayable)}</span></div>
            <p className="text-xs text-zinc-500">{summary.note}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default GstReturnsCard;
