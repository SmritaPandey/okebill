import { Router } from 'express';
import prisma from '../lib/prisma';
import { emitWebhook } from '../services/webhooks';
import { nextDocNumber } from '../lib/numbering';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { pick } from '../lib/tenant';

const router = Router();

const PROPOSAL_FIELDS = ['clientId', 'title', 'items', 'total', 'validUntil', 'notes'];
const newToken = () => crypto.randomBytes(24).toString('base64url');

// ─── Public routes (no sign-in): the client opens the shared link ───
// Only an unguessable token gives access, never the numeric id.
const publicLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });

function publicView(p: any) {
    return {
        id: p.id,
        title: p.title,
        status: p.status,
        items: p.items,
        total: p.total,
        validUntil: p.validUntil,
        notes: p.notes,
        createdAt: p.createdAt,
        signedAt: p.signedAt,
        signerName: p.signerName,
        client: p.client ? { name: p.client.name } : null,
        company: p.user ? { name: p.user.companyName, gstin: p.user.gstin } : null,
    };
}

router.get('/public/:token', publicLimiter, async (req, res) => {
    try {
        const proposal = await prisma.proposal.findUnique({
            where: { publicToken: String(req.params.token) },
            include: { client: true, user: { select: { companyName: true, gstin: true } } },
        });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        res.json(publicView(proposal));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

router.post('/public/:token/accept', publicLimiter, async (req, res) => {
    try {
        const { signerName, signature } = req.body || {};
        const name = String(signerName || '').trim();
        const sig = String(signature || '');
        if (name.length < 2 || name.length > 120) { res.status(400).json({ message: 'Please type your full name' }); return; }
        if (!sig.startsWith('data:image/png;base64,') || sig.length > 500_000) { res.status(400).json({ message: 'Please draw your signature' }); return; }
        const proposal = await prisma.proposal.findUnique({ where: { publicToken: String(req.params.token) } });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        if (proposal.status === 'accepted') { res.status(409).json({ message: 'This proposal has already been signed' }); return; }
        if (!['sent', 'viewed'].includes(proposal.status)) { res.status(400).json({ message: 'This proposal is not open for signing' }); return; }
        if (proposal.validUntil && proposal.validUntil < new Date()) { res.status(400).json({ message: 'This proposal has expired' }); return; }
        const updated = await prisma.proposal.update({
            where: { id: proposal.id },
            data: { status: 'accepted', signedAt: new Date(), signerName: name, signatureImage: sig, signerIp: req.ip || null },
            include: { client: true, user: { select: { companyName: true, gstin: true } } },
        });
        await prisma.notification.create({
            data: { userId: proposal.userId, title: 'Proposal signed', message: `${name} signed "${proposal.title}"`, type: 'proposal' } as any,
        }).catch(() => undefined);
        emitWebhook(proposal.userId, 'proposal.accepted', { id: updated.id, title: updated.title, clientId: updated.clientId, clientName: updated.client?.name ?? null, signerName: name, signedAt: updated.signedAt });
        res.json(publicView(updated));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

router.post('/public/:token/decline', publicLimiter, async (req, res) => {
    try {
        const proposal = await prisma.proposal.findUnique({ where: { publicToken: String(req.params.token) } });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        if (!['sent', 'viewed'].includes(proposal.status)) { res.status(400).json({ message: 'This proposal is not open' }); return; }
        const updated = await prisma.proposal.update({ where: { id: proposal.id }, data: { status: 'rejected' }, include: { client: true, user: { select: { companyName: true, gstin: true } } } });
        res.json(publicView(updated));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// ─── Everything below needs sign-in and only touches your own proposals ───
router.use(authMiddleware);

// GET /proposals
router.get('/', async (req: AuthRequest, res) => {
    try {
        const { clientId, status, limit = '50', offset = '0' } = req.query;
        const where: any = { userId: req.userId };
        if (clientId) where.clientId = Number(clientId);
        if (status) where.status = String(status);
        const [proposals, total] = await Promise.all([
            prisma.proposal.findMany({ where, take: Number(limit), skip: Number(offset), orderBy: { createdAt: 'desc' }, include: { client: true } }),
            prisma.proposal.count({ where }),
        ]);
        res.json({ proposals, total });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// GET /proposals/:id
router.get('/:id', async (req: AuthRequest, res) => {
    try {
        const proposal = await prisma.proposal.findFirst({ where: { id: Number(req.params.id), userId: req.userId }, include: { client: true } });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        res.json(proposal);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /proposals
router.post('/', async (req: AuthRequest, res) => {
    try {
        const data: any = pick(req.body, PROPOSAL_FIELDS);
        const client = await prisma.client.findFirst({ where: { id: Number(data.clientId), userId: req.userId }, select: { id: true } });
        if (!client) { res.status(400).json({ message: 'Choose one of your clients' }); return; }
        const proposal = await prisma.proposal.create({ data: { ...data, clientId: client.id, userId: req.userId!, publicToken: newToken() } });
        res.status(201).json(proposal);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// PUT /proposals/:id
router.put('/:id', async (req: AuthRequest, res) => {
    try {
        const data: any = pick(req.body, PROPOSAL_FIELDS);
        if (data.clientId !== undefined) {
            const client = await prisma.client.findFirst({ where: { id: Number(data.clientId), userId: req.userId }, select: { id: true } });
            if (!client) { res.status(400).json({ message: 'Choose one of your clients' }); return; }
            data.clientId = client.id;
        }
        const result = await prisma.proposal.updateMany({ where: { id: Number(req.params.id), userId: req.userId, status: { not: 'accepted' } }, data });
        if (result.count === 0) { res.status(404).json({ message: 'Proposal not found or already signed' }); return; }
        res.json(await prisma.proposal.findUnique({ where: { id: Number(req.params.id) }, include: { client: true } }));
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// PATCH /proposals/:id/status
router.patch('/:id/status', async (req: AuthRequest, res) => {
    try {
        const status = String(req.body?.status || '');
        if (!['draft', 'sent', 'viewed', 'accepted', 'rejected', 'expired'].includes(status)) { res.status(400).json({ message: 'Invalid status' }); return; }
        const existing = await prisma.proposal.findFirst({ where: { id: Number(req.params.id), userId: req.userId } });
        if (!existing) { res.status(404).json({ message: 'Proposal not found' }); return; }
        const proposal = await prisma.proposal.update({
            where: { id: existing.id },
            data: { status, publicToken: existing.publicToken || (status === 'sent' ? newToken() : undefined) },
        });
        res.json(proposal);
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// POST /proposals/:id/share: returns the client's private signing link token
router.post('/:id/share', async (req: AuthRequest, res) => {
    try {
        const existing = await prisma.proposal.findFirst({ where: { id: Number(req.params.id), userId: req.userId } });
        if (!existing) { res.status(404).json({ message: 'Proposal not found' }); return; }
        let token = existing.publicToken;
        if (!token) {
            token = newToken();
            await prisma.proposal.update({ where: { id: existing.id }, data: { publicToken: token } });
        }
        res.json({ token, path: `/p/${token}` });
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// DELETE /proposals/:id
router.delete('/:id', async (req: AuthRequest, res) => {
    try {
        const proposal = await prisma.proposal.findFirst({ where: { id: Number(req.params.id), userId: req.userId } });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        if (proposal.status === 'draft') {
            await prisma.proposal.delete({ where: { id: Number(req.params.id) } });
        } else {
            await prisma.proposal.update({ where: { id: Number(req.params.id) }, data: { status: 'rejected' } });
        }
        res.status(204).send();
    } catch (err: any) { res.status(500).json({ message: err.message }); }
});

// ─── POST /proposals/:id/convert-to-invoice ─────────────────
// One-click conversion of a quotation/proposal into a tax invoice
router.post('/:id/convert-to-invoice', async (req: AuthRequest, res) => {
    try {
        const proposal = await prisma.proposal.findFirst({
            where: { id: Number(req.params.id), userId: req.userId },
            include: { client: true },
        });
        if (!proposal) { res.status(404).json({ message: 'Proposal not found' }); return; }
        if (proposal.status === 'rejected') {
            res.status(400).json({ message: 'Cannot convert a rejected proposal' }); return;
        }

        // Create a contract from the proposal
        const contract = await prisma.contract.create({
            data: {
                userId: req.userId!,
                clientId: proposal.clientId,
                proposalId: proposal.id,
                title: proposal.title,
                status: 'active',
                value: Number(proposal.total),
                startDate: new Date(),
            },
        });

        // Auto-generate invoice number
        const invoiceNumber = await nextDocNumber('invoice', req.userId!, 'INV');

        // Parse proposal items
        const items = Array.isArray(proposal.items) ? proposal.items : [];
        const subtotal = Number(proposal.total);
        const taxRate = req.body.taxRate || 18; // Default 18% GST
        const taxAmount = subtotal * (taxRate / 100);
        const total = subtotal + taxAmount;

        // Create invoice
        const invoice = await prisma.invoice.create({
            data: {
                userId: req.userId!,
                clientId: proposal.clientId,
                contractId: contract.id,
                invoiceNumber,
                items: items as any,
                subtotal,
                taxAmount,
                total,
                dueDate: new Date(Date.now() + 30 * 86400000), // 30 days
                issueDate: new Date(),
                notes: `Generated from proposal: ${proposal.title}`,
                status: 'draft',
            },
            include: { client: true },
        });

        // Mark proposal as accepted
        await prisma.proposal.update({
            where: { id: proposal.id },
            data: { status: 'accepted' },
        });

        res.status(201).json({
            invoice,
            contract,
            message: `Proposal converted to invoice ${invoiceNumber}`,
        });
    } catch (err: any) {
        if (err.code === 'P2002') {
            res.status(409).json({ message: 'Invoice number conflict. Please try again.' });
            return;
        }
        res.status(500).json({ message: err.message });
    }
});

export default router;
