import crypto from 'crypto';

/**
 * Encrypts small secrets (portal API passwords) for storage, with AES-256-GCM
 * and a key from GSP_CREDENTIALS_KEY. Outside production a fixed test key is
 * used so the feature can be tried; in production the key must be set.
 */
function key(): Buffer {
    const raw = process.env.GSP_CREDENTIALS_KEY;
    if (!raw) {
        if (process.env.NODE_ENV === 'production') throw new Error('GSP_CREDENTIALS_KEY must be set to store portal logins');
        return crypto.createHash('sha256').update('okebill-local-test-key').digest();
    }
    if (raw.length < 32) throw new Error('GSP_CREDENTIALS_KEY must be at least 32 characters');
    return crypto.createHash('sha256').update(raw).digest();
}

export function seal(plain: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

export function open(sealed: string): string {
    const [v, iv, tag, data] = String(sealed).split(':');
    if (v !== 'v1' || !iv || !tag || !data) throw new Error('Stored login is not readable');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
