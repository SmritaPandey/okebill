import { Router, Request } from 'express';
import prisma from '../lib/prisma';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { gspService, PortalLogin } from '../services/gsp';
import { buildEInvoice, buildEWayBill, eWayBillBulkFile, Party, Transport } from '../lib/gst-docs';
import { seal as sealSecret, open as openSecret } from '../lib/secret-box';

const router = Router();
// GST verification is public — no auth required

// GSTIN format: 2-digit state code + 10-char PAN + 1-char entity + Z + 1 check digit
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

// Validate GSTIN checksum (Luhn-like algorithm per GST specification)
function validateGstinChecksum(gstin: string): boolean {
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let sum = 0;
    for (let i = 0; i < 14; i++) {
        const idx = chars.indexOf(gstin[i]);
        let factor = (i % 2 === 0) ? idx : idx * 2;
        const quotient = Math.floor(factor / 36);
        const remainder = factor % 36;
        sum += quotient + remainder;
    }
    const checkDigit = chars[(36 - (sum % 36)) % 36];
    return gstin[14] === checkDigit;
}

const INDIAN_STATES: Record<string, string> = {
    '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab',
    '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
    '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
    '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
    '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram',
    '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam',
    '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha',
    '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
    '25': 'Daman & Diu', '26': 'Dadra & Nagar Haveli', '27': 'Maharashtra',
    '28': 'Andhra Pradesh', '29': 'Karnataka', '30': 'Goa',
    '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
    '34': 'Puducherry', '35': 'Andaman & Nicobar', '36': 'Telangana',
    '37': 'Andhra Pradesh (New)', '38': 'Ladakh',
};

