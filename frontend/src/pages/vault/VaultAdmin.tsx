import { useEffect, useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { confirmAction, Dialog } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { OptionSelect } from '../../components/ui/option-select';
import { vaultApi, type VCompany, type VGrant, type VPerm, type VSection } from '../../lib/vault-api';
import { errText, useTeam } from './parts';
import './vault.css';

const NONE: VPerm = { list: false, reveal: false, edit: false };

/** Права на раздел: люди и роли, три уровня, ответственный. */
export function RightsDialog({ section, isOwner, onChanged, onClose }: { section: VSection; isOwner: boolean; onChanged: () => void; onClose: () => void }) {
  const team = useTeam();
  const [grants, setGrants] = useState<VGrant[]>([]);
  const [resp, setResp] = useState(section.responsible?.id ?? '');
  const [err, setErr] = useState('');
  const load = () => vaultApi.grants(section.id).then(setGrants).catch((e) => setErr(errText(e)));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const put = async (who: { userId?: string; role?: string }, was: VPerm, k: keyof VPerm, on: boolean) => {
    const p = { list: was.list, reveal: was.reveal, edit: was.edit, [k]: on };
    if (k === 'list' && !on) { p.reveal = false; p.edit = false; }
    if (k !== 'list' && on) p.list = true;
    setErr('');
    try { setGrants(await vaultApi.setGrant(section.id, { ...who, ...p })); onChanged(); } catch (e) { setErr(errText(e)); }
  };
  const row = (key: string, name: string, who: { userId?: string; role?: string }, locked: boolean) => {
    const g: VPerm = locked ? { list: true, reveal: true, edit: true } : grants.find((x) => (who.userId ? x.userId === who.userId : x.role === who.role)) ?? NONE;
    return (
      <tr key={key}><td>{name} {locked && <Badge tone="info">{who.userId === resp ? 'отвечает за раздел' : 'владелец'}</Badge>}</td>
        {(['list', 'reveal', 'edit'] as const).map((k) => <td key={k} className="va-center"><span aria-label={`${name}: ${{ list: 'видит список', reveal: 'видит пароли', edit: 'вносит и меняет' }[k]}`}><Checkbox checked={g[k]} disabled={locked} onCheckedChange={(on) => void put(who, g, k, on)} /></span></td>)}</tr>);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title={`Права · ${section.name}`} description="Владелец пространства видит всё всегда. Остальным права выдаются явно.">
      {err && <p className="error" role="alert">{err}</p>}
      <div className="va-resp"><span>Ответственный за раздел</span>
        <OptionSelect aria-label="Ответственный за раздел" disabled={!isOwner} value={resp} onChange={(e) => { const v = e.target.value; setErr(''); vaultApi.setResponsible(section.id, v || null).then(() => { setResp(v); void load(); onChanged(); }).catch((x) => setErr(errText(x))); }}>
          <option value="">Не назначен</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect></div>
      <div className="va-table-wrap"><table className="va-table">
        <thead><tr><th>Кто</th><th className="va-center">Видит список</th><th className="va-center">Видит пароли</th><th className="va-center">Вносит и меняет</th></tr></thead>
        <tbody>
          {row('r1', 'Все руководители', { role: 'manager' }, false)}
          {row('r2', 'Все сотрудники', { role: 'member' }, false)}
          {team.map((p) => row(p.id, p.name, { userId: p.id }, p.role === 'owner' || p.id === resp))}
        </tbody></table></div>
    </Dialog>
  );
}

/** «Что считать корпоративным» — домены, общие ящики и номера компании. */
export function VaultCompany({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const [rows, setRows] = useState<VCompany[]>([]);
  const [err, setErr] = useState('');
  const [mail, setMail] = useState(''); const [phone, setPhone] = useState(''); const [label, setLabel] = useState('');
  useEffect(() => { vaultApi.company().then(setRows).catch((e) => setErr(errText(e))); }, []);
  const run = async (p: Promise<VCompany[]>, done?: () => void) => { setErr(''); try { setRows(await p); done?.(); onChanged?.(); } catch (e) { setErr(errText(e)); } };
  const addMail = () => { if (mail.trim()) void run(vaultApi.addCompany({ kind: mail.trim().replace(/^@/, '').includes('@') ? 'email' : 'domain', value: mail }), () => setMail('')); };
  const addPhone = () => { if (phone.trim()) void run(vaultApi.addCompany({ kind: 'phone', value: phone, label }), () => { setPhone(''); setLabel(''); }); };
  const del = async (r: VCompany) => {
    if (await confirmAction({ title: `Убрать «${r.value}» из списка?`, description: 'Пометки у доступов с этой почтой или номером пересчитаются.', confirmLabel: 'Убрать' })) void run(vaultApi.delCompany(r.id));
  };
  const list = (l: VCompany[], empty: string) => (l.length ? <ul className="va-company">{l.map((r) => (
    <li key={r.id}><span>{r.kind === 'phone' ? `+${r.value}` : r.value}</span><span className="dim">{r.label ?? (r.kind === 'email' ? 'общий ящик' : '')}</span>
      <button type="button" className="va-link" aria-label={`Убрать ${r.value}`} onClick={() => void del(r)}>Убрать</button></li>))}</ul> : <p className="dim">{empty}</p>);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title="Что считать корпоративным" description="По этому списку QEVO сам ставит пометки «корпоративная» и «личная» у почт и телефонов.">
      {err && <p className="error" role="alert">{err}</p>}
      <div className="va-two">
        <section><h3>Почта компании</h3>{list(rows.filter((r) => r.kind !== 'phone'), 'Доменов пока нет.')}
          <form className="va-add" onSubmit={(e) => { e.preventDefault(); addMail(); }}><Input aria-label="Домен или адрес общего ящика" placeholder="romashka.ru" value={mail} onChange={(e) => setMail(e.target.value)} /><Button type="submit" variant="outline">Добавить</Button></form>
          <p className="dim va-small">Почта на gmail.com, mail.ru, yandex.ru и других общих сервисах — личная. Общий ящик компании на таком сервисе внесите адресом целиком.</p></section>
        <section><h3>Телефоны компании</h3>{list(rows.filter((r) => r.kind === 'phone'), 'Номеров пока нет.')}
          <form className="va-add" onSubmit={(e) => { e.preventDefault(); addPhone(); }}><Input type="tel" aria-label="Номер компании" placeholder="+7 900 111-22-33" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <Input aria-label="Чей это номер" placeholder="SIM отдела маркетинга" value={label} onChange={(e) => setLabel(e.target.value)} /><Button type="submit" variant="outline">Добавить</Button></form>
          <p className="dim va-small">Номер из профиля сотрудника помечается «личный · имя», остальные — «не из списка компании».</p></section>
      </div>
    </Dialog>
  );
}
