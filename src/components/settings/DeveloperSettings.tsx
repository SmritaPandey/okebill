import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Copy, Key, Loader2, Send, Trash2, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { developerApi } from '@/lib/api-client';

const EVENT_LABELS: Record<string, string> = {
  'invoice.created': 'Invoice created',
  'invoice.sent': 'Invoice sent',
  'invoice.paid': 'Invoice paid in full',
  'payment.received': 'Payment received',
  'client.created': 'Client added',
  'proposal.accepted': 'Proposal signed',
};

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

function copy(text: string) {
  navigator.clipboard?.writeText(text).then(() => toast.success('Copied')).catch(() => toast.error('Could not copy'));
}

function OneTimeSecret({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2" data-testid="one-time-secret">
      <p className="text-sm text-amber-900">Copy your {label} now. For your safety it won't be shown again.</p>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" />
        <Button type="button" variant="outline" size="icon" onClick={() => copy(value)} aria-label={`Copy ${label}`}><Copy className="h-4 w-4" /></Button>
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={onDone}>I've saved it</Button>
    </div>
  );
}

export function DeveloperSettings() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['dev-keys'], queryFn: developerApi.listKeys });
  const hooks = useQuery({ queryKey: ['dev-webhooks'], queryFn: developerApi.listWebhooks });
  const events = useQuery({ queryKey: ['dev-events'], queryFn: developerApi.events, staleTime: Infinity });

  const [keyName, setKeyName] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<string[]>(['invoice.paid', 'payment.received']);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag);
    try { await fn(); } catch (e: any) { toast.error(e?.message || 'Something went wrong'); } finally { setBusy(null); }
  };

  const createKey = () => run('key', async () => {
    const k = await developerApi.createKey(keyName.trim());
    setNewKey(k.key); setKeyName('');
    qc.invalidateQueries({ queryKey: ['dev-keys'] });
  });

  const createHook = () => run('hook', async () => {
    const h = await developerApi.createWebhook(url.trim(), picked);
    setNewSecret(h.secret); setUrl('');
    qc.invalidateQueries({ queryKey: ['dev-webhooks'] });
  });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Key className="h-5 w-5" /> API keys</CardTitle>
          <CardDescription>
            Let your own software or tools like Zapier and Make read and add clients, invoices and payments.
            Send the key as <code className="text-xs">Authorization: Bearer okb_live_…</code> to {API_URL}.
            Keys can't change your settings, staff or plan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {newKey && <OneTimeSecret label="API key" value={newKey} onDone={() => setNewKey(null)} />}
          <div className="flex gap-2">
            <Input placeholder="Key name, for example Zapier" value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={80} />
            <Button onClick={createKey} disabled={!keyName.trim() || busy === 'key'}>
              {busy === 'key' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Create key'}
            </Button>
          </div>
          <div className="divide-y rounded-xl border">
            {(keys.data || []).length === 0 && <p className="p-3 text-sm text-muted-foreground">No API keys yet.</p>}
            {(keys.data || []).map((k) => (
              <div key={k.id} className="flex items-center justify-between p-3 text-sm">
                <div>
                  <p className="font-medium">{k.name}</p>
                  <p className="text-xs text-muted-foreground font-mono">{k.prefix}…  ·  {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString('en-IN')}` : 'never used'}</p>
                </div>
                <Button variant="ghost" size="sm" className="text-red-600" disabled={busy === `rk${k.id}`}
                  onClick={() => run(`rk${k.id}`, async () => { await developerApi.revokeKey(k.id); qc.invalidateQueries({ queryKey: ['dev-keys'] }); toast.success('Key revoked'); })}>
                  <Trash2 className="h-4 w-4 mr-1" /> Revoke
                </Button>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Webhook className="h-5 w-5" /> Webhooks</CardTitle>
          <CardDescription>
            OkeBill sends a POST request to your address when something happens. Each request carries
            an <code className="text-xs">X-OkeBill-Signature</code> header: an HMAC-SHA256 of the timestamp, a dot and the body, using your signing secret.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {newSecret && <OneTimeSecret label="signing secret" value={newSecret} onDone={() => setNewSecret(null)} />}
          <div className="space-y-3 rounded-xl border p-3">
            <div className="space-y-1">
              <Label htmlFor="webhook-url">Address</Label>
              <Input id="webhook-url" placeholder="https://hooks.example.com/okebill" value={url} onChange={(e) => setUrl(e.target.value)} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(events.data || Object.keys(EVENT_LABELS)).map((ev) => (
                <label key={ev} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={picked.includes(ev)} onCheckedChange={(c) => setPicked((p) => c ? [...p, ev] : p.filter((x) => x !== ev))} />
                  {EVENT_LABELS[ev] || ev}
                </label>
              ))}
            </div>
            <Button onClick={createHook} disabled={!url.trim() || picked.length === 0 || busy === 'hook'}>
              {busy === 'hook' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Add webhook'}
            </Button>
          </div>
          <div className="divide-y rounded-xl border">
            {(hooks.data || []).length === 0 && <p className="p-3 text-sm text-muted-foreground">No webhooks yet.</p>}
            {(hooks.data || []).map((h) => (
              <div key={h.id} className="p-3 text-sm space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium break-all">{h.url}</p>
                  <Switch checked={h.active} aria-label="Webhook on"
                    onCheckedChange={(v) => run(`a${h.id}`, async () => { await developerApi.updateWebhook(h.id, { active: v }); qc.invalidateQueries({ queryKey: ['dev-webhooks'] }); })} />
                </div>
                <p className="text-xs text-muted-foreground">{h.events.map((e) => EVENT_LABELS[e] || e).join(', ')}</p>
                <p className="text-xs text-muted-foreground">
                  {h.lastDeliveredAt
                    ? `Last sent ${new Date(h.lastDeliveredAt).toLocaleString('en-IN')}: ${h.lastError ? h.lastError : `delivered (${h.lastStatus})`}`
                    : 'Nothing sent yet'}
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" disabled={busy === `t${h.id}`}
                    onClick={() => run(`t${h.id}`, async () => {
                      const r = await developerApi.testWebhook(h.id);
                      r.delivered ? toast.success('Test event delivered') : toast.error(r.error || 'Test event failed');
                      qc.invalidateQueries({ queryKey: ['dev-webhooks'] });
                    })}>
                    <Send className="h-4 w-4 mr-1" /> Send test
                  </Button>
                  <Button variant="ghost" size="sm" className="text-red-600" disabled={busy === `d${h.id}`}
                    onClick={() => run(`d${h.id}`, async () => { await developerApi.deleteWebhook(h.id); qc.invalidateQueries({ queryKey: ['dev-webhooks'] }); toast.success('Webhook removed'); })}>
                    <Trash2 className="h-4 w-4 mr-1" /> Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default DeveloperSettings;
