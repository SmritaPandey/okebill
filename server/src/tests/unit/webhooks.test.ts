import { describe, it, expect, afterEach } from 'vitest';
import { validateWebhookUrl, signPayload } from '../../services/webhooks';

describe('webhook addresses on the live site', () => {
    const env = process.env.NODE_ENV;
    afterEach(() => { process.env.NODE_ENV = env; });

    it('refuses private and non-https addresses', async () => {
        process.env.NODE_ENV = 'production';
        expect(await validateWebhookUrl('http://example.com/hook')).toMatch(/https/);
        expect(await validateWebhookUrl('https://localhost/hook')).toMatch(/public/);
        expect(await validateWebhookUrl('https://127.0.0.1/hook')).toMatch(/public/);
        expect(await validateWebhookUrl('https://10.0.0.5/hook')).toMatch(/public/);
        expect(await validateWebhookUrl('https://169.254.169.254/latest')).toMatch(/public/);
        expect(await validateWebhookUrl('https://[::1]/hook')).toMatch(/public/);
        expect(await validateWebhookUrl('https://user:pw@example.com/')).toMatch(/user name/);
        expect(await validateWebhookUrl('not a url')).toMatch(/https/);
    });

    it('accepts a public https address', async () => {
        process.env.NODE_ENV = 'production';
        expect(await validateWebhookUrl('https://93.184.216.34/hook')).toBeNull();
    });

    it('signs the timestamp and body', () => {
        expect(signPayload('s', '{}', 1)).toBe(signPayload('s', '{}', 1));
        expect(signPayload('s', '{}', 1)).not.toBe(signPayload('s', '{}', 2));
    });
});
