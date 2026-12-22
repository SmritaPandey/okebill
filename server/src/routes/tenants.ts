import { Router } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, tenantMiddleware, AuthRequest } from '../middleware/auth';
import { pick } from '../lib/tenant';

const router = Router();
router.use(authMiddleware, tenantMiddleware);

const TENANT_FIELDS = ['name', 'industry', 'currency', 'timezone', 'financialYearStart', 'taxSettings', 'branding', 'settings'];

// GET /tenants/me: the signed-in user's own business and outlets
router.get('/me', async (req: AuthRequest, res) => {
    try {
        const tenant = await prisma.tenant.findUnique({ where: { id: req.tenantId }, include: { outlets: { orderBy: { id: 'asc' } } } });
        res.json({ ...tenant, defaultOutletId: req.defaultOutletId });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /tenants/:id: only your own business
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        if (Number(req.params.id) !== req.tenantId) { res.status(404).json({ message: 'Tenant not found' }); return; }
        const tenant = await prisma.tenant.findUnique({ where: { id: req.tenantId } });
        res.json(tenant);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// PUT /tenants/:id and /tenants/me: update your own business
router.put(['/me', '/:id'], async (req: AuthRequest, res) => {
    try {
        if (req.params.id && Number(req.params.id) !== req.tenantId) { res.status(404).json({ message: 'Tenant not found' }); return; }
        const tenant = await prisma.tenant.update({ where: { id: req.tenantId }, data: pick(req.body, TENANT_FIELDS) });
        res.json(tenant);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /tenants/outlets: add another branch to your business
router.post('/outlets', async (req: AuthRequest, res) => {
    try {
        const { name, code, type, address, contactInfo } = req.body || {};
        if (!name || !code) { res.status(400).json({ message: 'name and code are required' }); return; }
        const outlet = await prisma.outlet.create({ data: { tenantId: req.tenantId!, name, code, type: type || 'store', address: address || {}, contactInfo: contactInfo || {} } });
        res.status(201).json(outlet);
    } catch (err: any) {
        if (err.code === 'P2002') { res.status(409).json({ message: 'An outlet with this code already exists' }); return; }
        res.status(500).json({ message: err.message });
    }
});

// PUT /tenants/outlets/:id: rename a branch or switch it off
router.put('/outlets/:id', async (req: AuthRequest, res) => {
    try {
        const data: any = {};
        if (typeof req.body?.name === 'string' && req.body.name.trim()) data.name = req.body.name.trim();
        if (['store', 'warehouse', 'godown', 'office'].includes(req.body?.type)) data.type = req.body.type;
        if (['active', 'inactive'].includes(req.body?.status)) data.status = req.body.status;
        if (req.body?.address && typeof req.body.address === 'object') data.address = req.body.address;
        if (data.status === 'inactive' && req.defaultOutletId === Number(req.params.id)) {
            res.status(400).json({ message: "Your main branch can't be switched off" }); return;
        }
        const r = await prisma.outlet.updateMany({ where: { id: Number(req.params.id), tenantId: req.tenantId }, data });
        if (r.count === 0) { res.status(404).json({ message: 'Branch not found' }); return; }
        res.json(await prisma.outlet.findUnique({ where: { id: Number(req.params.id) } }));
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
});

export default router;