// ─── GET /gst/verify/:gstin ─────────────────────────────────
// Validates GSTIN format + checksum, then fetches details from the
// real GST portal API (same endpoint that services.gst.gov.in uses 
// internally for taxpayer search).
router.get('/verify/:gstin', async (req: Request, res) => {
    try {
        const gstin = String(req.params.gstin || '').toUpperCase().trim();

        // Step 1: Format validation
        if (!gstin || gstin.length !== 15) {
            res.status(400).json({ valid: false, message: 'GSTIN must be exactly 15 characters' });
            return;
        }
        if (!GSTIN_REGEX.test(gstin)) {
            res.status(400).json({ valid: false, message: 'Invalid GSTIN format. Expected format: 22AAAAA0000A1Z5' });
            return;
        }

        // Step 2: Checksum validation
        if (!validateGstinChecksum(gstin)) {
            res.status(400).json({ valid: false, message: 'GSTIN checksum validation failed — this is not a valid GSTIN' });
            return;
        }

        // Step 3: Real API lookup — Master India GST API
        const stateCode = gstin.substring(0, 2);
        const stateName = INDIAN_STATES[stateCode] || 'Unknown';

        const masterIndiaApiKey = process.env.MASTER_INDIA_API_KEY;

        if (masterIndiaApiKey) {
            try {
                const apiResponse = await fetch(
                    `https://commonapi.mastersindia.co/commonapis/searchgstin?gstin=${gstin}`,
                    {
                        headers: {
                            'Accept': 'application/json',
                            'Authorization': `Bearer ${masterIndiaApiKey}`,
                            'User-Agent': 'OkeBill/1.0',
                        },
                        signal: AbortSignal.timeout(10000),
                    }
                );

                if (apiResponse.ok) {
                    const apiData = await apiResponse.json() as any;
                    const d = apiData?.data || apiData?.result || apiData;
                    if (d && (d.lgnm || d.legalName || d.tradeNam || d.tradeName)) {
                        const address = d.pradr?.addr
                            ? [d.pradr.addr.bno, d.pradr.addr.flno, d.pradr.addr.bnm, d.pradr.addr.st,
                            d.pradr.addr.loc, d.pradr.addr.dst, d.pradr.addr.stcd, d.pradr.addr.pncd]
                                .filter(Boolean).join(', ')
                            : d.address || '';

                        res.json({
                            valid: true,
                            gstin,
                            legalName: d.lgnm || d.legalName || '',
                            tradeName: d.tradeNam || d.tradeName || '',
                            address,
                            stateCode,
                            stateName,
                            status: d.sts || d.status || 'Active',
                            registrationType: d.dty || d.registrationType || '',
                            constitutionOfBusiness: d.ctb || d.constitutionOfBusiness || '',
                            pan: gstin.substring(2, 12),
                            source: 'master_india',
                        });
                        return;
                    }
                }
            } catch (apiErr) {
                console.warn('Master India GST API error:', apiErr);
                // Fall through to derived data
            }
        } else {
            // No API key configured — try free public endpoint as best-effort
            try {
                const altResponse = await fetch(
                    `https://commonapi.mastersindia.co/commonapis/searchgstin?gstin=${gstin}`,
                    {
                        headers: {
                            'Accept': 'application/json',
                            'User-Agent': 'OkeBill/1.0',
                        },
                        signal: AbortSignal.timeout(8000),
                    }
                );

                const altData = altResponse.ok ? await altResponse.json() as any : null;
                const d = altData?.data || altData?.result;
                if (d && (d.lgnm || d.legalName)) {
                    res.json({
                        valid: true,
                        gstin,
                        legalName: d.lgnm || d.legalName || '',
                        tradeName: d.tradeNam || d.tradeName || '',
                        address: [d.pradr?.addr?.bno, d.pradr?.addr?.st, d.pradr?.addr?.loc,
                        d.pradr?.addr?.dst, d.pradr?.addr?.stcd, d.pradr?.addr?.pncd]
                            .filter(Boolean).join(', ') || d.address || '',
                        stateCode,
                        stateName,
                        status: d.sts || d.status || 'Active',
                        registrationType: d.dty || d.registrationType || '',
                        constitutionOfBusiness: d.ctb || d.constitutionOfBusiness || '',
                        source: 'api_public',
                    });
                    return;
                }
            } catch {
                // Fall through to derived data
            }
        }

        // Step 5: Ultimate fallback — return derived data from GSTIN itself
        // PAN is embedded in positions 2-11 of GSTIN
        const pan = gstin.substring(2, 12);
        const entityType = gstin[12];
        const entityTypes: Record<string, string> = {
            '1': 'Primary', '2': 'Secondary', '3': 'Third',
            '4': 'Fourth', '5': 'Fifth', '6': 'Sixth',
            '7': 'Seventh', '8': 'Eighth', '9': 'Ninth',
        };

        res.json({
            valid: true,
            gstin,
            legalName: '',
            tradeName: '',
            address: '',
            stateCode,
            stateName,
            pan,
            entityNumber: entityTypes[entityType] || entityType,
            status: 'Format Valid — API unavailable for live verification',
            registrationType: '',
            constitutionOfBusiness: '',
            source: 'derived',
            message: 'GSTIN format and checksum are valid. Live API lookup was unavailable — enter company details manually.',
        });
    } catch (err: any) {
        res.status(500).json({ valid: false, message: err.message });
    }
});

// ═══════════════════════════════════════════════════════════
// E-INVOICE AND E-WAY BILL (Authenticated)
//
// Two ways, both built from the same payload (lib/gst-docs.ts):
//  - automatic, through the GSP, with the business's own portal API login
//  - a JSON file the business uploads for free on the government portals
// ═══════════════════════════════════════════════════════════

const CRED_CATEGORY = 'gsp_credentials';

async function loadDocContext(userId: number, invoiceId: number) {
    const [invoice, user, general] = await Promise.all([
        prisma.invoice.findFirst({ where: { id: invoiceId, userId }, include: { client: true } }),
        prisma.user.findUnique({ where: { id: userId } }),
        prisma.userSettings.findUnique({ where: { userId_category: { userId, category: 'general' } } }),
    ]);
    if (!invoice || !user) return null;
    const g: any = general?.settings || {};
    const seller: Party = {
        gstin: (g.gstin || user.gstin || '').toUpperCase() || null,
        name: g.companyName || user.companyName || `${user.firstName} ${user.lastName}`.trim(),
        address: g.companyAddress || null,
        pincode: g.companyPincode || null,
    };
    const buyer: Party = {
        gstin: invoice.client.gstin ? invoice.client.gstin.toUpperCase() : null,
        name: invoice.client.name,
        address: invoice.client.address || null,
        stateCode: invoice.client.stateCode || invoice.placeOfSupply || null,
    };
    return { invoice, user, seller, buyer };
}

