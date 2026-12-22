import { Router } from 'express';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { WEBHOOK_EVENTS, validateWebhookUrl, sendTestEvent } from '../services/webhooks';

const router = Router();
router.use(authMiddleware);

// Keys and webhooks can only be managed by a signed-in person, never by an API key.
router.use((req: AuthRequest, res, next) => {
    if ((req as any).viaApiKey) { res.status(403).json({ message: 'Sign in to manage API keys and webhooks' }); return; }
    next();
});

export const hashKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

// ─── API keys ─────────────────────────────────────────────
router.get('/api-keys', async (req: AuthRequest, res) => {
    const keys = await prisma.apiKey.findMany({
        where: { userId: req.userId, revokedAt: null },
        select: { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
    });
    res.json(keys);
});

router.post('/api-keys', async (req: AuthRequest, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!name) { res.status(400).json({ message: 'Give the key a name' }); return; }
    const count = await prisma.apiKey.count({ where: { userId: req.userId, revokedAt: null } });
    if (count >= 10) { res.status(400).json({ message: 'You can have up to 10 keys. Revoke one first.' }); return; }
    const key = `okb_live_${crypto.randomBytes(24).toString('base64url')}`;
    const created = await prisma.apiKey.create({
        data: { userId: req.userId!, name, prefix: key.slice(0, 13), keyHash: hashKey(key) },
        select: { id: true, name: true, prefix: true, createdAt: true },
    });
    // The full key is returned only this once.
    res.status(201).json({ ...created, key });
});

router.delete('/api-keys/:id', async (req: AuthRequest, res) => {
    const r = await prisma.apiKey.updateMany({ where: { id: Number(req.params.id), userId: req.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (r.count === 0) { res.status(404).json({ message: 'Key not found' }); return; }
    res.json({ revoked: true });
});

// ─── Webhooks ─────────────────────────────────────────────
const cleanEvents = (raw: unknown): string[] =>
    Array.isArray(raw) ? [...new Set(raw.map(String).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e)))] : [];

router.get('/webhooks/events', (_req, res) => { res.json(WEBHOOK_EVENTS); });

router.get('/webhooks', async (req: AuthRequest, res) => {
    const hooks = await prisma.webhook.findMany({
        where: { userId: req.userId },
        select: { id: true, url: true, events: true, active: true, lastStatus: true, lastError: true, lastDeliveredAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
    });
    res.json(hooks);
});

router.post('/webhooks', async (req: AuthRequest, res) => {
    const url = String(req.body?.url || '').trim();
    const events = cleanEvents(req.body?.events);
    const bad = await validateWebhookUrl(url);
    if (bad) { res.status(400).json({ message: bad }); return; }
    if (events.length === 0) { res.status(400).json({ message: 'Choose at least one event' }); return; }
    const count = await prisma.webhook.count({ where: { userId: req.userId } });
    if (count >= 10) { res.status(400).json({ message: 'You can have up to 10 webhooks' }); return; }
    const secret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
    const hook = await prisma.webhook.create({
        data: { userId: req.userId!, url, events, secret },
        select: { id: true, url: true, events: true, active: true, createdAt: true },
    });
    // The signing secret is returned only this once.
    res.status(201).json({ ...hook, secret });
});

router.put('/webhooks/:id', async (req: AuthRequest, res) => {
    const data: any = {};
    if (req.body?.url !== undefined) {
        const bad = await validateWebhookUrl(String(req.body.url));
        if (bad) { res.status(400).json({ message: bad }); return; }
        data.url = String(req.body.url).trim();
    }
    if (req.body?.events !== undefined) {
        data.events = cleanEvents(req.body.events);
        if (data.events.length === 0) { res.status(400).json({ message: 'Choose at least one event' }); return; }
    }
    if (typeof req.body?.active === 'boolean') data.active = req.body.active;
    const r = await prisma.webhook.updateMany({ where: { id: Number(req.params.id), userId: req.userId }, data });
    if (r.count === 0) { res.status(404).json({ message: 'Webhook not found' }); return; }
    res.json({ updated: true });
});

router.delete('/webhooks/:id', async (req: AuthRequest, res) => {
    const r = await prisma.webhook.deleteMany({ where: { id: Number(req.params.id), userId: req.userId } });
    if (r.count === 0) { res.status(404).json({ message: 'Webhook not found' }); return; }
    res.json({ deleted: true });
});

router.post('/webhooks/:id/test', async (req: AuthRequest, res) => {
    const hook = await prisma.webhook.findFirst({ where: { id: Number(req.params.id), userId: req.userId }, select: { id: true, url: true, secret: true } });
    if (!hook) { res.status(404).json({ message: 'Webhook not found' }); return; }
    const result = await sendTestEvent(hook);
    res.json({ delivered: !result.error, ...result });
});

export default router;
