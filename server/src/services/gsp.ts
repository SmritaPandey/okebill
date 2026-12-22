import crypto from 'crypto';
/**
 * GST Suvidha Provider (GSP) Service
 * 
 * E-Invoice (IRP) and E-Way Bill (NIC) through a GSP, and the GSTR-1 file.
 * See the GSP Client section for setup.
 */

// ─── Types ────────────────────────────────────────────────
export interface EInvoiceResponse {
    success: boolean;
    irn?: string;
    ackNo?: string;
    ackDate?: string;
    signedInvoice?: string;
    qrCode?: string;
    error?: string;
    errorCode?: string;
}

export interface EWayBillResponse {
    success: boolean;
    ewayBillNo?: string;
    ewayBillDate?: string;
    validUpto?: string;
    error?: string;
}

// ─── GSP Client ───────────────────────────────────────────
// Talks to the government e-invoice (IRP) and e-way bill systems through
// Sandbox by Quicko (sandbox.co.in), a developer API that routes calls via a
// licensed GSP. The platform keys are OkeBill's own (server env). Each
// business signs in with its own portal API username and password, created
// on the e-invoice and e-way bill portals under "For GSP".
//
//   SANDBOX_API_KEY, SANDBOX_API_SECRET   platform keys from the Sandbox console
//   SANDBOX_API_HOST                       defaults to https://api.sandbox.co.in
//                                          (use the test host with test keys)
//
// Without keys, nothing is sent: outside production sample numbers are
// returned so the screens can be tried, and in production a clear error.

export interface PortalLogin { username: string; password: string; gstin: string }
type Kind = 'einv' | 'ewb';

const NEED_LOGIN = (what: string) => `Add your ${what} API username and password in Settings > GST first.`;
const NOT_CONNECTED = 'Automatic e-invoices and e-way bills are not switched on yet. You can download the file and upload it on the government portal for free.';

class GspService {
    private host = (process.env.SANDBOX_API_HOST || 'https://api.sandbox.co.in').replace(/\/$/, '');
    private platformToken: { value: string; until: number } | null = null;
    private portalTokens = new Map<string, { value: string; until: number }>();

    isConfigured(): boolean {
        return Boolean(process.env.SANDBOX_API_KEY && process.env.SANDBOX_API_SECRET);
    }

    getProvider(): string {
        return this.isConfigured() ? 'sandbox' : 'none';
    }

    /** Test IRNs/e-way bills are only ever made outside production. */
    private mockAllowed(): boolean {
        return process.env.NODE_ENV !== 'production';
    }

