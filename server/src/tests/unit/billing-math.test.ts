import { describe, it, expect } from 'vitest';
import { computeInvoiceTotals } from '../../routes/invoices';
import { advanceDate } from '../../services/recurring';

describe('computeInvoiceTotals', () => {
    it('applies the invoice GST rate to the line items', () => {
        expect(computeInvoiceTotals([{ quantity: 2, unitPrice: 100 }], { taxRate: 18 })).toEqual({ subtotal: 200, taxAmount: 36, total: 236 });
    });
    it('uses each item\'s own GST rate when given', () => {
        const r = computeInvoiceTotals([{ quantity: 1, unitPrice: 100, gstRate: 5 }, { quantity: 1, unitPrice: 100, gstRate: 28 }], { taxRate: 18 });
        expect(r).toEqual({ subtotal: 200, taxAmount: 33, total: 233 });
    });
    it('ignores totals sent by the browser when items have prices', () => {
        expect(computeInvoiceTotals([{ quantity: 1, unitPrice: 1000 }], { taxRate: 18, subtotal: 1, taxAmount: 1, total: 1 }).total).toBe(1180);
    });
    it('falls back to sent figures for items without prices', () => {
        expect(computeInvoiceTotals([{ description: 'x' }], { subtotal: 100, taxAmount: 18, total: 118 })).toEqual({ subtotal: 100, taxAmount: 18, total: 118 });
    });
});

describe('advanceDate', () => {
    it('moves monthly, quarterly and yearly', () => {
        const d = new Date('2026-01-15T00:00:00Z');
        expect(advanceDate(d, 'monthly').toISOString().slice(0, 10)).toBe('2026-02-15');
        expect(advanceDate(d, 'quarterly').toISOString().slice(0, 10)).toBe('2026-04-15');
        expect(advanceDate(d, 'yearly').toISOString().slice(0, 10)).toBe('2027-01-15');
        expect(advanceDate(d, 'weekly').toISOString().slice(0, 10)).toBe('2026-01-22');
    });
});
