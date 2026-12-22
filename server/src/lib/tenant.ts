import crypto from 'crypto';
import prisma from './prisma';

/**
 * Every user owns exactly one tenant (their shop/business), with at least one
 * outlet. POS, products, customers, suppliers and inventory are scoped to it.
 * The tenant is created on first use, so existing accounts get one the next
 * time they make a request.
 */
export async function ensureTenantForUser(userId: number): Promise<{ tenantId: number; defaultOutletId: number }> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, tenantId: true, companyName: true, firstName: true },
    });
    if (!user) throw new Error('User not found');

    let tenantId = user.tenantId;
    if (!tenantId) {
        const name = user.companyName || `${user.firstName}'s business` || 'My business';
        const subdomain = `u${user.id}-${crypto.randomBytes(4).toString('hex')}`;
        const created = await prisma.$transaction(async (tx) => {
            const tenant = await tx.tenant.create({
                data: { name, subdomain, industry: 'general', currency: 'INR', timezone: 'Asia/Kolkata' },
            });
            // Only link if nobody linked a tenant in the meantime (parallel requests).
            const linked = await tx.user.updateMany({ where: { id: user.id, tenantId: null }, data: { tenantId: tenant.id } });
            if (linked.count === 0) {
                await tx.tenant.delete({ where: { id: tenant.id } });
                const fresh = await tx.user.findUnique({ where: { id: user.id }, select: { tenantId: true } });
                return fresh!.tenantId!;
            }
            return tenant.id;
        });
        tenantId = created;
    }

    let outlet = await prisma.outlet.findFirst({ where: { tenantId }, orderBy: { id: 'asc' } });
    if (!outlet) {
        outlet = await prisma.outlet.upsert({
            where: { tenantId_code: { tenantId, code: 'MAIN' } },
            update: {},
            create: { tenantId, name: 'Main Store', code: 'MAIN', type: 'store' },
        });
    }
    return { tenantId, defaultOutletId: outlet.id };
}

/** Returns the outlet id if it belongs to the tenant, otherwise null. */
export async function outletOfTenant(tenantId: number, outletId: unknown): Promise<number | null> {
    const id = Number(outletId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const outlet = await prisma.outlet.findFirst({ where: { id, tenantId }, select: { id: true } });
    return outlet ? outlet.id : null;
}

/** Copy only the listed keys from an untrusted body. */
export function pick<T extends Record<string, any>>(body: T, keys: string[]): Partial<T> {
    const out: Record<string, any> = {};
    if (!body || typeof body !== 'object') return out as Partial<T>;
    for (const k of keys) if (body[k] !== undefined) out[k] = body[k];
    return out as Partial<T>;
}