    private async call(path: string, method: string, headers: Record<string, string>, body?: any): Promise<{ status: number; json: any }> {
        const resp = await fetch(`${this.host}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': String(process.env.SANDBOX_API_KEY), 'x-api-version': '1.0.0', ...headers },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(30000),
        });
        const text = await resp.text();
        let json: any;
        try { json = JSON.parse(text); } catch { json = { message: text.slice(0, 300) }; }
        return { status: resp.status, json };
    }

    private async platform(): Promise<string> {
        if (this.platformToken && this.platformToken.until > Date.now()) return this.platformToken.value;
        const { status, json } = await this.call('/authenticate', 'POST', { 'x-api-secret': String(process.env.SANDBOX_API_SECRET) });
        const token = json?.data?.access_token || json?.access_token;
        if (status >= 400 || !token) throw new Error(`GSP sign-in failed: ${json?.message || status}`);
        this.platformToken = { value: token, until: Date.now() + 20 * 3600 * 1000 };
        return token;
    }

    /** Signs the business in to the IRP or e-way bill system; tokens are kept for 5 h 45 min. */
    private async portal(kind: Kind, login: PortalLogin, force = false): Promise<string> {
        const key = `${kind}:${login.gstin}:${login.username}:${crypto.createHash('sha256').update(login.password).digest('hex').slice(0, 16)}`;
        const cached = this.portalTokens.get(key);
        if (!force && cached && cached.until > Date.now()) return cached.value;
        const path = kind === 'einv' ? '/gst/compliance/e-invoice/tax-payer/authenticate?force=true' : '/gst/compliance/e-way-bill/tax-payer/authenticate';
        const { status, json } = await this.call(path, 'POST', { authorization: await this.platform() }, { username: login.username, password: login.password, gstin: login.gstin });
        const token = json?.data?.access_token || json?.data?.data?.access_token || json?.access_token || json?.data?.AuthToken;
        if (status >= 400 || !token) throw new Error(this.errorText(json) || 'The portal did not accept the API username and password');
        this.portalTokens.set(key, { value: token, until: Date.now() + (5 * 60 + 45) * 60 * 1000 });
        return token;
    }

    private errorText(json: any): string {
        const d = json?.data ?? json;
        const errs = d?.error ?? d?.ErrorDetails ?? d?.errors;
        if (Array.isArray(errs) && errs.length) return errs.map((e: any) => `${e.ErrorCode || e.error_cd || e.code || ''} ${e.ErrorMessage || e.message || ''}`.trim()).join('; ');
        if (errs && typeof errs === 'object') return [errs.error_cd || errs.errorCodes, errs.message].filter(Boolean).join(' ');
        return String(json?.message || d?.message || '');
    }

    /** Runs a portal call, signing in again once if the token has expired. */
    private async withPortal(kind: Kind, login: PortalLogin, run: (token: string) => Promise<{ status: number; json: any }>) {
        let r = await run(await this.portal(kind, login));
        if (r.status === 401 || /token|auth/i.test(this.errorText(r.json)) && r.status >= 400) {
            r = await run(await this.portal(kind, login, true));
        }
        return r;
    }

    // ─── E-Invoice (IRP) ─────────────────────────────────
    async generateEInvoice(login: PortalLogin | null, payload: any): Promise<EInvoiceResponse> {
        if (this.isConfigured() && !login) return { success: false, error: NEED_LOGIN('e-invoice'), errorCode: 'PORTAL_LOGIN_MISSING' };
        if (!this.isConfigured() || !login) {
            if (!this.mockAllowed()) return { success: false, error: NOT_CONNECTED, errorCode: 'GSP_NOT_CONFIGURED' };
            const irn = `TEST${Date.now().toString(16).toUpperCase()}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
            return { success: true, irn, ackNo: `TEST${Date.now()}`, ackDate: new Date().toISOString(), test: true } as any;
        }
        try {
            const r = await this.withPortal('einv', login, (t) => this.call('/gst/compliance/e-invoice/tax-payer/invoice', 'POST', { authorization: t }, payload));
            const d = r.json?.data?.data ?? r.json?.data ?? {};
            if (d.Irn) {
                return { success: true, irn: d.Irn, ackNo: String(d.AckNo ?? ''), ackDate: d.AckDt, signedInvoice: d.SignedInvoice, qrCode: d.SignedQRCode };
            }
            return { success: false, error: this.errorText(r.json) || 'The e-invoice system did not return an IRN', errorCode: String(r.status) };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    async cancelEInvoice(login: PortalLogin | null, irn: string, reason: string, remark: string): Promise<{ success: boolean; error?: string }> {
        if (this.isConfigured() && !login) return { success: false, error: NEED_LOGIN('portal') };
        if (!this.isConfigured() || !login) return this.mockAllowed() ? { success: true } : { success: false, error: NOT_CONNECTED };
        try {
            const r = await this.withPortal('einv', login, (t) => this.call(`/gst/compliance/e-invoice/tax-payer/invoice/${encodeURIComponent(irn)}/cancel`, 'POST', { authorization: t }, { Irn: irn, CnlRsn: reason, CnlRem: remark }));
            const d = r.json?.data?.data ?? r.json?.data ?? {};
            return d.Irn || d.CancelDate ? { success: true } : { success: false, error: this.errorText(r.json) || 'The cancellation was not accepted' };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    // ─── E-Way Bill (NIC) ────────────────────────────────
    async generateEWayBill(login: PortalLogin | null, payload: any): Promise<EWayBillResponse> {
        if (this.isConfigured() && !login) return { success: false, error: NEED_LOGIN('e-way bill') };
        if (!this.isConfigured() || !login) {
            if (!this.mockAllowed()) return { success: false, error: NOT_CONNECTED };
            const now = new Date();
            return { success: true, ewayBillNo: `TEST${String(Math.floor(1e11 + Math.random() * 9e11))}`, ewayBillDate: now.toISOString(), validUpto: new Date(now.getTime() + 86400000).toISOString(), test: true } as any;
        }
        try {
            const r = await this.withPortal('ewb', login, (t) => this.call('/gst/compliance/e-way-bill/consignor/bill', 'POST', { authorization: t }, payload));
            const d = r.json?.data?.data ?? r.json?.data ?? {};
            if (d.ewayBillNo) return { success: true, ewayBillNo: String(d.ewayBillNo), ewayBillDate: d.ewayBillDate, validUpto: d.validUpto };
            return { success: false, error: this.errorText(r.json) || 'The e-way bill system did not return a number' };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    async cancelEWayBill(login: PortalLogin | null, ewbNo: string, reason: number, remark: string): Promise<{ success: boolean; error?: string }> {
        if (this.isConfigured() && !login) return { success: false, error: NEED_LOGIN('portal') };
        if (!this.isConfigured() || !login) return this.mockAllowed() ? { success: true } : { success: false, error: NOT_CONNECTED };
        try {
            const r = await this.withPortal('ewb', login, (t) => this.call(`/gst/compliance/e-way-bill/consignor/bill/${encodeURIComponent(ewbNo)}/cancel`, 'POST', { authorization: t }, { ewbNo: Number(ewbNo), cancelRsnCode: reason, cancelRmrk: remark }));
            const d = r.json?.data?.data ?? r.json?.data ?? {};
            return d.ewayBillNo || d.cancelDate ? { success: true } : { success: false, error: this.errorText(r.json) || 'The cancellation was not accepted' };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    async updateEWayBillVehicle(login: PortalLogin | null, ewbNo: string, update: { vehicleNo: string; transMode: string; fromPlace: string; fromState: number; reasonCode: string; reasonRem: string }): Promise<{ success: boolean; error?: string }> {
        if (this.isConfigured() && !login) return { success: false, error: NEED_LOGIN('portal') };
        if (!this.isConfigured() || !login) return this.mockAllowed() ? { success: true } : { success: false, error: NOT_CONNECTED };
        try {
            const r = await this.withPortal('ewb', login, (t) => this.call(`/gst/compliance/e-way-bill/consignor/bill/${encodeURIComponent(ewbNo)}/vehicle`, 'PUT', { authorization: t }, { ewbNo: Number(ewbNo), ...update }));
            const d = r.json?.data?.data ?? r.json?.data ?? {};
            return d.vehUpdDate || d.validUpto ? { success: true } : { success: false, error: this.errorText(r.json) || 'The vehicle update was not accepted' };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    // ─── GSTR-1 Export ───────────────────────────────────
    async exportGstr1Data(invoices: any[], period: string): Promise<{ success: boolean; data?: any; error?: string }> {
        // Generate GSTR-1 JSON format locally (no API needed)
        const b2b: any[] = [];
        const b2cs: any[] = [];

        invoices.forEach(inv => {
            const items = Array.isArray(inv.items) ? inv.items : [];
            const invData = {
                inum: inv.invoiceNumber,
                idt: new Date(inv.issueDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }),
                val: Number(inv.total),
                pos: inv.placeOfSupply || '',
                rchrg: 'N',
                inv_typ: 'R',
                itms: items.map((item: any) => ({
                    num: 1,
                    itm_det: {
                        txval: item.quantity * item.unitPrice,
                        rt: inv.supplyType === 'inter'
                            ? (Number(inv.taxAmount) / Number(inv.subtotal)) * 100
                            : (Number(inv.taxAmount) / Number(inv.subtotal)) * 100,
                        camt: inv.supplyType === 'inter' ? 0 : Number(inv.taxAmount) / 2,
                        samt: inv.supplyType === 'inter' ? 0 : Number(inv.taxAmount) / 2,
                        iamt: inv.supplyType === 'inter' ? Number(inv.taxAmount) : 0,
                    },
                })),
            };

            if (inv.client?.gstin) {
                // B2B invoice
                const existingSupplier = b2b.find(b => b.ctin === inv.client.gstin);
                if (existingSupplier) {
                    existingSupplier.inv.push(invData);
                } else {
                    b2b.push({ ctin: inv.client.gstin, inv: [invData] });
                }
            } else {
                // B2CS (unregistered)
                b2cs.push({
                    pos: inv.placeOfSupply || '',
                    typ: 'OE',
                    txval: Number(inv.subtotal),
                    camt: inv.supplyType === 'inter' ? 0 : Number(inv.taxAmount) / 2,
                    samt: inv.supplyType === 'inter' ? 0 : Number(inv.taxAmount) / 2,
                    iamt: inv.supplyType === 'inter' ? Number(inv.taxAmount) : 0,
                    rt: Number(inv.subtotal) > 0
                        ? (Number(inv.taxAmount) / Number(inv.subtotal)) * 100
                        : 0,
                });
            }
        });

        return {
            success: true,
            data: {
                gstin: '',  // Will be filled from user settings
                fp: period, // e.g. '032026' for March 2026
                b2b,
                b2cs,
            },
        };
    }
}

// Singleton
export const gspService = new GspService();
