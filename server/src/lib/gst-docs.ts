/**
 * Builds the government JSON for an invoice:
 *  - e-invoice (IRP schema INV-01, version 1.1)
 *  - e-way bill (NIC e-way bill fields)
 *
 * The same payloads go to a GSP's API, or into a file the user uploads on the
 * free government portals (einvoice1.gst.gov.in bulk upload, and
 * ewaybillgst.gov.in "Generate Bulk").
 */

export interface Party {
    gstin?: string | null;
    name: string;
    address?: string | null;
    place?: string | null;
    pincode?: string | number | null;
    stateCode?: string | number | null;
}

export interface Transport {
    transportMode?: string | number | null; // road | rail | air | ship | 1-4
    vehicleNo?: string | null;
    distanceKm?: number | string | null;
    transporterId?: string | null;
    transporterName?: string | null;
    transDocNo?: string | null;
    transDocDate?: string | Date | null;
}

export interface Line {
    description: string;
    hsnCode: string;
    isService: boolean;
    quantity: number;
    unit: string;
    unitPrice: number;
    taxable: number;
    rate: number;
    cgst: number;
    sgst: number;
    igst: number;
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function fmtDate(d: Date | string): string {
    const x = new Date(d);
    return `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}/${x.getFullYear()}`;
}

/** First 6-digit Indian PIN code in a piece of text. */
export function pincodeFrom(text?: string | null): string | null {
    const m = /\b([1-9]\d{5})\b/.exec(String(text || ''));
    return m ? m[1] : null;
}

export function stateOf(p: Party): string | null {
    if (p.stateCode && /^\d{1,2}$/.test(String(p.stateCode))) return String(p.stateCode).padStart(2, '0');
    if (p.gstin && /^\d{2}/.test(p.gstin)) return p.gstin.slice(0, 2);
    return null;
}

const MODES: Record<string, string> = { road: '1', rail: '2', air: '3', ship: '4', '1': '1', '2': '2', '3': '3', '4': '4' };

/** Unit codes the government systems accept (UQC); anything else is sent as OTH. */
const UQC = new Set(['BAG', 'BAL', 'BDL', 'BKL', 'BOU', 'BOX', 'BTL', 'BUN', 'CAN', 'CBM', 'CCM', 'CMS', 'CTN', 'DOZ', 'DRM', 'GGK', 'GMS', 'GRS', 'GYD', 'KGS', 'KLR', 'KME', 'LTR', 'MLT', 'MTR', 'MTS', 'NOS', 'OTH', 'PAC', 'PCS', 'PRS', 'QTL', 'ROL', 'SET', 'SQF', 'SQM', 'SQY', 'TBS', 'TGM', 'THD', 'TON', 'TUB', 'UGS', 'UNT', 'YDS']);
const UNIT_ALIASES: Record<string, string> = { PC: 'PCS', PIECE: 'PCS', PIECES: 'PCS', KG: 'KGS', KGS: 'KGS', L: 'LTR', LITRE: 'LTR', M: 'MTR', BAGS: 'BAG', BOXES: 'BOX', HRS: 'OTH', HR: 'OTH', HOUR: 'OTH', HOURS: 'OTH' };
export function uqc(unit?: string | null): string {
    const u = String(unit || 'NOS').trim().toUpperCase();
    const a = UNIT_ALIASES[u] || u;
    return UQC.has(a) ? a : 'OTH';
}

/** Splits an invoice's stored items into lines with their tax. */
export function invoiceLines(invoice: { items: any; subtotal: any; taxAmount: any; supplyType?: string | null }): Line[] {
    const items: any[] = Array.isArray(invoice.items) ? invoice.items : [];
    const inter = invoice.supplyType === 'inter';
    const subtotal = Number(invoice.subtotal) || 0;
    const fallbackRate = subtotal ? Math.round((Number(invoice.taxAmount) / subtotal) * 100) : 0;
    return items.map((it) => {
        const quantity = Number(it.quantity ?? it.qty ?? 1) || 1;
        const unitPrice = Number(it.unitPrice ?? it.price ?? it.rate ?? 0) || 0;
        const taxable = r2(Number(it.amount ?? quantity * unitPrice));
        const rate = Number(it.gstRate ?? it.taxRate ?? fallbackRate) || 0;
        const tax = r2((taxable * rate) / 100);
        const hsn = String(it.hsnCode ?? it.hsn_code ?? it.hsn ?? '').replace(/\D/g, '');
        return {
            description: String(it.description || it.name || 'Item').slice(0, 300),
            hsnCode: hsn,
            isService: hsn.startsWith('99') || Boolean(it.isService),
            quantity,
            unit: uqc(it.unit),
            unitPrice: r2(unitPrice),
            taxable,
            rate,
            cgst: inter ? 0 : r2(tax / 2),
            sgst: inter ? 0 : r2(tax / 2),
            igst: inter ? tax : 0,
        };
    });
}

function partyProblems(label: string, p: Party, needGstin: boolean): string[] {
    const out: string[] = [];
    if (needGstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(String(p.gstin || ''))) out.push(`${label} GSTIN is missing or not valid`);
    if (!p.address || String(p.address).trim().length < 3) out.push(`${label} address is missing`);
    if (!pincodeOf(p)) out.push(`${label} PIN code is missing`);
    if (!stateOf(p)) out.push(`${label} state is missing`);
    return out;
}

function pincodeOf(p: Party): string | null {
    if (p.pincode && /^[1-9]\d{5}$/.test(String(p.pincode))) return String(p.pincode);
    return pincodeFrom(p.address);
}

function placeOf(p: Party): string {
    if (p.place) return String(p.place).slice(0, 50);
    const parts = String(p.address || '').split(',').map((s) => s.trim()).filter(Boolean);
    const guess = parts.reverse().find((s) => !/\d{6}/.test(s) && s.length >= 3);
    return (guess || 'NA').slice(0, 50);
}

export interface Built<T> { payload: T; problems: string[] }

/** IRP e-invoice JSON (schema version 1.1) for one invoice. */
export function buildEInvoice(
    invoice: { invoiceNumber: string; issueDate: Date | string; items: any; subtotal: any; taxAmount: any; total: any; supplyType?: string | null; placeOfSupply?: string | null; invoiceType?: string | null },
    seller: Party,
    buyer: Party,
): Built<any> {
    const lines = invoiceLines(invoice);
    const problems = [...partyProblems('Your', seller, true), ...partyProblems("The client's", buyer, true)];
    if (lines.length === 0) problems.push('The invoice has no items');
    lines.forEach((l, i) => { if (l.hsnCode.length < 4) problems.push(`Item ${i + 1} needs an HSN or SAC code`); });
    const sum = (k: keyof Line) => r2(lines.reduce((s, l) => s + Number(l[k]), 0));
    const pos = (invoice.placeOfSupply && /^\d{2}$/.test(invoice.placeOfSupply)) ? invoice.placeOfSupply : (stateOf(buyer) || '96');
    const docType = invoice.invoiceType === 'credit_note' ? 'CRN' : invoice.invoiceType === 'debit_note' ? 'DBN' : 'INV';
    const assVal = sum('taxable');
    const totInv = r2(assVal + sum('cgst') + sum('sgst') + sum('igst'));
    const payload = {
        Version: '1.1',
        TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
        DocDtls: { Typ: docType, No: String(invoice.invoiceNumber).slice(0, 16), Dt: fmtDate(invoice.issueDate) },
        SellerDtls: {
            Gstin: seller.gstin, LglNm: String(seller.name).slice(0, 100),
            Addr1: String(seller.address || '').slice(0, 100), Loc: placeOf(seller),
            Pin: Number(pincodeOf(seller)) || 0, Stcd: stateOf(seller),
        },
        BuyerDtls: {
            Gstin: buyer.gstin, LglNm: String(buyer.name).slice(0, 100), Pos: pos,
            Addr1: String(buyer.address || '').slice(0, 100), Loc: placeOf(buyer),
            Pin: Number(pincodeOf(buyer)) || 0, Stcd: stateOf(buyer),
        },
        ItemList: lines.map((l, i) => ({
            SlNo: String(i + 1), PrdDesc: l.description, IsServc: l.isService ? 'Y' : 'N', HsnCd: l.hsnCode,
            Qty: l.quantity, Unit: l.unit, UnitPrice: l.unitPrice, TotAmt: l.taxable, Discount: 0,
            AssAmt: l.taxable, GstRt: l.rate, IgstAmt: l.igst, CgstAmt: l.cgst, SgstAmt: l.sgst,
            CesRt: 0, CesAmt: 0, CesNonAdvlAmt: 0, StateCesRt: 0, StateCesAmt: 0, StateCesNonAdvlAmt: 0, OthChrg: 0,
            TotItemVal: r2(l.taxable + l.cgst + l.sgst + l.igst),
        })),
        ValDtls: {
            AssVal: assVal, CgstVal: sum('cgst'), SgstVal: sum('sgst'), IgstVal: sum('igst'),
            CesVal: 0, StCesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: 0, TotInvVal: totInv,
        },
    };
    if (Math.abs(totInv - Number(invoice.total)) > 1) problems.push('Item totals do not add up to the invoice total');
    return { payload, problems };
}

/** NIC e-way bill fields (as the GSP API takes them) for one invoice. */
export function buildEWayBill(
    invoice: { invoiceNumber: string; issueDate: Date | string; items: any; subtotal: any; taxAmount: any; total: any; supplyType?: string | null },
    from: Party,
    to: Party,
    transport: Transport,
): Built<any> {
    const lines = invoiceLines(invoice);
    const problems = [...partyProblems('Your', from, true), ...partyProblems("The client's", to, false)];
    if (lines.length === 0) problems.push('The invoice has no items');
    lines.forEach((l, i) => { if (l.hsnCode.length < 4) problems.push(`Item ${i + 1} needs an HSN code`); });
    const mode = MODES[String(transport.transportMode || 'road').toLowerCase()] || '1';
    const distance = Math.max(0, Math.round(Number(transport.distanceKm) || 0));
    if (!distance) problems.push('Add the distance in km');
    const vehicle = String(transport.vehicleNo || '').replace(/[\s-]/g, '').toUpperCase();
    if (mode === '1' && !vehicle && !transport.transporterId) problems.push('Add a vehicle number or a transporter ID');
    const sum = (k: keyof Line) => r2(lines.reduce((s, l) => s + Number(l[k]), 0));
    const payload = {
        supplyType: 'O', subSupplyType: '1', docType: 'INV',
        docNo: String(invoice.invoiceNumber).slice(0, 16), docDate: fmtDate(invoice.issueDate),
        fromGstin: from.gstin, fromTrdName: String(from.name).slice(0, 100),
        fromAddr1: String(from.address || '').slice(0, 120), fromPlace: placeOf(from),
        fromPincode: Number(pincodeOf(from)) || 0, fromStateCode: Number(stateOf(from)) || 0, actFromStateCode: Number(stateOf(from)) || 0,
        toGstin: to.gstin && /^[0-9]{2}[A-Z0-9]{13}$/.test(to.gstin) ? to.gstin : 'URP', toTrdName: String(to.name).slice(0, 100),
        toAddr1: String(to.address || '').slice(0, 120), toPlace: placeOf(to),
        toPincode: Number(pincodeOf(to)) || 0, toStateCode: Number(stateOf(to)) || 0, actToStateCode: Number(stateOf(to)) || 0,
        transactionType: 1,
        totalValue: sum('taxable'), cgstValue: sum('cgst'), sgstValue: sum('sgst'), igstValue: sum('igst'),
        cessValue: 0, cessNonAdvolValue: 0, otherValue: 0,
        totInvValue: r2(sum('taxable') + sum('cgst') + sum('sgst') + sum('igst')),
        transMode: mode, transDistance: String(distance),
        transporterId: transport.transporterId || '', transporterName: transport.transporterName || '',
        transDocNo: transport.transDocNo || '', transDocDate: transport.transDocDate ? fmtDate(transport.transDocDate) : '',
        vehicleNo: vehicle, vehicleType: 'R',
        itemList: lines.map((l) => ({
            productName: l.description.slice(0, 100), productDesc: l.description.slice(0, 100),
            hsnCode: Number(l.hsnCode) || 0, quantity: l.quantity, qtyUnit: l.unit, taxableAmount: l.taxable,
            cgstRate: l.cgst ? l.rate / 2 : 0, sgstRate: l.sgst ? l.rate / 2 : 0, igstRate: l.igst ? l.rate : 0, cessRate: 0, cessNonadvol: 0,
        })),
    };
    return { payload, problems };
}

/**
 * The file the e-way bill portal's "Generate Bulk" option takes. It uses the
 * same data with a few field names of its own (transType, actualFromStateCode).
 */
export function eWayBillBulkFile(userGstin: string, bills: any[]): any {
    return {
        version: '1.0.0621',
        billLists: bills.map((b) => {
            const { transactionType, actFromStateCode, actToStateCode, cessNonAdvolValue, otherValue, itemList, ...rest } = b;
            const main = [...itemList].sort((x: any, y: any) => y.taxableAmount - x.taxableAmount)[0];
            return {
                userGstin, ...rest, transType: transactionType,
                actualFromStateCode: actFromStateCode, actualToStateCode: actToStateCode,
                TotNonAdvolVal: cessNonAdvolValue, OthValue: otherValue,
                mainHsnCode: main?.hsnCode || 0,
                itemList: itemList.map((it: any, i: number) => {
                    const { cessNonadvol, ...item } = it;
                    return { itemNo: i + 1, ...item, cessNonAdvol: cessNonadvol };
                }),
            };
        }),
    };
}
