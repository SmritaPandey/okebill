import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { pick } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

const CUSTOMER_FIELDS = ['name', 'email', 'phone', 'address', 'taxInfo', 'creditLimit', 'paymentTerms', 'loyaltyPoints', 'industryMetadata', 'status'];

/**
 * Generate the next sequential customer code for a given tenant.
 * Format: CUST-00001, CUST-00002, etc.
 */
async function generateCustomerCode(tenantId: number): Promise<string> {
    const prefix = 'CUST-';
    // Find the highest existing customer code for this tenant
    const lastCustomer = await prisma.customer.findFirst({
        where: {
            tenantId,
            customerCode: { startsWith: prefix },
        },
        orderBy: { customerCode: 'desc' },
        select: { customerCode: true },
    });

    let nextNum = 1;
    if (lastCustomer?.customerCode) {
        const numPart = lastCustomer.customerCode.replace(prefix, '');
        const parsed = parseInt(numPart, 10);
        if (!isNaN(parsed)) nextNum = parsed + 1;
    }

    return `${prefix}${String(nextNum).padStart(5, '0')}`;
}

// GET /customers
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { search, limit = '50', offset = '0' } = req.query;
        const where: any = { tenantId: req.tenantId };
        if (search) {
            where.OR = [
                { name: { contains: String(search), mode: 'insensitive' } },
                { email: { contains: String(search), mode: 'insensitive' } },
                { phone: { contains: String(search), mode: 'insensitive' } },
                { customerCode: { contains: String(search), mode: 'insensitive' } },
            ];
        }
        const [customers, total] = await Promise.all([
            prisma.customer.findMany({ where, take: Math.min(Number(limit) || 50, 500), skip: Number(offset) || 0, orderBy: { createdAt: 'desc' } }),
            prisma.customer.count({ where }),
        ]);
        res.json({ customers, total });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /customers/by-code/:code — lookup by customer code
router.get('/by-code/:code', async (req: AuthRequest, res) => {
    try {
        const customer = await prisma.customer.findFirst({
            where: {
                tenantId: req.tenantId,
                customerCode: { equals: String(req.params.code), mode: 'insensitive' },
            },
        });
        if (!customer) { res.status(404).json({ message: 'Customer not found' }); return; }
        res.json(customer);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /customers/:id
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const customer = await prisma.customer.findFirst({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (!customer) { res.status(404).json({ message: 'Customer not found' }); return; }
        res.json(customer);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /customers
router.post('/', async (req: AuthRequest, res) => {
    try {
        const tenantId = req.tenantId!;
        const data: any = pick(req.body, CUSTOMER_FIELDS);
        if (!data.name) { res.status(400).json({ message: 'name is required' }); return; }

        // Auto-generate customerCode if not provided
        const customerCode = req.body.customerCode || await generateCustomerCode(tenantId);

        const customer = await prisma.customer.create({
            data: {
                ...data,
                tenantId,
                customerCode,
            },
        });
        res.status(201).json(customer);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// PUT /customers/:id — customerCode is immutable once assigned
router.put('/:id', async (req: AuthRequest, res) => {
    try {
        // customerCode is not in CUSTOMER_FIELDS, so it can't be changed here
        const result = await prisma.customer.updateMany({ where: { id: Number(req.params.id), tenantId: req.tenantId }, data: pick(req.body, CUSTOMER_FIELDS) });
        if (result.count === 0) { res.status(404).json({ message: 'Customer not found' }); return; }
        res.json(await prisma.customer.findUnique({ where: { id: Number(req.params.id) } }));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// DELETE /customers/:id
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const result = await prisma.customer.deleteMany({ where: { id: Number(req.params.id), tenantId: req.tenantId } });
        if (result.count === 0) { res.status(404).json({ message: 'Customer not found' }); return; }
        res.status(204).send();
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

export default router;
