import prisma from '../lib/prisma';
import { emitWebhook } from './webhooks';
import { nextDocNumber } from '../lib/numbering';
import { computeInvoiceTotals, webhookInvoice } from '../routes/invoices';

/** Moves a date forward by one billing period. */
export function advanceDate(d: Date, frequency: string): Date {
    const n = new Date(d);
    switch (frequency) {
        case 'weekly': n.setDate(n.getDate() + 7); break;
        case 'quarterly': n.setMonth(n.getMonth() + 3); break;
        case 'half-yearly': n.setMonth(n.getMonth() + 6); break;
        case 'yearly': n.setFullYear(n.getFullYear() + 1); break;
        default: n.setMonth(n.getMonth() + 1);
    }
    return n;
}

/**
 * Creates one invoice from a recurring template if it is due, then moves the
 * template to its next date. Safe to call from several servers at once: the
 * template is claimed by moving its nextDate before the invoice is created.
 */
export async function generateFromTemplate(templateId: number, now = new Date(), force = false) {
    const t = await prisma.recurringInvoice.findUnique({ where: { id: templateId } });
    if (!t || !t.active) return null;
    if (!force && t.nextDate > now) return null;
    if (t.endDate && t.nextDate > t.endDate) {
        await prisma.recurringInvoice.update({ where: { id: t.id }, data: { active: false } });
        return null;
    }
    const client = await prisma.client.findFirst({ where: { id: t.clientId, userId: t.userId }, select: { id: true } });
    if (!client) return null;

    const next = advanceDate(t.nextDate, t.frequency);
    const claimed = await prisma.recurringInvoice.updateMany({
        where: { id: t.id, nextDate: t.nextDate, active: true },
        data: { nextDate: next, lastGeneratedAt: now, active: t.endDate ? next <= t.endDate : true },
    });
    if (claimed.count === 0) return null; // another run already took this period

    const issueDate = force ? now : t.nextDate;
    const items = Array.isArray(t.templateItems) ? (t.templateItems as any[]) : [];
    const totals = computeInvoiceTotals(items, { taxRate: Number(t.taxRate), subtotal: Number(t.subtotal), total: Number(t.total) });
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const invoiceNumber = await nextDocNumber('invoice', t.userId, 'INV');
            const created = await prisma.invoice.create({
                data: {
                    userId: t.userId,
                    clientId: t.clientId,
                    invoiceNumber,
                    invoiceType: 'tax_invoice',
                    items: items as any,
                    subtotal: totals.subtotal,
                    taxAmount: totals.taxAmount,
                    total: totals.total,
                    issueDate,
                    dueDate: new Date(issueDate.getTime() + (t.paymentTermsDays || 30) * 86400000),
                    notes: t.notes || `Recurring ${t.frequency} invoice`,
                    status: 'pending',
                },
                include: { client: true },
            });
            emitWebhook(t.userId, 'invoice.created', webhookInvoice(created));
            return created;
        } catch (err: any) {
            if (err.code !== 'P2002') throw err; // number taken in parallel: try the next one
        }
    }
    return null;
}

/** Generates every invoice that is due now, catching up missed periods. */
export async function runDueRecurringInvoices(now = new Date()): Promise<number> {
    let created = 0;
    for (let round = 0; round < 24; round++) {
        const due = await prisma.recurringInvoice.findMany({ where: { active: true, nextDate: { lte: now } }, select: { id: true }, take: 200 });
        if (due.length === 0) break;
        let madeThisRound = 0;
        for (const d of due) {
            try {
                if (await generateFromTemplate(d.id, now)) { created++; madeThisRound++; }
            } catch (err) {
                console.error('Recurring invoice failed for template', d.id, err);
            }
        }
        if (madeThisRound === 0) break;
    }
    return created;
}

let timer: NodeJS.Timeout | null = null;
export function startRecurringScheduler(intervalMs = 15 * 60 * 1000) {
    if (timer || process.env.VITEST || process.env.DISABLE_RECURRING_SCHEDULER === 'true') return;
    const tick = () => runDueRecurringInvoices().then((n) => { if (n) console.log(`🔁 Generated ${n} recurring invoice(s)`); }).catch((e) => console.error('Recurring scheduler error', e));
    setTimeout(tick, 10_000);
    timer = setInterval(tick, intervalMs);
}
