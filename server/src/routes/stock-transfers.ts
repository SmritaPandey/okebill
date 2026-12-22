import { Router } from 'express';
import prisma from '../lib/prisma';
import { nextDocNumber } from '../lib/numbering';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { ensureTenantForUser } from '../lib/tenant';
import { takeStock, putStock, MoveLine } from '../lib/stock-moves';

const router = Router();
router.use(authMiddleware);

// ─── GET /stock-transfers ───────────────────────────────────
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { status, limit = '50', offset = '0' } = req.query;
        const where: any = { userId: req.userId };
        if (status) where.status = String(status);

        const [transfers, total] = await Promise.all([
            prisma.stockTransfer.findMany({
                where,
                take: Number(limit),
                skip: Number(offset),
                orderBy: { createdAt: 'desc' },
            }),
            prisma.stockTransfer.count({ where }),
        ]);

        res.json({ transfers, total });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── GET /stock-transfers/:id ───────────────────────────────
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const transfer = await prisma.stockTransfer.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
        });
        if (!transfer) { res.status(404).json({ message: 'Stock transfer not found' }); return; }
        res.json(transfer);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// ─── POST /stock-transfers ──────────────────────────────────
// Moves stock between two branches of the signed-in business. Stock leaves
// the source when the transfer is sent (in transit) and arrives at the
// destination when it is marked received.
router.post('/', async (req: AuthRequest, res) => {
    try {
        const { tenantId } = await ensureTenantForUser(req.userId!);
        const { fromOutletId, toOutletId, items, transportMode, vehicleNumber, driverName, notes, transferDate } = req.body || {};

        const [from, to] = await Promise.all([
            prisma.outlet.findFirst({ where: { id: Number(fromOutletId) || -1, tenantId } }),
            prisma.outlet.findFirst({ where: { id: Number(toOutletId) || -1, tenantId } }),
        ]);
        if (!from || !to) { res.status(400).json({ message: 'Choose two of your branches' }); return; }
        if (from.id === to.id) { res.status(400).json({ message: 'Source and destination must be different' }); return; }

        const raw = Array.isArray(items) ? items : [];
        const productIds = raw.map((i: any) => Number(i.productId)).filter((n: number) => Number.isInteger(n) && n > 0);
        const products = await prisma.product.findMany({ where: { tenantId, id: { in: productIds } }, select: { id: true, name: true, sku: true, unit: true } });
        const byId = new Map<number, any>(products.map((p: any) => [p.id, p]));
        const parsedItems = raw.map((i: any) => {
            const p = byId.get(Number(i.productId));
            const quantity = Number(i.quantity);
            return p && quantity > 0 ? { productId: p.id, productName: p.name, sku: p.sku, quantity, unit: p.unit || 'pcs' } : null;
        });
        if (parsedItems.length === 0 || parsedItems.some((i: any) => !i)) {
            res.status(400).json({ message: 'Each line needs one of your products and a quantity above 0' }); return;
        }

        const transferNumber = await nextDocNumber('stockTransfer', req.userId!, 'ST');
        const transfer = await prisma.stockTransfer.create({
            data: {
                userId: req.userId!,
                transferNumber,
                fromOutletId: from.id,
                toOutletId: to.id,
                fromOutletName: from.name,
                toOutletName: to.name,
                items: parsedItems as any,
                totalItems: parsedItems.length,
                totalQuantity: parsedItems.reduce((sum: number, item: any) => sum + item.quantity, 0),
                transportMode: transportMode || null,
                vehicleNumber: vehicleNumber || null,
                driverName: driverName || null,
                notes: notes || null,
                transferDate: transferDate ? new Date(transferDate) : new Date(),
            },
        });

        res.status(201).json(transfer);
    } catch (err: any) {
        if (err.code === 'P2002') {
            res.status(409).json({ message: 'Transfer number conflict. Try again.' }); return;
        }
        res.status(500).json({ message: err.message });
    }
});

// ─── PATCH /stock-transfers/:id/status ──────────────────────
router.patch('/:id/status', async (req: AuthRequest, res) => {
    try {
        const { status, receivedBy } = req.body || {};
        const next: Record<string, string[]> = {
            pending: ['in_transit', 'received', 'cancelled'],
            in_transit: ['received', 'cancelled'],
        };
        const existing = await prisma.stockTransfer.findFirst({ where: { id: Number(req.params.id), userId: req.userId } });
        if (!existing) { res.status(404).json({ message: 'Transfer not found' }); return; }
        if (!(next[existing.status] || []).includes(status)) {
            res.status(400).json({ message: `A ${existing.status.replace('_', ' ')} transfer can't be marked ${String(status).replace('_', ' ')}` });
            return;
        }

        const { tenantId } = await ensureTenantForUser(req.userId!);
        const lines: MoveLine[] = (Array.isArray(existing.items) ? (existing.items as any[]) : [])
            .filter((i) => i.productId && Number(i.quantity) > 0)
            .map((i) => ({ productId: Number(i.productId), quantity: Number(i.quantity) }));
        const movesStock = existing.fromOutletId > 0 && existing.toOutletId > 0 && lines.length > 0;

        const transfer = await prisma.$transaction(async (tx) => {
            if (movesStock) {
                const leaving = existing.status === 'pending' && (status === 'in_transit' || status === 'received');
                const arriving = status === 'received';
                const goingBack = existing.status === 'in_transit' && status === 'cancelled';
                let costs: number[] = Array.isArray((existing as any).items) ? (existing.items as any[]).map((i) => Number(i.unitCost) || 0) : [];
                if (leaving) costs = await takeStock(tx, tenantId, existing.fromOutletId, lines);
                if (arriving) await putStock(tx, tenantId, existing.toOutletId, lines, costs);
                if (goingBack) await putStock(tx, tenantId, existing.fromOutletId, lines, costs);
                if (leaving && !arriving) {
                    // Remember what the stock cost so it arrives at the same cost.
                    const items = (existing.items as any[]).map((i, n) => ({ ...i, unitCost: costs[n] ?? 0 }));
                    await tx.stockTransfer.update({ where: { id: existing.id }, data: { items } });
                }
            }
            const data: any = { status };
            if (status === 'received') {
                data.receivedDate = new Date();
                data.receivedBy = receivedBy || 'System';
            }
            return tx.stockTransfer.update({ where: { id: existing.id }, data });
        });
        res.json(transfer);
    } catch (err: any) {
        res.status(err.status || 500).json({ message: err.message });
    }
});

// ─── DELETE /stock-transfers/:id ────────────────────────────
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const existing = await prisma.stockTransfer.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
        });
        if (!existing) { res.status(404).json({ message: 'Transfer not found' }); return; }
        if (!['pending', 'cancelled'].includes(existing.status)) {
            res.status(400).json({ message: 'Only pending or cancelled transfers can be deleted' });
            return;
        }
        await prisma.stockTransfer.delete({ where: { id: Number(req.params.id) } });
        res.status(204).send();
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

export default router;
