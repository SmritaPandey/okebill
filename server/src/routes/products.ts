import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { pick } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

const PRODUCT_FIELDS = ['sku', 'barcode', 'name', 'description', 'category', 'brand', 'unit', 'taxCategory', 'hsnCode', 'productType', 'industryMetadata', 'pricing', 'trackingSettings', 'status'];

// GET /products (always scoped to the signed-in user's business)
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { search, category, brand, limit = '50', offset = '0' } = req.query;
        const where: any = { tenantId: req.tenantId };
        if (category) where.category = String(category);
        if (brand) where.brand = String(brand);
        if (search) {
            where.OR = [
                { name: { contains: String(search), mode: 'insensitive' } },
                { sku: { contains: String(search), mode: 'insensitive' } },
                { barcode: { contains: String(search), mode: 'insensitive' } },
            ];
        }
        const [products, total] = await Promise.all([
            prisma.product.findMany({ where, take: Math.min(Number(limit) || 50, 500), skip: Number(offset) || 0, orderBy: { createdAt: 'desc' } }),
            prisma.product.count({ where }),
        ]);
        res.json({ products, total });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /products/:id
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const product = await prisma.product.findFirst({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (!product) { res.status(404).json({ message: 'Product not found' }); return; }
        res.json(product);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /products
router.post('/', async (req: AuthRequest, res) => {
    try {
        const data: any = pick(req.body, PRODUCT_FIELDS);
        if (!data.name || !data.sku) { res.status(400).json({ message: 'name and sku are required' }); return; }
        const product = await prisma.product.create({ data: { ...data, tenantId: req.tenantId! } });
        res.status(201).json(product);
    } catch (err: any) {
        if (err.code === 'P2002') { res.status(409).json({ message: 'A product with this SKU already exists' }); return; }
        res.status(500).json({ message: err.message });
    }
});

// PUT /products/:id
router.put('/:id', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.product.updateMany({ where: { id: Number(req.params.id), tenantId: req.tenantId }, data: pick(req.body, PRODUCT_FIELDS) });
        if (result.count === 0) { res.status(404).json({ message: 'Product not found' }); return; }
        res.json(await prisma.product.findUnique({ where: { id: Number(req.params.id) } }));
    } catch (err: any) {
        if (err.code === 'P2002') { res.status(409).json({ message: 'A product with this SKU already exists' }); return; }
        res.status(500).json({ message: err.message });
    }
});

// DELETE /products/:id
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.product.deleteMany({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (result.count === 0) { res.status(404).json({ message: 'Product not found' }); return; }
        res.status(204).send();
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

export default router;
