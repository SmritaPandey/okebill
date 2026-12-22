import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { gstApi } from '@/lib/api-client';

type Kind = 'einv' | 'ewb';

const PORTALS: Record<Kind, { title: string; site: string; steps: string }> = {
  einv: {
    title: 'E-invoice (IRP)',
    site: 'einvoice1.gst.gov.in',
    steps: 'Sign in on einvoice1.gst.gov.in, open API Registration > User Credentials > Create API User, choose "Through GSP", pick the GSP that OkeBill uses, and set a username and password.',
  },
  ewb: {
    title: 'E-way bill',
    site: 'ewaybillgst.gov.in',
    steps: 'Sign in on ewaybillgst.gov.in, open Registration > For GSP, pick the GSP that OkeBill uses, and set a username and password.',
  },
};

function PortalLogin({ kind, saved, onSaved }: { kind: Kind; saved: { username: string; savedAt: string } | null; onSaved: () => void }) {
  const [username, setUsername] = useState(saved?.username || '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const p = PORTALS[kind];

  const save = async (remove = false) => {
    setBusy(true);
    try {
      await gstApi.saveCredentials(kind, remove ? '' : username.trim(), remove ? '' : password);
      setPassword('');
      if (remove) setUsername('');
      toast.success(remove ? 'Login removed' : 'Login saved');
      onSaved();
    } catch (e: any) {
      toast.error(e?.message || 'Could not save the login');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border p-4 space-y-3" data-testid={`portal-${kind}`}>
      <div className="flex items-center justify-between">
        <h4 className="font-medium">{p.title}</h4>
        {saved && <span className="text-xs text-emerald-700 flex items-center gap-1"><ShieldCheck className="h-3.5 w-3.5" />Saved</span>}
      </div>
      <p className="text-xs text-muted-foreground">{p.steps}</p>
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`${kind}-user`} className="text-xs">API username</Label>
          <Input id={`${kind}-user`} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${kind}-pass`} className="text-xs">API password</Label>
          <Input id={`${kind}-pass`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder={saved ? 'Saved (type to change)' : ''} />
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => save(false)} disabled={busy || !username.trim() || (!saved && !password)}>
          {busy && <Loader2 className="h-4 w-4 animate-spin mr-1" />}Save
        </Button>
        {saved && <Button size="sm" variant="outline" onClick={() => save(true)} disabled={busy}>Remove</Button>}
      </div>
    </div>
  );
}

export function GstPortalSettings() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['gst-credentials'], queryFn: () => gstApi.getCredentials() });
  const refresh = () => qc.invalidateQueries({ queryKey: ['gst-credentials'] });

  return (
    <Card>
      <CardHeader>
        <CardTitle>E-invoices and e-way bills</CardTitle>
        <CardDescription>
          {data?.gspConnected
            ? 'OkeBill can create e-invoices and e-way bills for you. Add the API login for each government portal once. Passwords are stored encrypted and never shown again.'
            : 'Automatic filing is not switched on yet. You can still download each document as a file and upload it on the government portal for free, from the invoice or the E-Way Bills page.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : (
          <>
            <PortalLogin key={`einv-${data?.eInvoice?.username || ''}`} kind="einv" saved={data?.eInvoice || null} onSaved={refresh} />
            <PortalLogin key={`ewb-${data?.eWayBill?.username || ''}`} kind="ewb" saved={data?.eWayBill || null} onSaved={refresh} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