function transportFrom(src: any, invoice: any): Transport {
    return {
        transportMode: src.transportMode || invoice.transportMode || 'road',
        vehicleNo: src.vehicleNo ?? invoice.vehicleNumber ?? '',
        distanceKm: src.distanceKm ?? invoice.distanceKm ?? null,
        transporterId: src.transporterGstin ?? src.transporterId ?? invoice.transporterGstin ?? '',
        transporterName: src.transporterName ?? invoice.transporterName ?? '',
        transDocNo: src.transDocNo || '',
        transDocDate: src.transDocDate || null,
    };
}

/** The business's portal API login for e-invoice or e-way bill, if saved. */
async function portalLogin(userId: number, kind: 'einv' | 'ewb', gstin: string | null | undefined): Promise<PortalLogin | null> {
    const row = await prisma.userSettings.findUnique({ where: { userId_category: { userId, category: CRED_CATEGORY } } });
    const c: any = (row?.settings as any)?.[kind];
    if (!c?.username || !c?.password || !gstin) return null;
    try {
        return { username: c.username, password: openSecret(c.password), gstin };
    } catch {
        return null;
    }
}

function sendProblems(res: any, problems: string[]) {
    res.status(400).json({ success: false, message: 'Some details are missing for this document', problems });
}

// GET /gst/credentials — which portal logins are saved (passwords are never returned)
router.get('/credentials', authMiddleware, async (req: AuthRequest, res) => {
    const row = await prisma.userSettings.findUnique({ where: { userId_category: { userId: req.userId!, category: CRED_CATEGORY } } });
    const s: any = row?.settings || {};
    res.json({
        eInvoice: s.einv?.username ? { username: s.einv.username, savedAt: s.einv.savedAt } : null,
        eWayBill: s.ewb?.username ? { username: s.ewb.username, savedAt: s.ewb.savedAt } : null,
        gspConnected: gspService.isConfigured(),
    });
});

