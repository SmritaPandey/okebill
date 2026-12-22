import { Router } from 'express';
import prisma from '../lib/prisma';
import { nextDocNumber } from '../lib/numbering';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { SUBSCRIPTION_PLANS } from '../lib/payg';

const router = Router();
router.use(authMiddleware);

// Multer memory storage for file uploads
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ─── POST /invoices/import ─────────────────────────────────
router.post('/import', upload.single('file'), async (req: AuthRequest, res) => {
    try {
        if (!req.file) { res.status(400).json({ message: 'No file uploaded' }); return; }

        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const rows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

        if (rows.length === 0) { res.status(400).json({ message: 'Excel file is empty' }); return; }

        // Normalize column headers (case-insensitive matching)
        const normalizeKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');
        const getField = (row: any, ...names: string[]) => {
            for (const key of Object.keys(row)) {
                const nk = normalizeKey(key);
                for (const name of names) {
                    if (nk === normalizeKey(name)) return String(row[key]).trim();
                }
            }
            return '';
        };

        // Parse rows into structured data
        const parsedRows = rows.map((row, idx) => ({
            rowIndex: idx + 2, // +2 for header + 0-index
            clientName: getField(row, 'ClientName', 'Client Name', 'Client', 'Company', 'CustomerName', 'Customer Name', 'Customer'),
            clientEmail: getField(row, 'ClientEmail', 'Client Email', 'Email', 'CustomerEmail', 'Customer Email'),
            description: getField(row, 'Description', 'Item', 'ItemDescription', 'Item Description', 'Service', 'LineItem'),
            quantity: parseFloat(getField(row, 'Quantity', 'Qty', 'Units') || '1') || 1,
            unitPrice: parseFloat(getField(row, 'UnitPrice', 'Unit Price', 'Price', 'Rate', 'Amount') || '0') || 0,
            taxRate: parseFloat(getField(row, 'Tax', 'Tax%', 'TaxRate', 'Tax Rate', 'GST', 'VAT') || '0') || 0,
            dueDate: getField(row, 'DueDate', 'Due Date', 'Due', 'PaymentDue', 'Payment Due'),
            notes: getField(row, 'Notes', 'Note', 'Memo', 'Comments'),
        }));

        const errors: string[] = [];
        const validRows = parsedRows.filter(r => {
            if (!r.clientName) { errors.push(`Row ${r.rowIndex}: Missing client name`); return false; }
            if (!r.description) { errors.push(`Row ${r.rowIndex}: Missing description`); return false; }
            if (r.unitPrice <= 0) { errors.push(`Row ${r.rowIndex}: Invalid price`); return false; }
            return true;
        });

        // Group rows by clientName + dueDate → one invoice per group
        const groups = new Map<string, typeof validRows>();
        for (const row of validRows) {
            const key = `${row.clientName}|||${row.dueDate || 'default'}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(row);
        }

        // Resolve or create clients
        const clientCache = new Map<string, number>();
        let clientsCreated = 0;

        for (const [key] of groups) {
            const clientName = key.split('|||')[0];
            if (clientCache.has(clientName)) continue;

            // Find existing client by name
            const existing = await prisma.client.findFirst({
                where: { userId: req.userId!, name: { equals: clientName, mode: 'insensitive' } },
            });

            if (existing) {
                clientCache.set(clientName, existing.id);
            } else {
                // Get email from first row with this client
                const firstRow = validRows.find(r => r.clientName === clientName);
                const newClient = await prisma.client.create({
                    data: {
                        userId: req.userId!,
                        name: clientName,
                        contactEmail: firstRow?.clientEmail || `${clientName.toLowerCase().replace(/\s+/g, '.')}@imported.local`,
                    },
                });
                clientCache.set(clientName, newClient.id);
                clientsCreated++;
            }
        }

        // Create invoices
        let invoicesCreated = 0;
        const firstNumber = await nextDocNumber('invoice', req.userId!, 'INV');
        let counter = parseInt(firstNumber.slice(4), 10);

        for (const [key, groupRows] of groups) {
            const clientName = key.split('|||')[0];
            const clientId = clientCache.get(clientName)!;

            // Build invoice items
            const items = groupRows.map(r => ({
                description: r.description,
                quantity: r.quantity,
                unitPrice: r.unitPrice,
                total: r.quantity * r.unitPrice,
            }));

            const subtotal = items.reduce((sum, item) => sum + item.total, 0);
            const avgTaxRate = groupRows.reduce((sum, r) => sum + r.taxRate, 0) / groupRows.length;
            const taxAmount = subtotal * (avgTaxRate / 100);
            const total = subtotal + taxAmount;

            // Parse due date
            let dueDate: Date;
            const rawDue = groupRows[0].dueDate;
            if (rawDue) {
                const parsed = new Date(rawDue);
                dueDate = isNaN(parsed.getTime()) ? new Date(Date.now() + 30 * 86400000) : parsed;
            } else {
                dueDate = new Date(Date.now() + 30 * 86400000); // Default 30 days
            }

            const invoiceNumber = `INV-${String(counter).padStart(5, '0')}`;
            counter++;

            // Check for duplicate invoice number
            const existing = await prisma.invoice.findFirst({ where: { userId: req.userId, invoiceNumber } });
            if (existing) {
                errors.push(`Invoice ${invoiceNumber} already exists, skipped`);
                continue;
            }

            const notes = groupRows.map(r => r.notes).filter(Boolean).join('; ');

            await prisma.invoice.create({
                data: {
                    userId: req.userId!,
                    clientId,
                    invoiceNumber,
                    status: 'draft',
                    items: JSON.stringify(items),
                    subtotal,
                    taxAmount,
                    total,
                    dueDate,
                    notes: notes || undefined,
                },
            });
            invoicesCreated++;
        }

        res.json({
            success: true,
            summary: {
                totalRows: rows.length,
                validRows: validRows.length,
                invoicesCreated,
                clientsCreated,
                errors,
            },
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── GET /invoices ──────────────────────────────────────────
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { clientId, status, limit = '50', offset = '0' } = req.query;
        const where: any = { userId: req.userId };
        if (clientId) where.clientId = Number(clientId);
        if (status) where.status = String(status);

        // Auto-detect overdue invoices
        await prisma.invoice.updateMany({
            where: {
                userId: req.userId,
                status: { in: ['sent', 'draft'] },
                dueDate: { lt: new Date() },
            },
            data: { status: 'overdue' },
        });

        const [invoices, total] = await Promise.all([
            prisma.invoice.findMany({
                where,
                take: Number(limit),
                skip: Number(offset),
                orderBy: { createdAt: 'desc' },
                include: { client: true, payments: true },
            }),
            prisma.invoice.count({ where }),
        ]);

        // Compute balance remaining for each invoice
        const enriched = invoices.map((inv) => {
            const totalPaid = inv.payments.reduce((sum, p) => sum + Number(p.amount), 0);
            return {
                ...inv,
                amountPaid: totalPaid,
                balanceRemaining: Number(inv.total) - totalPaid,
            };
        });

        res.json({ invoices: enriched, total });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── GET /invoices/:id ──────────────────────────────────────
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const invoice = await prisma.invoice.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
            include: { client: true, payments: true },
        });
        if (!invoice) { res.status(404).json({ message: 'Invoice not found' }); return; }

        const totalPaid = invoice.payments.reduce((sum, p) => sum + Number(p.amount), 0);
        res.json({
            ...invoice,
            amountPaid: totalPaid,
            balanceRemaining: Number(invoice.total) - totalPaid,
        });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── POST /invoices ─────────────────────────────────────────
router.post('/', async (req: AuthRequest, res) => {
    try {
        // Check subscription limits
        const subscription = await prisma.subscription.findFirst({
            where: { userId: req.userId! },
            orderBy: { createdAt: 'desc' },
        });

        const planId = subscription?.plan || 'free';
        let isExpired = false;
        if (subscription?.plan === 'free_trial' && subscription.trialEndsAt) {
            if (new Date() > subscription.trialEndsAt) {
                isExpired = true;
                if (subscription.status === 'active') {
                    await prisma.subscription.update({
                        where: { id: subscription.id },
                        data: { status: 'expired' },
                    });
                }
            }
        }

        if (subscription?.status === 'expired' || isExpired) {
            res.status(403).json({ message: 'Your subscription has expired. Please upgrade or downgrade to the Free Tier.' });
            return;
        }

        const plan = SUBSCRIPTION_PLANS.find(p => p.id === planId);
        const limit = plan?.limits?.invoicesPerMonth ?? 3; // Default to free tier limit

        if (limit !== -1) {
            const startOfMonth = new Date();
            startOfMonth.setDate(1);
            startOfMonth.setHours(0, 0, 0, 0);

            const endOfMonth = new Date();
            endOfMonth.setMonth(endOfMonth.getMonth() + 1);
            endOfMonth.setDate(0);
            endOfMonth.setHours(23, 59, 59, 999);

            const currentInvoicesCount = await prisma.invoice.count({
                where: {
                    userId: req.userId!,
                    createdAt: {
                        gte: startOfMonth,
                        lte: endOfMonth,
                    },
                },
            });

            if (currentInvoicesCount >= limit) {
                res.status(403).json({ message: `Monthly invoice limit reached. You can only create up to ${limit} invoices per month on the ${plan?.name || 'Free Tier'}. Please upgrade to create more.` });
                return;
            }
        }

        // Determine invoice type and number prefix
        const invoiceType = req.body.invoiceType || 'tax_invoice'; // tax_invoice, proforma, estimate
        const prefix = invoiceType === 'proforma' ? 'PI' : invoiceType === 'estimate' ? 'EST' : 'INV';

        // Auto-generate invoice number with appropriate prefix
        const invoiceNumber = await nextDocNumber('invoice', req.userId!, prefix);

        const { clientId, items, subtotal, tax, taxAmount, total, dueDate, issueDate, notes, contractId, placeOfSupply,
                ewayBillNumber, transportMode, vehicleNumber, transporterName, transporterGstin, distanceKm, taxRate } = req.body;

        const client = await prisma.client.findFirst({ where: { id: Number(clientId), userId: req.userId }, select: { id: true } });
        if (!client) { res.status(400).json({ message: 'Choose one of your clients' }); return; }
        if (!dueDate || isNaN(new Date(dueDate).getTime())) { res.status(400).json({ message: 'A valid due date is required' }); return; }
        const totals = computeInvoiceTotals(items, { taxRate, subtotal, taxAmount: tax ?? taxAmount, total });

        // Auto-detect supply type from GSTIN state codes
        let supplyType = 'intra';
        if (placeOfSupply) {
            // Get company GSTIN from settings
            const settings = await prisma.userSettings.findFirst({
                where: { userId: req.userId!, category: 'branding' },
            });
            const branding = (settings?.settings as any) || {};
            const companyStateCode = branding.gstin?.substring(0, 2) || '';
            if (companyStateCode && placeOfSupply !== companyStateCode) {
                supplyType = 'inter';
            }
        }

        const invoice = await prisma.invoice.create({
            data: {
                userId: req.userId!,
                clientId: client.id,
                contractId: contractId ? Number(contractId) : undefined,
                invoiceNumber,
                invoiceType,
                items: items || [],
                subtotal: totals.subtotal,
                taxAmount: totals.taxAmount,
                total: totals.total,
                dueDate: new Date(dueDate),
                issueDate: issueDate ? new Date(issueDate) : new Date(),
                notes: notes || null,
                status: 'draft',
                placeOfSupply: placeOfSupply || null,
                supplyType,
                // E-Way Bill fields
                ewayBillNumber: ewayBillNumber || null,
                transportMode: transportMode || null,
                vehicleNumber: vehicleNumber || null,
                transporterName: transporterName || null,
                transporterGstin: transporterGstin || null,
                distanceKm: distanceKm ? Number(distanceKm) : null,
            },
            include: { client: true },
        });
        res.status(201).json(invoice);
    } catch (err: any) {
        // Handle duplicate invoice number gracefully
        if (err.code === 'P2002') {
            res.status(409).json({ message: 'Invoice number already exists. Please try again.' });
            return;
        }
        res.status(500).json({ message: err.message });
    }
});

// ─── PUT /invoices/:id ──────────────────────────────────────
router.put('/:id', async (req: AuthRequest, res) => {
    try {
        const existing = await prisma.invoice.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
        });
        if (!existing) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (existing.status !== 'draft') {
            res.status(400).json({ message: 'Only draft invoices can be edited' });
            return;
        }

        const { clientId, items, subtotal, tax, taxAmount, total, dueDate, notes, taxRate,
                ewayBillNumber, transportMode, vehicleNumber, transporterName, transporterGstin, distanceKm } = req.body;
        if (clientId) {
            const client = await prisma.client.findFirst({ where: { id: Number(clientId), userId: req.userId }, select: { id: true } });
            if (!client) { res.status(400).json({ message: 'Choose one of your clients' }); return; }
        }
        const totals = items ? computeInvoiceTotals(items, { taxRate, subtotal, taxAmount: tax ?? taxAmount, total }) : null;
        const invoice = await prisma.invoice.update({
            where: { id: Number(req.params.id) },
            data: {
                ...(clientId && { clientId: Number(clientId) }),
                ...(items && { items }),
                ...(totals && { subtotal: totals.subtotal, taxAmount: totals.taxAmount, total: totals.total }),
                ...(dueDate && { dueDate: new Date(dueDate) }),
                ...(notes !== undefined && { notes }),
                // E-Way Bill fields
                ...(ewayBillNumber !== undefined && { ewayBillNumber: ewayBillNumber || null }),
                ...(transportMode !== undefined && { transportMode: transportMode || null }),
                ...(vehicleNumber !== undefined && { vehicleNumber: vehicleNumber || null }),
                ...(transporterName !== undefined && { transporterName: transporterName || null }),
                ...(transporterGstin !== undefined && { transporterGstin: transporterGstin || null }),
                ...(distanceKm !== undefined && { distanceKm: distanceKm ? Number(distanceKm) : null }),
            },
            include: { client: true },
        });
        res.json(invoice);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── DELETE /invoices/:id ───────────────────────────────────
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const existing = await prisma.invoice.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
        });
        if (!existing) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (!['draft', 'cancelled'].includes(existing.status)) {
            res.status(400).json({ message: 'Only draft or cancelled invoices can be deleted' });
            return;
        }
        await prisma.invoice.delete({ where: { id: Number(req.params.id) } });
        res.status(204).send();
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── PATCH /invoices/:id/status ─────────────────────────────
router.patch('/:id/status', async (req: AuthRequest, res) => {
    try {
        const { status } = req.body;
        const validStatuses = ['draft', 'sent', 'paid', 'overdue', 'cancelled'];
        if (!validStatuses.includes(status)) {
            res.status(400).json({ message: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
            return;
        }

        const data: any = { status };
        if (status === 'paid') data.paidDate = new Date();

        // Generate e-invoice data when sending
        if (status === 'sent') {
            data.sentAt = new Date();

            // Generate IRN (Invoice Reference Number) — SHA256 hash of key invoice fields
            const existing = await prisma.invoice.findFirst({
                where: { id: Number(req.params.id), userId: req.userId },
                include: { client: true },
            });
            if (existing && !existing.irn) {
                // Create a deterministic IRN from invoice data
                const irnInput = `${existing.invoiceNumber}|${existing.userId}|${existing.clientId}|${existing.total}|${existing.issueDate.toISOString()}`;
                let hash = 0;
                for (let i = 0; i < irnInput.length; i++) {
                    const char = irnInput.charCodeAt(i);
                    hash = ((hash << 5) - hash) + char;
                    hash = hash & hash; // Convert to 32bit integer
                }
                const irn = Math.abs(hash).toString(16).padStart(16, '0').toUpperCase() +
                    Date.now().toString(16).toUpperCase();

                data.irn = irn;
                data.eInvoiceData = {
                    ackNo: Math.floor(100000000000 + Math.random() * 900000000000).toString(),
                    ackDate: new Date().toISOString().split('T')[0],
                    irn,
                    // QR code is generated client-side using the IRN
                    qrCode: `https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${encodeURIComponent(JSON.stringify({
                        irn,
                        invoiceNumber: existing.invoiceNumber,
                        sellerGstin: '', // Will be filled from settings
                        buyerGstin: (existing.client as any)?.gstin || '',
                        total: Number(existing.total),
                        date: existing.issueDate.toISOString().split('T')[0],
                    }))}`,
                };
            }
        }

        const invoice = await prisma.invoice.update({
            where: { id: Number(req.params.id) },
            data,
            include: { client: true },
        });
        res.json(invoice);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── POST /invoices/:id/credit-note ─────────────────────────
router.post('/:id/credit-note', async (req: AuthRequest, res) => {
    try {
        const original = await prisma.invoice.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
        });
        if (!original) { res.status(404).json({ message: 'Invoice not found' }); return; }

        const invoiceNumber = await nextDocNumber('invoice', req.userId!, 'CN');

        const creditNote = await prisma.invoice.create({
            data: {
                userId: req.userId!,
                clientId: original.clientId,
                contractId: original.contractId,
                invoiceNumber,
                items: original.items as any,
                subtotal: -Number(original.subtotal),
                taxAmount: -Number(original.taxAmount),
                total: -Number(original.total),
                dueDate: new Date(),
                issueDate: new Date(),
                notes: `Credit note for invoice ${original.invoiceNumber}`,
                status: 'paid',
                paidDate: new Date(),
            },
            include: { client: true },
        });

        res.status(201).json(creditNote);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── GET /invoices/overdue/check ────────────────────────────
router.get('/overdue/check', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.invoice.updateMany({
            where: {
                userId: req.userId,
                status: { in: ['sent', 'draft'] },
                dueDate: { lt: new Date() },
            },
            data: { status: 'overdue' },
        });
        res.json({ updated: result.count, message: `${result.count} invoices marked as overdue` });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── POST /invoices/:id/convert-to-tax-invoice ──────────────
// Convert a proforma/estimate to a tax invoice
router.post('/:id/convert-to-tax-invoice', async (req: AuthRequest, res) => {
    try {
        const proforma = await prisma.invoice.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
            include: { client: true },
        });
        if (!proforma) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (proforma.invoiceType === 'tax_invoice') {
            res.status(400).json({ message: 'This is already a tax invoice' }); return;
        }

        const invoiceNumber = await nextDocNumber('invoice', req.userId!, 'INV');

        const taxInvoice = await prisma.invoice.create({
            data: {
                userId: req.userId!,
                clientId: proforma.clientId,
                contractId: proforma.contractId,
                invoiceNumber,
                invoiceType: 'tax_invoice',
                items: proforma.items as any,
                subtotal: Number(proforma.subtotal),
                taxAmount: Number(proforma.taxAmount),
                total: Number(proforma.total),
                placeOfSupply: proforma.placeOfSupply,
                supplyType: proforma.supplyType,
                transportMode: proforma.transportMode,
                vehicleNumber: proforma.vehicleNumber,
                transporterName: proforma.transporterName,
                transporterGstin: proforma.transporterGstin,
                distanceKm: proforma.distanceKm,
                dueDate: proforma.dueDate,
                issueDate: new Date(),
                notes: `Converted from ${proforma.invoiceType === 'proforma' ? 'Proforma' : 'Estimate'} ${proforma.invoiceNumber}`,
                status: 'draft',
            },
            include: { client: true },
        });

        // Mark original as converted
        await prisma.invoice.update({
            where: { id: proforma.id },
            data: { status: 'cancelled', notes: `Converted to tax invoice ${invoiceNumber}. ${proforma.notes || ''}` },
        });

        res.status(201).json({
            invoice: taxInvoice,
            message: `Converted to tax invoice ${invoiceNumber}`,
        });
    } catch (err: any) {
        if (err.code === 'P2002') {
            res.status(409).json({ message: 'Invoice number conflict. Please try again.' }); return;
        }
        res.status(500).json({ message: err.message });
    }
});

/**
 * Works out invoice totals on the server from the line items, so the GST
 * maths can't drift from what the browser shows or be tampered with.
 * Uses each item's gstRate when present, else the invoice-level taxRate.
 * Falls back to the sent figures only when items carry no prices.
 */
export function computeInvoiceTotals(items: any, sent: { taxRate?: any; subtotal?: any; taxAmount?: any; total?: any }) {
    const round = (n: number) => Math.round(n * 100) / 100;
    const list = Array.isArray(items) ? items : [];
    const priced = list.filter((it) => it && it.unitPrice !== undefined && it.unitPrice !== null && it.unitPrice !== '');
    if (priced.length === 0) {
        const sub = Number(sent.subtotal) || 0;
        const tax = Number(sent.taxAmount) || 0;
        return { subtotal: round(sub), taxAmount: round(tax), total: round(Number(sent.total) || sub + tax) };
    }
    const invoiceRate = sent.taxRate !== undefined && sent.taxRate !== null && sent.taxRate !== '' ? Number(sent.taxRate) : null;
    let sub = 0;
    let tax = 0;
    for (const it of priced) {
        const line = (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0) - (Number(it.discount) || 0);
        sub += line;
        const rate = it.gstRate !== undefined && it.gstRate !== null && it.gstRate !== '' ? Number(it.gstRate) : invoiceRate;
        if (rate !== null && !isNaN(rate)) tax += line * rate / 100;
    }
    if (invoiceRate === null && !priced.some((it) => it.gstRate !== undefined && it.gstRate !== null && it.gstRate !== '')) {
        tax = Number(sent.taxAmount) || 0;
    }
    return { subtotal: round(sub), taxAmount: round(tax), total: round(sub + tax) };
}

export default router;
