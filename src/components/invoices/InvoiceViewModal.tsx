import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Invoice } from '@/hooks/useInvoices';
import { Client } from '@/hooks/useClients';
import { Printer, FileCheck, Loader2, Download } from 'lucide-react';
import { gstApi } from '@/lib/api-client';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';

interface InvoiceViewModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: Invoice;
  client?: Client;
  onPrint?: () => void;
}

const InvoiceViewModal: React.FC<InvoiceViewModalProps> = ({
  isOpen,
  onClose,
  invoice,
  client,
  onPrint,
}) => {
  const queryClient = useQueryClient();
  const [irn, setIrn] = useState<string | null>(invoice.irn || null);
  const [eInvoicing, setEInvoicing] = useState(false);
  const canEInvoice = !irn && !['draft', 'cancelled'].includes(invoice.status);

  const generateEInvoice = async () => {
    setEInvoicing(true);
    try {
      const res = await gstApi.generateEInvoice(invoice.id);
      if (!res?.success) throw new Error(res?.error || res?.message || 'Could not create the e-invoice');
      setIrn(res.irn || res.data?.irn || null);
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      toast.success('E-invoice created');
    } catch (e: any) {
      toast.error(e?.message || 'Could not create the e-invoice');
    } finally {
      setEInvoicing(false);
    }
  };

  const [downloading, setDownloading] = useState(false);
  const downloadEInvoiceFile = async () => {
    setDownloading(true);
    try {
      await gstApi.downloadEInvoiceJson(invoice.id, invoice.invoice_number);
      toast.success('File saved. Upload it under Bulk Upload on einvoice1.gst.gov.in to get the IRN for free.');
    } catch (e: any) {
      toast.error(e?.message || 'Could not make the file');
    } finally {
      setDownloading(false);
    }
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
    }).format(amount);
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'paid':
        return <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">Paid</Badge>;
      case 'sent':
        return <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">Sent</Badge>;
      case 'overdue':
        return <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">Overdue</Badge>;
      case 'draft':
        return <Badge variant="outline" className="bg-gray-50 text-gray-700 border-gray-200">Draft</Badge>;
      case 'cancelled':
        return <Badge variant="outline" className="bg-gray-50 text-gray-700 border-gray-200">Cancelled</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between">
            <span>Invoice {invoice.invoice_number}</span>
            <div className="flex items-center gap-2">
              {getStatusBadge(invoice.status)}
              {canEInvoice && (
                <Button variant="outline" size="sm" onClick={generateEInvoice} disabled={eInvoicing} className="gap-2">
                  {eInvoicing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCheck className="h-4 w-4" />}
                  Create e-invoice
                </Button>
              )}
              {canEInvoice && (
                <Button variant="outline" size="sm" onClick={downloadEInvoiceFile} disabled={downloading} className="gap-2" title="Download the e-invoice file to upload on the government portal for free">
                  {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  Portal file
                </Button>
              )}
              {onPrint && (
                <Button variant="outline" size="sm" onClick={onPrint} className="gap-2">
                  <Printer className="h-4 w-4" />
                  Print
                </Button>
              )}
            </div>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          {irn && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 break-all">
              <span className="font-medium">IRN:</span> {irn}
            </div>
          )}
          <div className="grid grid-cols-2 gap-6">
            <div>
              <h3 className="text-sm font-medium text-muted-foreground">Bill To</h3>
              <p className="text-base font-medium">{client?.name || 'Unknown Client'}</p>
              {client?.contactEmail && <p className="text-sm text-muted-foreground">{client.contactEmail}</p>}
              {client?.address && <p className="text-sm text-muted-foreground">{client.address}</p>}
            </div>
            <div className="text-right">
              <div className="space-y-1">
                <div>
                  <span className="text-sm text-muted-foreground">Issue Date: </span>
                  <span className="text-sm">{new Date(invoice.issue_date).toLocaleDateString('en-IN')}</span>
                </div>
                <div>
                  <span className="text-sm text-muted-foreground">Due Date: </span>
                  <span className="text-sm">{new Date(invoice.due_date).toLocaleDateString('en-IN')}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="border rounded-md">
            <table className="w-full">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left p-3 text-sm font-medium">Description</th>
                  <th className="text-right p-3 text-sm font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t">
                  <td className="p-3">Services Rendered</td>
                  <td className="p-3 text-right">{formatCurrency(Number(invoice.subtotal))}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="flex justify-end">
            <div className="w-64 space-y-2">
              <div className="flex justify-between text-sm">
                <span>Subtotal:</span>
                <span>{formatCurrency(Number(invoice.subtotal))}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>Tax (GST):</span>
                <span>{formatCurrency(Number(invoice.tax_amount))}</span>
              </div>
              <div className="flex justify-between font-semibold text-lg border-t pt-2">
                <span>Total:</span>
                <span>{formatCurrency(Number(invoice.total))}</span>
              </div>
            </div>
          </div>

          {invoice.notes && (
            <div>
              <h3 className="text-sm font-medium text-muted-foreground mb-1">Notes</h3>
              <p className="text-sm">{invoice.notes}</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default InvoiceViewModal;
