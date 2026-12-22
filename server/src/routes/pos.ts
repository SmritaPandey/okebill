import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { outletOfTenant } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

// POST /pos/transactions
router.post('/transactions', async (req: AuthRequest, res) => {
    try {
        const tenantId = req.tenantId!;
        const body = req.body || {};
        const items: any[] = Array.isArray(body.items) ? body.items : [];
        if (items.length === 0) { res.status(400).json({ message: 'At least one item is required' }); return; }

        const outletId = body.outletId ? await outletOfTenant(tenantId, body.outletId) : req.defaultOutletId!;
        if (!outletId) { res.status(404).json({ message: 'Outlet not found' }); return; }

        // Every product and the customer must belong to this business
        const productIds = [...new Set(items.map((i) => Number(i.productId)))];
        const owned = await prisma.product.count({ where: { id: { in: productIds }, tenantId } });
        if (owned !== productIds.length) { res.status(404).json({ message: 'Product not found' }); return; }
        let customerId: number | null = null;
        if (body.customerId) {
            const c = await prisma.customer.findFirst({ where: { id: Number(body.customerId), tenantId }, select: { id: true } });
            if (!c) { res.status(404).json({ message: 'Customer not found' }); return; }
            customerId = c.id;
        }

        // Totals are worked out here from the items, not taken from the browser
        const lines = items.map((item: any) => {
            const quantity = Number(item.quantity) || 0;
            const unitPrice = Number(item.unitPrice) || 0;
            const lineDiscount = Number(item.discountAmount) || 0;
            const lineTax = Number(item.taxAmount) || 0;
            return { productId: Number(item.productId), quantity, unitPrice, discountAmount: lineDiscount, taxAmount: lineTax, lineTotal: quantity * unitPrice - lineDiscount + lineTax };
        });
        if (lines.some((l) => l.quantity <= 0 || l.unitPrice < 0)) { res.status(400).json({ message: 'Each item needs a quantity above zero and a price' }); return; }
        const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
        const discountAmount = Number(body.discountAmount) || 0;
        const taxAmount = Number(body.taxAmount) || 0;
        const totalAmount = Math.max(0, subtotal - discountAmount + taxAmount);

        const transaction = await prisma.$transaction(async (tx) => {
            const count = await tx.transaction.count({ where: { tenantId } });
            const transactionNumber = `TXN-${String(count + 1).padStart(6, '0')}`;
            const created = await tx.transaction.create({
                data: {
                    tenantId,
                    outletId,
                    customerId,
                    transactionNumber,
                    transactionType: body.transactionType || 'sale',
                    subtotal,
                    taxAmount,
                    discountAmount,
                    totalAmount,
                    paymentStatus: body.paymentStatus || 'paid',
                    paymentMethod: body.paymentMethod || null,
                    paymentReference: body.paymentReference || null,
                    notes: body.notes || null,
                    metadata: body.metadata || {},
                    transactionDate: body.transactionDate ? new Date(body.transactionDate) : undefined,
                    items: {
                        create: lines,
                    },
                },
                include: { items: { include: { product: true } }, customer: true },
            });
            for (const line of lines) {
                await tx.inventory.updateMany({
                    where: { tenantId, productId: line.productId, outletId },
                    data: { quantity: { decrement: line.quantity } },
                });
            }
            return created;
        });

        res.status(201).json(transaction);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /pos/transactions/:id
router.get('/transactions/:id', async (req: AuthRequest, res) => {
    try {
        const transaction = await prisma.transaction.findFirst({
            where: { id: Number(req.params.id), tenantId: req.tenantId },
            include: { items: { include: { product: true } }, customer: true },
        });
        if (!transaction) { res.status(404).json({ message: 'Transaction not found' }); return; }
        res.json(transaction);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /pos/transactions
router.get('/transactions', async (req: AuthRequest, res) => {
    try {
        const { outletId, transactionType, limit = '50', offset = '0' } = req.query;
        const where: any = { tenantId: req.tenantId };
        if (outletId) where.outletId = Number(outletId);
        if (transactionType) where.transactionType = String(transactionType);
        const [transactions, total] = await Promise.all([
            prisma.transaction.findMany({ where, take: Math.min(Number(limit) || 50, 500), skip: Number(offset) || 0, orderBy: { createdAt: 'desc' }, include: { items: true, customer: true } }),
            prisma.transaction.count({ where }),
        ]);
        res.json({ transactions, total });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /pos/transactions/:id/void
router.post('/transactions/:id/void', async (req: AuthRequest, res) => {
    try {
        const existing = await prisma.transaction.findFirst({ where: { id: Number(req.params.id), tenantId: req.tenantId }, include: { items: true } });
        if (!existing) { res.status(404).json({ message: 'Transaction not found' }); return; }
        if (existing.status === 'voided') { res.json(existing); return; }
        const transaction = await prisma.$transaction(async (tx) => {
            const updated = await tx.transaction.update({ where: { id: existing.id }, data: { status: 'voided' }, include: { items: true } });
            for (const item of updated.items) {
                await tx.inventory.updateMany({
                    where: { tenantId: req.tenantId, productId: item.productId, outletId: updated.outletId },
                    data: { quantity: { increment: Number(item.quantity) } },
                });
            }
            return updated;
        });
        res.json(transaction);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

export default router;
