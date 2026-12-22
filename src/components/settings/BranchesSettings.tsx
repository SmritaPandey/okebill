import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Loader2, Store } from 'lucide-react';
import { toast } from 'sonner';
import { tenantsApi } from '@/lib/api-client';
import { useBranches } from '@/hooks/useBranches';

export function BranchesSettings() {
  const qc = useQueryClient();
  const { branches, mainId, isLoading } = useBranches();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState('store');
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ['branches'] });

  const add = async () => {
    setBusy('add');
    try {
      await tenantsApi.addBranch({ name: name.trim(), code: code.trim().toUpperCase(), type });
      setName(''); setCode('');
      toast.success('Branch added');
      refresh();
    } catch (e: any) { toast.error(e?.message || 'Could not add the branch'); } finally { setBusy(null); }
  };

  const toggle = async (id: number, on: boolean) => {
    setBusy(`t${id}`);
    try { await tenantsApi.updateBranch(id, { status: on ? 'active' : 'inactive' }); refresh(); }
    catch (e: any) { toast.error(e?.message || 'Could not update the branch'); } finally { setBusy(null); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Store className="h-5 w-5" /> Branches</CardTitle>
        <CardDescription>Shops, warehouses and godowns. Each keeps its own stock, sells from the POS and can send stock to the others.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="divide-y rounded-xl border">
          {isLoading && <p className="p-3 text-sm text-muted-foreground">Loading…</p>}
          {branches.map((b) => (
            <div key={b.id} className="flex items-center justify-between p-3 text-sm">
              <div className="flex items-center gap-2">
                <span className="font-medium">{b.name}</span>
                <span className="text-xs text-muted-foreground">{b.code} · {b.type}</span>
                {b.id === mainId && <Badge variant="outline">Main</Badge>}
              </div>
              {b.id !== mainId && (
                <Switch checked={b.status !== 'inactive'} disabled={busy === `t${b.id}`} onCheckedChange={(v) => toggle(b.id, v)} aria-label={`${b.name} in use`} />
              )}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <Input placeholder="Branch name" value={name} onChange={(e) => setName(e.target.value)} className="sm:col-span-2" />
          <Input placeholder="Short code, e.g. PUN" value={code} onChange={(e) => setCode(e.target.value)} maxLength={10} />
          <Select value={type} onValueChange={setType}>
            <SelectTrigger aria-label="Branch type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="store">Shop</SelectItem>
              <SelectItem value="warehouse">Warehouse</SelectItem>
              <SelectItem value="godown">Godown</SelectItem>
              <SelectItem value="office">Office</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button onClick={add} disabled={!name.trim() || !code.trim() || busy === 'add'}>
          {busy === 'add' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Add branch'}
        </Button>
      </CardContent>
    </Card>
  );
}

export default BranchesSettings;
