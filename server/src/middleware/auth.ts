import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { ensureTenantForUser } from '../lib/tenant';

/** Parts of the API that an API key may use. Everything else needs a signed-in person. */
const API_KEY_PATHS = ['/clients', '/invoices', '/payments', '/proposals', '/products', '/customers',
    '/credit-notes', '/recurring-invoices', '/expenses', '/dashboard', '/analytics', '/suppliers', '/purchases'];

async function authenticateApiKey(token: string, req: AuthRequest, res: Response, next: NextFunction) {
    try {
        const base = req.baseUrl || '';
        if (!API_KEY_PATHS.some((p) => base === p || base.startsWith(p + '/'))) {
            res.status(403).json({ message: 'API keys cannot use this part of OkeBill', code: 'API_KEY_FORBIDDEN' });
            return;
        }
        const keyHash = crypto.createHash('sha256').update(token).digest('hex');
        const key = await prisma.apiKey.findUnique({
            where: { keyHash },
            select: { id: true, revokedAt: true, user: { select: { id: true, email: true } } },
        });
        if (!key || key.revokedAt || !key.user) {
            res.status(401).json({ message: 'Invalid API key', code: 'AUTH_INVALID' });
            return;
        }
        req.userId = key.user.id;
        req.userEmail = key.user.email;
        req.userRole = 'user'; // an API key never carries admin rights
        (req as any).viaApiKey = true;
        prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
        next();
    } catch {
        res.status(401).json({ message: 'Authentication failed', code: 'AUTH_UNKNOWN' });
    }
}

/**
 * JWT signing secret. In production a missing JWT_SECRET would let anyone forge
 * tokens with the public fallback, so refuse to run instead.
 */
export function jwtSecret(): string {
    const s = process.env.JWT_SECRET;
    if (s) return s;
    if (process.env.NODE_ENV === 'production') {
        throw new Error('JWT_SECRET must be set in production');
    }
    return 'dev-secret';
}

export interface AuthRequest extends Request {
    userId?: number;
    userEmail?: string;
    userRole?: string;
    tenantId?: number;
    defaultOutletId?: number;
}

export function authMiddleware(req: AuthRequest, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({ message: 'Authentication required', code: 'AUTH_MISSING' });
        return;
    }

    const token = authHeader.split(' ')[1];
    if (!token || token === 'null' || token === 'undefined') {
        res.status(401).json({ message: 'Invalid authentication token', code: 'AUTH_INVALID' });
        return;
    }

    if (token.startsWith('okb_')) {
        void authenticateApiKey(token, req, res, next);
        return;
    }

    try {
        const decoded = jwt.verify(token, jwtSecret()) as any;
        req.userId = decoded.userId;
        req.userEmail = decoded.email;
        req.userRole = decoded.role;
        next();
    } catch (err: any) {
        if (err.name === 'TokenExpiredError') {
            res.status(401).json({ message: 'Session expired. Please log in again.', code: 'AUTH_EXPIRED' });
        } else if (err.name === 'JsonWebTokenError') {
            res.status(401).json({ message: 'Invalid token. Please log in again.', code: 'AUTH_MALFORMED' });
        } else {
            res.status(401).json({ message: 'Authentication failed', code: 'AUTH_UNKNOWN' });
        }
    }
}

/**
 * Middleware that requires the authenticated user to have an 'admin' role.
 * Must be used AFTER authMiddleware.
 */
export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
    if (req.userRole !== 'admin') {
        res.status(403).json({ message: 'Admin access required', code: 'FORBIDDEN' });
        return;
    }
    next();
}

/**
 * Attaches the signed-in user's own tenant (shop) to the request.
 * Must be used AFTER authMiddleware. Routes must use req.tenantId and never a
 * tenantId sent by the browser.
 */
export async function tenantMiddleware(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
        if (!req.userId) { res.status(401).json({ message: 'Authentication required', code: 'AUTH_MISSING' }); return; }
        const { tenantId, defaultOutletId } = await ensureTenantForUser(req.userId);
        req.tenantId = tenantId;
        req.defaultOutletId = defaultOutletId;
        next();
    } catch (err: any) {
        res.status(500).json({ message: 'Could not load your business', code: 'TENANT_ERROR' });
    }
}
