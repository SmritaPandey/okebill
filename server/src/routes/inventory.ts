import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { outletOfTenant } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

// GET /inventory/stock-levels
// Returns data in the shape the frontend expects:
// { items: [{ productId, productName, sku, outletId, outletName, totalQuantity, availableQuantity, reservedQuantity, batches[], lowStockAlert, expiryAlert }], total }
router.get('/stock-levels', async (req: AuthRequest, res) => {
    try {
        const { productId, outletId, lowStockOnly, expiringOnly, limit = '50', offset = '0' } = req.query;
        const where: any = { tenantId: req.tenantId };
        if (productId) where.productId = Number(productId);
        if (outletId) where.outletId = Number(outletId);
        if (lowStockOnly === 'true') where.quantity = { lte: 10 };
        if (expiringOnly === 'true') {
            const thirtyDays = new Date();
            thirtyDays.setDate(thirtyDays.getDate() + 30);
            where.expiryDate = { lte: thirtyDays, not: null };
        }

        const [rawItems, total] = await Promise.all([
            prisma.inventory.findMany({
                where,
                take: Math.min(Number(limit) || 50, 500),
                skip: Number(offset) || 0,
                include: { product: true, outlet: true },
                orderBy: { updatedAt: 'desc' },
            }),
            prisma.inventory.count({ where }),
        ]);

        // Transform raw Prisma records into the shape the frontend expects
        const thirtyDays = new Date();
        thirtyDays.setDate(thirtyDays.getDate() + 30);

        const items = rawItems.map((item) => {
            const qty = Number(item.quantity);
            const reserved = Number(item.reservedQuantity);
            const reorderLevel = (item.product as any)?.trackingSettings?.reorderLevel ?? 10;
            const expiryDate = item.expiryDate ? new Date(item.expiryDate) : null;

            return {
                productId: item.productId,
                productName: item.product?.name || 'Unknown Product',
                sku: item.product?.sku || '',
                category: item.product?.category || '',
                outletId: item.outletId,
                outletName: item.outlet?.name || 'Unknown Outlet',
                totalQuantity: qty,
                availableQuantity: qty - reserved,
                reservedQuantity: reserved,
                costPrice: Number(item.costPrice),
                sellingPrice: Number(item.sellingPrice),
                batchNumber: item.batchNumber,
                expiryDate: item.expiryDate,
                lowStockAlert: qty <= reorderLevel,
                expiryAlert: expiryDate ? expiryDate <= thirtyDays : false,
                batches: [{
                    quantity: qty,
                    batchNumber: item.batchNumber,
                    expiryDate: item.expiryDate,
                }],
                status: item.status,
                updatedAt: item.updatedAt,
            };
        });

        res.json({ items, total });
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

// POST /inventory/stock
router.post('/stock', async (req: AuthRequest, res) => {
    try {
        const tenantId = req.tenantId!;
        const { productId, outletId, batchNumber, serialNumber, expiryDate, quantity, costPrice, sellingPrice, location } = req.body || {};
        const product = await prisma.product.findFirst({ where: { id: Number(productId), tenantId }, select: { id: true } });
        if (!product) { res.status(404).json({ message: 'Product not found' }); return; }
        const outId = outletId ? await outletOfTenant(tenantId, outletId) : req.defaultOutletId!;
        if (!outId) { res.status(404).json({ message: 'Outlet not found' }); return; }
        const stock = await prisma.inventory.create({
            data: {
                tenantId, productId: product.id, outletId: outId,
                batchNumber: batchNumber || null, serialNumber: serialNumber || null,
                expiryDate: expiryDate ? new Date(expiryDate) : null,
                quantity: Number(quantity) || 0,
                costPrice: costPrice != null ? Number(costPrice) : null,
                sellingPrice: sellingPrice != null ? Number(sellingPrice) : null,
                location: location || null,
            },
        });
        res.status(201).json(stock);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /inventory/adjust
router.post('/adjust', async (req: AuthRequest, res) => {
    try {
        const tenantId = req.tenantId!;
        const { productId, outletId, adjustmentType, quantity, batchNumber } = req.body;
        const existing = await prisma.inventory.findFirst({ where: { tenantId, productId: Number(productId), outletId: Number(outletId), batchNumber: batchNumber || null } });
        if (!existing) { res.status(404).json({ message: 'Inventory record not found' }); return; }
        const newQty = adjustmentType === 'add' || adjustmentType === 'increase'
            ? Number(existing.quantity) + Number(quantity)
            : adjustmentType === 'set'
                ? Number(quantity)
                : Number(existing.quantity) - Number(quantity);
        const updated = await prisma.inventory.update({ where: { id: existing.id }, data: { quantity: Math.max(0, newQty) } });
        res.json(updated);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

export default router;
