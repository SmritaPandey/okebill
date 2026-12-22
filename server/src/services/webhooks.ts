import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import prisma from '../lib/prisma';

/** Events that OkeBill can send to a webhook. */
export const WEBHOOK_EVENTS = [
    'invoice.created',
    'invoice.sent',
    'invoice.paid',
    'payment.received',
    'client.created',
    'proposal.accepted',
] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

const allowPrivate = () => process.env.NODE_ENV !== 'production' && process.env.WEBHOOKS_ALLOW_PRIVATE !== 'false';

function isPrivateAddress(ip: string): boolean {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

/**
 * Checks that a webhook address is a public https URL, so the server can't be
 * used to reach its own private network. Test mode also allows http and local
 * addresses.
 */
export async function validateWebhookUrl(raw: string): Promise<string | null> {
    let u: URL;
    try { u = new URL(raw); } catch { return 'Enter a full web address, starting with https://'; }
    if (u.username || u.password) return 'The address must not contain a user name or password';
    if (allowPrivate()) {
        if (!['https:', 'http:'].includes(u.protocol)) return 'The address must start with https://';
        return null;
    }
    if (u.protocol !== 'https:') return 'The address must start with https://';
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return 'Use a public address';
    try {
        const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
        if (addrs.length === 0 || addrs.some(isPrivateAddress)) return 'Use a public address';
    } catch {
        return 'That address could not be found';
    }
    return null;
}

export function signPayload(secret: string, body: string, timestamp: number): string {
    return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

async function deliver(hook: { id: number; url: string; secret: string }, event: string, data: unknown, attempt = 1): Promise<{ status: number | null; error?: string }> {
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id: `evt_${crypto.randomBytes(12).toString('hex')}`, event, createdAt: new Date().toISOString(), data });
    let status: number | null = null;
    let error: string | undefined;
    try {
        const bad = await validateWebhookUrl(hook.url);
        if (bad) throw new Error(bad);
        const resp = await fetch(hook.url, {
            method: 'POST',
            redirect: 'manual',
            signal: AbortSignal.timeout(10000),
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'OkeBill-Webhooks/1.0',
                'X-OkeBill-Event': event,
                'X-OkeBill-Timestamp': String(timestamp),
                'X-OkeBill-Signature': `sha256=${signPayload(hook.secret, body, timestamp)}`,
            },
            body,
        });
        status = resp.status;
        if (!resp.ok) error = `Responded with ${resp.status}`;
    } catch (e: any) {
        error = e?.name === 'TimeoutError' ? 'Timed out after 10 seconds' : (e?.message || 'Delivery failed');
    }
    await prisma.webhook.update({
        where: { id: hook.id },
        data: { lastStatus: status, lastError: error ?? null, lastDeliveredAt: new Date() },
    }).catch(() => undefined);
    // Retry server errors and network failures twice, after 30 s and 5 min.
    if (error && attempt < 3 && (status === null || status >= 500 || status === 429)) {
        const delay = attempt === 1 ? 30000 : 300000;
        setTimeout(() => { deliver(hook, event, data, attempt + 1).catch(() => undefined); }, delay).unref?.();
    }
    return { status, error };
}

/** Sends an event to every active webhook of the account that listens for it. Never throws. */
export function emitWebhook(userId: number | undefined, event: WebhookEvent, data: unknown): void {
    if (!userId || process.env.VITEST) return;
    (async () => {
        const hooks = await prisma.webhook.findMany({ where: { userId, active: true }, select: { id: true, url: true, secret: true, events: true } });
        for (const h of hooks) {
            const events = Array.isArray(h.events) ? (h.events as string[]) : [];
            if (events.includes(event) || events.includes('*')) await deliver(h, event, data);
        }
    })().catch((e) => console.error('Webhook emit failed:', e?.message));
}

/** Sends a single test event to one webhook and returns the result. */
export async function sendTestEvent(hook: { id: number; url: string; secret: string }) {
    return deliver(hook, 'test.ping', { message: 'This is a test event from OkeBill.' }, 3);
}
