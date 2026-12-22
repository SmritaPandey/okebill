import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
export interface MoveLine { productId: number; quantity: number }

/** Takes stock out of one branch, oldest batches first. Throws if there isn't enough. */
export async function takeStock(tx: Tx, tenantId: number, outletId: number, lines: MoveLine[]): Promise<number[]> {
    const costs: number[] = [];
    for (const line of lines) {
        let left = line.quantity;
        const rows = await tx.inventory.findMany({ where: { tenantId, outletId, productId: line.productId }, orderBy: { createdAt: 'asc' } });
        const have = rows.reduce((s, r) => s + Number(r.quantity), 0);
        if (have < left) throw Object.assign(new Error(`Not enough stock for product ${line.productId}: ${have} available, ${left} needed`), { status: 400 });
        let costTotal = 0;
        for (const r of rows) {
            if (left <= 0) break;
            const take = Math.min(Number(r.quantity), left);
            if (take <= 0) continue;
            await tx.inventory.update({ where: { id: r.id }, data: { quantity: { decrement: take } } });
            costTotal += take * Number(r.costPrice || 0);
            left -= take;
        }
        costs.push(line.quantity > 0 ? costTotal / line.quantity : 0);
    }
    return costs;
}

/** Puts stock into a branch, on its batch-less row (made if needed). */
export async function putStock(tx: Tx, tenantId: number, outletId: number, lines: MoveLine[], costs: (number | undefined)[] = []): Promise<void> {
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const row = await tx.inventory.findFirst({ where: { tenantId, outletId, productId: line.productId, batchNumber: null } });
        if (row) {
            await tx.inventory.update({ where: { id: row.id }, data: { quantity: { increment: line.quantity } } });
        } else {
            await tx.inventory.create({
                data: { tenantId, outletId, productId: line.productId, quantity: line.quantity, costPrice: costs[i] ?? null } as any,
            });
        }
    }
}
