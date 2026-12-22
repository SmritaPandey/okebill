import { describe, it, expect } from 'vitest';
import { buildEInvoice, buildEWayBill, eWayBillBulkFile, invoiceLines, pincodeFrom, uqc } from '../../lib/gst-docs';
import { seal, open } from '../../lib/secret-box';

const invoice = {
    invoiceNumber: 'INV-00042', issueDate: new Date(2026, 11, 5), supplyType: 'inter', placeOfSupply: '29',
    items: [{ description: 'Steel sheet', quantity: 100, unitPrice: 600, gstRate: 18, hsnCode: '7208', unit: 'kg' }],
    subtotal: 60000, taxAmount: 10800, total: 70800,
};
const seller = { gstin: '27AAPFU0939F1ZV', name: 'Seller Co', address: '4 FC Road, Shivajinagar, Pune 411005' };
const buyer = { gstin: '29AABCU9603R1ZM', name: 'Buyer Ltd', address: '22 Residency Road, Bengaluru 560025' };

describe('government document files', () => {
    it('finds PIN codes and unit codes', () => {
        expect(pincodeFrom('Pune 411005')).toBe('411005');
        expect(pincodeFrom('no pin')).toBeNull();
        expect(uqc('kg')).toBe('KGS');
        expect(uqc('hours')).toBe('OTH');
    });

    it('splits tax by supply type', () => {
        expect(invoiceLines(invoice)[0]).toMatchObject({ taxable: 60000, igst: 10800, cgst: 0 });
        expect(invoiceLines({ ...invoice, supplyType: 'intra' })[0]).toMatchObject({ igst: 0, cgst: 5400, sgst: 5400 });
    });

    it('builds an e-invoice (INV-01 v1.1)', () => {
        const { payload, problems } = buildEInvoice(invoice, seller, buyer);
        expect(problems).toEqual([]);
        expect(payload).toMatchObject({
            Version: '1.1',
            DocDtls: { Typ: 'INV', No: 'INV-00042', Dt: '05/12/2026' },
            SellerDtls: { Gstin: '27AAPFU0939F1ZV', Pin: 411005, Stcd: '27', Loc: 'Shivajinagar' },
            BuyerDtls: { Pos: '29', Pin: 560025, Stcd: '29' },
            ValDtls: { AssVal: 60000, IgstVal: 10800, TotInvVal: 70800 },
        });
        expect(payload.ItemList[0]).toMatchObject({ HsnCd: '7208', IsServc: 'N', Unit: 'KGS', GstRt: 18 });
    });

    it('lists what is missing instead of sending a bad file', () => {
        const { problems } = buildEInvoice({ ...invoice, items: [{ description: 'x', quantity: 1, unitPrice: 10 }] }, { ...seller, address: '' }, { ...buyer, gstin: '' });
        expect(problems.join(' | ')).toMatch(/Your address/);
        expect(problems.join(' | ')).toMatch(/client's GSTIN/);
        expect(problems.join(' | ')).toMatch(/HSN/);
    });

    it('builds an e-way bill and the bulk upload file', () => {
        expect(buildEWayBill(invoice, seller, buyer, {}).problems).toEqual(expect.arrayContaining(['Add the distance in km']));
        const { payload, problems } = buildEWayBill(invoice, seller, buyer, { transportMode: 'road', vehicleNo: 'mh 12 ab 1234', distanceKm: 840 });
        expect(problems).toEqual([]);
        expect(payload).toMatchObject({ fromPincode: 411005, toStateCode: 29, transMode: '1', vehicleNo: 'MH12AB1234', transDistance: '840', igstValue: 10800 });
        const file = eWayBillBulkFile('27AAPFU0939F1ZV', [payload]);
        expect(file.billLists[0]).toMatchObject({ userGstin: '27AAPFU0939F1ZV', transType: 1, actualFromStateCode: 27, mainHsnCode: 7208 });
        expect(file.billLists[0].itemList[0].itemNo).toBe(1);
    });

    it('sends unregistered buyers as URP', () => {
        expect(buildEWayBill(invoice, seller, { ...buyer, gstin: null, stateCode: '29' }, { distanceKm: 5, vehicleNo: 'KA01AA0001' }).payload.toGstin).toBe('URP');
    });
});

describe('stored portal passwords', () => {
    it('round-trips and does not keep the plain text', () => {
        const sealed = seal('portal-pass');
        expect(sealed).not.toContain('portal-pass');
        expect(open(sealed)).toBe('portal-pass');
        expect(seal('portal-pass')).not.toBe(sealed);
    });
});
