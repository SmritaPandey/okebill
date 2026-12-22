import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { pick } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

const SUPPLIER_FIELDS = ['supplierCode', 'name', 'email', 'phone', 'address', 'taxInfo', 'paymentTerms', 'creditLimit', 'leadTimeDays', 'status'];

// GET /suppliers
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { search, limit = '50', offset = '0' } = req.query;
        const where: any = { tenantId: req.tenantId };
        if (search) {
            where.OR = [
                { name: { contains: String(search), mode: 'insensitive' } },
                { email: { contains: String(search), mode: 'insensitive' } },
            ];
        }
        const [suppliers, total] = await Promise.all([
            prisma.supplier.findMany({ where, take: Math.min(Number(limit) || 50, 500), skip: Number(offset) || 0, orderBy: { createdAt: 'desc' } }),
            prisma.supplier.count({ where }),
        ]);
        res.json({ suppliers, total });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /suppliers/:id
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const supplier = await prisma.supplier.findFirst({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (!supplier) { res.status(404).json({ message: 'Supplier not found' }); return; }
        res.json(supplier);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /suppliers
router.post('/', async (req: AuthRequest, res) => {
    try {
        const data: any = pick(req.body, SUPPLIER_FIELDS);
        if (!data.name) { res.status(400).json({ message: 'name is required' }); return; }
        const supplier = await prisma.supplier.create({ data: { ...data, tenantId: req.tenantId! } });
        res.status(201).json(supplier);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// PUT /suppliers/:id
router.put('/:id', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.supplier.updateMany({ where: { id: Number(req.params.id), tenantId: req.tenantId }, data: pick(req.body, SUPPLIER_FIELDS) });
        if (result.count === 0) { res.status(404).json({ message: 'Supplier not found' }); return; }
        res.json(await prisma.supplier.findUnique({ where: { id: Number(req.params.id) } }));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// DELETE /suppliers/:id
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.supplier.deleteMany({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (result.count === 0) { res.status(404).json({ message: 'Supplier not found' }); return; }
        res.status(204).send();
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

export default router;