// PUT /gst/credentials — save or remove a portal API login
// body: { kind: 'einv' | 'ewb', username, password } ; empty username removes it
router.put('/credentials', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const kind = req.body?.kind;
        if (kind !== 'einv' && kind !== 'ewb') { res.status(400).json({ message: 'kind must be einv or ewb' }); return; }
        const username = String(req.body?.username || '').trim();
        const password = String(req.body?.password || '');
        const row = await prisma.userSettings.findUnique({ where: { userId_category: { userId: req.userId!, category: CRED_CATEGORY } } });
        const settings: any = { ...((row?.settings as any) || {}) };
        if (!username) {
            delete settings[kind];
        } else {
            if (username.length > 100) { res.status(400).json({ message: 'Username is too long' }); return; }
            if (!password && !settings[kind]?.password) { res.status(400).json({ message: 'Enter the API password' }); return; }
            if (password.length > 200) { res.status(400).json({ message: 'Password is too long' }); return; }
            settings[kind] = {
                username,
                password: password ? sealSecret(password) : settings[kind].password,
                savedAt: new Date().toISOString(),
            };
        }
        await prisma.userSettings.upsert({
            where: { userId_category: { userId: req.userId!, category: CRED_CATEGORY } },
            create: { userId: req.userId!, category: CRED_CATEGORY, settings },
            update: { settings },
        });
        res.json({ success: true, saved: Boolean(username) });
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /gst/e-invoice/:invoiceId/json — file for the IRP's free bulk upload
router.get('/e-invoice/:invoiceId/json', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const ctx = await loadDocContext(req.userId!, Number(req.params.invoiceId));
        if (!ctx) { res.status(404).json({ message: 'Invoice not found' }); return; }
        const { payload, problems } = buildEInvoice(ctx.invoice, ctx.seller, ctx.buyer);
        if (problems.length) { sendProblems(res, problems); return; }
        res.setHeader('Content-Disposition', `attachment; filename="e-invoice-${String(ctx.invoice.invoiceNumber).replace(/[^\w.-]/g, '_')}.json"`);
        res.json([payload]);
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /gst/eway-bill/:invoiceId/json?distanceKm=&vehicleNo=&transportMode= — file for the portal's "Generate Bulk"
router.get('/eway-bill/:invoiceId/json', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const ctx = await loadDocContext(req.userId!, Number(req.params.invoiceId));
        if (!ctx) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (req.query.fromPincode) ctx.seller.pincode = String(req.query.fromPincode);
        if (req.query.toPincode) ctx.buyer.pincode = String(req.query.toPincode);
        const { payload, problems } = buildEWayBill(ctx.invoice, ctx.seller, ctx.buyer, transportFrom(req.query, ctx.invoice));
        if (problems.length) { sendProblems(res, problems); return; }
        res.setHeader('Content-Disposition', `attachment; filename="e-way-bill-${String(ctx.invoice.invoiceNumber).replace(/[^\w.-]/g, '_')}.json"`);
        res.json(eWayBillBulkFile(String(ctx.seller.gstin), [payload]));
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /gst/e-invoice/generate — get an IRN through the GSP
router.post('/e-invoice/generate', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const ctx = await loadDocContext(req.userId!, Number(req.body?.invoiceId));
        if (!ctx) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (ctx.invoice.irn) { res.status(400).json({ success: false, error: 'This invoice already has an IRN' }); return; }
        const { payload, problems } = buildEInvoice(ctx.invoice, ctx.seller, ctx.buyer);
        if (problems.length) { sendProblems(res, problems); return; }

        const login = await portalLogin(req.userId!, 'einv', ctx.seller.gstin);
        const result = await gspService.generateEInvoice(login, payload);
        if (result.success) {
            await prisma.invoice.update({
                where: { id: ctx.invoice.id },
                data: {
                    irn: result.irn,
                    eInvoiceData: {
                        ackNo: result.ackNo,
                        ackDate: result.ackDate,
                        qrCode: result.qrCode,
                        signedInvoice: result.signedInvoice,
                        test: Boolean((result as any).test),
                        generatedAt: new Date().toISOString(),
                    },
                },
            });
        }
        res.status(result.success ? 200 : 502).json(result);
    } catch (err: any) {
        console.error('E-Invoice generation error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /gst/e-invoice/cancel — cancel an IRN (allowed within 24 hours by the IRP)
router.post('/e-invoice/cancel', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const { invoiceId, reason, remark } = req.body || {};
        const ctx = await loadDocContext(req.userId!, Number(invoiceId));
        if (!ctx) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (!ctx.invoice.irn) { res.status(400).json({ message: 'No IRN found on this invoice' }); return; }

        const login = await portalLogin(req.userId!, 'einv', ctx.seller.gstin);
        const result = await gspService.cancelEInvoice(login, ctx.invoice.irn, String(reason || '1'), String(remark || 'Cancelled').slice(0, 100));
        if (result.success) {
            await prisma.invoice.update({ where: { id: ctx.invoice.id }, data: { status: 'cancelled' } });
        }
        res.status(result.success ? 200 : 502).json(result);
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /gst/eway-bill/generate — get an e-way bill number through the GSP
router.post('/eway-bill/generate', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const body = req.body || {};
        const ctx = await loadDocContext(req.userId!, Number(body.invoiceId));
        if (!ctx) { res.status(404).json({ message: 'Invoice not found' }); return; }
        if (ctx.invoice.ewayBillNumber) { res.status(400).json({ success: false, error: 'This invoice already has an e-way bill' }); return; }
        if (body.fromPincode) ctx.seller.pincode = body.fromPincode;
        if (body.toPincode) ctx.buyer.pincode = body.toPincode;
        const transport = transportFrom(body, ctx.invoice);
        const { payload, problems } = buildEWayBill(ctx.invoice, ctx.seller, ctx.buyer, transport);
        if (problems.length) { sendProblems(res, problems); return; }

        const login = await portalLogin(req.userId!, 'ewb', ctx.seller.gstin);
        const result = await gspService.generateEWayBill(login, payload);
        if (result.success) {
            await prisma.invoice.update({
                where: { id: ctx.invoice.id },
                data: {
                    ewayBillNumber: result.ewayBillNo,
                    transportMode: String(transport.transportMode || 'road'),
                    vehicleNumber: payload.vehicleNo || null,
                    transporterName: transport.transporterName || null,
                    transporterGstin: transport.transporterId || null,
                    distanceKm: Number(payload.transDistance) || null,
                },
            });
        }
        res.status(result.success ? 200 : 502).json(result);
    } catch (err: any) {
        console.error('E-Way Bill generation error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

async function ownEWayBill(userId: number, ewbNo: string) {
    return prisma.invoice.findFirst({ where: { userId, ewayBillNumber: ewbNo } });
}

// PUT /gst/eway-bill/:ewbNo/vehicle — change the vehicle (Part-B)
router.put('/eway-bill/:ewbNo/vehicle', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const ewbNo = String(req.params.ewbNo);
        const invoice = await ownEWayBill(req.userId!, ewbNo);
        if (!invoice) { res.status(404).json({ message: 'E-way bill not found' }); return; }
        const { vehicleNo, transportMode, reason, remark, fromPlace } = req.body || {};
        const vehicle = String(vehicleNo || '').replace(/[\s-]/g, '').toUpperCase();
        if (!vehicle) { res.status(400).json({ message: 'Enter the new vehicle number' }); return; }
        const ctx = await loadDocContext(req.userId!, invoice.id);
        const MODES: Record<string, string> = { road: '1', rail: '2', air: '3', ship: '4' };
        const login = await portalLogin(req.userId!, 'ewb', ctx?.seller.gstin);
        const result = await gspService.updateEWayBillVehicle(login, ewbNo, {
            vehicleNo: vehicle,
            transMode: MODES[String(transportMode || 'road')] || '1',
            fromPlace: String(fromPlace || (ctx?.seller.address || '').split(',').slice(-2, -1)[0] || 'NA').trim().slice(0, 50),
            fromState: Number(ctx?.seller.gstin?.slice(0, 2)) || 0,
            reasonCode: String(reason || '4'),
            reasonRem: String(remark || 'Vehicle changed').slice(0, 50),
        });
        if (result.success) {
            await prisma.invoice.update({ where: { id: invoice.id }, data: { vehicleNumber: vehicle } });
        }
        res.status(result.success ? 200 : 502).json(result);
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /gst/eway-bill/:ewbNo/cancel — cancel an e-way bill (allowed within 24 hours)
router.post('/eway-bill/:ewbNo/cancel', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const ewbNo = String(req.params.ewbNo);
        const invoice = await ownEWayBill(req.userId!, ewbNo);
        if (!invoice) { res.status(404).json({ message: 'E-way bill not found' }); return; }
        const { reason, remark } = req.body || {};
        const ctx = await loadDocContext(req.userId!, invoice.id);
        const login = await portalLogin(req.userId!, 'ewb', ctx?.seller.gstin);
        const result = await gspService.cancelEWayBill(login, ewbNo, Number(reason) || 4, String(remark || 'Cancelled').slice(0, 50));
        if (result.success) {
            await prisma.invoice.update({ where: { id: invoice.id }, data: { ewayBillNumber: null } });
        }
        res.status(result.success ? 200 : 502).json(result);
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ═══════════════════════════════════════════════════════════
// GSTR-1 EXPORT (Authenticated)
// ═══════════════════════════════════════════════════════════

// GET /gst/gstr1/export?month=03&year=2026
router.get('/gstr1/export', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const { month, year } = req.query;
        if (!month || !year) { res.status(400).json({ message: 'month and year are required' }); return; }

        const m = Number(String(month));
        const y = Number(String(year));
        const startDate = new Date(y, m - 1, 1);
        const endDate = new Date(y, m, 0, 23, 59, 59);

        const invoices = await prisma.invoice.findMany({
            where: {
                userId: req.userId,
                issueDate: { gte: startDate, lte: endDate },
                status: { in: ['sent', 'pending', 'paid', 'partially_paid', 'overdue'] },
                invoiceType: { notIn: ['proforma', 'estimate'] },
            },
            include: { client: true },
        });

        const period = `${String(m).padStart(2, '0')}${y}`;
        const result = await gspService.exportGstr1Data(invoices, period);

        if (result.success && result.data) {
            const user = await prisma.user.findUnique({ where: { id: req.userId } });
            result.data.gstin = user?.gstin || '';
        }

        res.json(result);
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /gst/gstr3b/export?month=03&year=2026
// Summary for filing GSTR-3B: outward supplies (3.1a), credit/debit notes and
// input tax credit from purchases (4A). Tax is split into IGST for
// inter-state supplies and CGST + SGST (half each) for intra-state supplies.
router.get('/gstr3b/export', authMiddleware, async (req: AuthRequest, res) => {
    try {
        const m = Number(String(req.query.month || ''));
        const y = Number(String(req.query.year || ''));
        if (!m || !y || m < 1 || m > 12) { res.status(400).json({ message: 'month and year are required' }); return; }
        const startDate = new Date(y, m - 1, 1);
        const endDate = new Date(y, m, 0, 23, 59, 59);
        const round = (n: number) => Math.round(n * 100) / 100;
        const split = (rows: { taxAmount: any; supplyType: string | null }[]) => {
            let igst = 0, cgst = 0, sgst = 0;
            for (const r of rows) {
                const t = Number(r.taxAmount) || 0;
                if (r.supplyType === 'inter') igst += t; else { cgst += t / 2; sgst += t / 2; }
            }
            return { igst: round(igst), cgst: round(cgst), sgst: round(sgst) };
        };

        const [invoices, purchases, notes, user] = await Promise.all([
            prisma.invoice.findMany({
                where: { userId: req.userId, invoiceType: { notIn: ['proforma', 'estimate'] }, issueDate: { gte: startDate, lte: endDate }, status: { in: ['sent', 'pending', 'paid', 'partially_paid', 'overdue'] } },
                select: { subtotal: true, taxAmount: true, supplyType: true },
            }),
            prisma.purchaseInvoice.findMany({
                where: { userId: req.userId, invoiceDate: { gte: startDate, lte: endDate }, status: { in: ['received', 'paid'] } },
                select: { subtotal: true, taxAmount: true, supplyType: true, purchaseType: true },
            }),
            prisma.creditNote.findMany({
                where: { userId: req.userId, issueDate: { gte: startDate, lte: endDate }, status: { in: ['issued', 'applied'] } },
                select: { subtotal: true, taxAmount: true, type: true },
            }),
            prisma.user.findUnique({ where: { id: req.userId }, select: { gstin: true } }),
        ]);

        const outward = split(invoices);
        const outwardTaxable = round(invoices.reduce((s, i) => s + Number(i.subtotal), 0));
        const creditNotes = notes.filter((n) => n.type !== 'debit');
        const debitNotes = notes.filter((n) => n.type === 'debit');
        const cnTax = round(creditNotes.reduce((s, n) => s + Number(n.taxAmount), 0));
        const dnTax = round(debitNotes.reduce((s, n) => s + Number(n.taxAmount), 0));
        const buys = purchases.filter((p) => p.purchaseType !== 'purchase_return');
        const returns = purchases.filter((p) => p.purchaseType === 'purchase_return');
        const itc = split(buys);
        const itcReversed = split(returns);
        const outputTax = round(outward.igst + outward.cgst + outward.sgst - cnTax + dnTax);
        const inputTax = round(itc.igst + itc.cgst + itc.sgst - (itcReversed.igst + itcReversed.cgst + itcReversed.sgst));

        res.json({
            success: true,
            data: {
                gstin: user?.gstin || '',
                period: `${String(m).padStart(2, '0')}${y}`,
                '3.1a_outward_taxable_supplies': { taxableValue: outwardTaxable, ...outward, invoiceCount: invoices.length },
                creditNotes: { count: creditNotes.length, tax: cnTax },
                debitNotes: { count: debitNotes.length, tax: dnTax },
                '4A_itc_available': { ...itc, purchaseCount: buys.length },
                '4B_itc_reversed': { ...itcReversed, returnCount: returns.length },
                netTaxPayable: round(Math.max(0, outputTax - inputTax)),
                note: 'Check these figures before filing GSTR-3B on the GST portal. OkeBill prepares the summary; filing is done by you or your CA.',
            },
        });
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /gst/status — Check GSP configuration status
router.get('/status', authMiddleware, async (req: AuthRequest, res) => {
    const row = await prisma.userSettings.findUnique({ where: { userId_category: { userId: req.userId!, category: CRED_CATEGORY } } });
    const s: any = row?.settings || {};
    const connected = gspService.isConfigured();
    res.json({
        gspConfigured: connected,
        provider: connected ? 'Connected to GSP' : process.env.NODE_ENV === 'production' ? 'Download and upload on the portal' : 'Test mode (sample numbers)',
        providerKey: gspService.getProvider(),
        portalLogins: { eInvoice: Boolean(s.einv?.username), eWayBill: Boolean(s.ewb?.username) },
        features: {
            eInvoice: true,
            eWayBill: true,
            jsonDownload: true,
            gstr1Export: true,
            gstinVerification: true,
        },
    });
});

export default router;

