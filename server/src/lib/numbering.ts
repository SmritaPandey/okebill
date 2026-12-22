import prisma from './prisma';

type NumberedModel = 'invoice' | 'deliveryChallan' | 'stockTransfer' | 'creditNote';
const FIELD: Record<NumberedModel, string> = {
    invoice: 'invoiceNumber',
    deliveryChallan: 'challanNumber',
    stockTransfer: 'transferNumber',
    creditNote: 'creditNoteNumber',
};

/**
 * Next document number for this user, e.g. INV-00007. Numbers are unique per
 * user (not across all OkeBill accounts) and keep counting up after deletes.
 */
export async function nextDocNumber(model: NumberedModel, userId: number, prefix: string): Promise<string> {
    const field = FIELD[model];
    const rows: any[] = await (prisma as any)[model].findMany({
        where: { userId, [field]: { startsWith: `${prefix}-` } },
        select: { [field]: true },
    });
    let max = 0;
    for (const r of rows) {
        const n = parseInt(String(r[field]).slice(prefix.length + 1), 10);
        if (!isNaN(n) && n > max) max = n;
    }
    return `${prefix}-${String(max + 1).padStart(5, '0')}`;
}
