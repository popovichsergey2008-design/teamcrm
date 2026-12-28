import { useEffect, useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { api, ApiError } from '../../lib/api';
import { vaultApi, type VContact, type VLog, type VPerson } from '../../lib/vault-api';

export const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Не получилось. Попробуйте ещё раз');
export const day = (d: string) => new Date(d).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** «7 мес. назад» — рядом с датой смены пароля. */
export function agoText(d: string): string {
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  if (days < 1) return 'сегодня';
  if (days < 31) return `${days} дн. назад`;
  const m = Math.floor(days / 30.4);
  return m < 12 ? `${m} мес. назад` : `${Math.floor(m / 12)} г. назад`;
}

export function MarkBadge({ c }: { c: Pick<VContact, 'kind' | 'mark' | 'person'> }) {
  const mail = c.kind === 'email';
  if (c.mark === 'corporate') return <Badge tone="ok">{mail ? 'корпоративная' : 'корпоративный'}</Badge>;
  if (c.mark === 'personal') return <Badge tone="warn">{mail ? 'личная' : 'личный'}{c.person ? ` · ${c.person.name}` : ''}</Badge>;
  return <Badge tone="info">{mail ? 'уточните' : 'не из списка компании'}</Badge>;
}

/** Команда для выбора владельца и прав: действующие, без клиентов портала. */
export function useTeam(): (VPerson & { role: string })[] {
  const [team, setTeam] = useState<(VPerson & { role: string })[]>([]);
  useEffect(() => {
    api.listUsers().then((l) => setTeam(l.filter((u) => u.role !== 'client' && u.isActive !== false).map((u) => ({ id: String(u.id), name: u.fullName, role: u.role }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru')))).catch(() => undefined);
  }, []);
  return team;
}

/** Новое устройство или долгий простой: перед паролем QEVO просит подтвердить, что это вы. */
export function ConfirmMe({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [code, setCode] = useState(false);
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!v) return;
    setBusy(true); setErr('');
    try { await vaultApi.confirm(code ? { code: v } : { password: v }); onDone(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="sm" title="Подтвердите, что это вы"
      description="Пароли компании открываем после повторной проверки: на новом устройстве и после перерыва."
      footer={<><Button variant="ghost" onClick={onClose}>Отмена</Button><Button variant="primary" disabled={busy || !v} onClick={() => void go()}>Подтвердить</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <Field label={code ? 'Код из приложения' : 'Ваш пароль QEVO'} error={err} htmlFor="vault-confirm"
          action={<button type="button" className="va-link" onClick={() => { setCode(!code); setV(''); setErr(''); }}>{code ? 'Ввести пароль' : 'Ввести код'}</button>}>
          <Input id="vault-confirm" autoFocus type={code ? 'text' : 'password'} inputMode={code ? 'numeric' : undefined} autoComplete={code ? 'one-time-code' : 'current-password'}
            value={v} onChange={(e) => setV(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

const ACTION: Record<string, string> = {
  show: 'Показ пароля', copy: 'Копирование пароля', denied: 'Попытка открыть пароль без прав', create: 'Доступ добавлен', update: 'Изменение карточки', delete: 'Доступ удалён',
  password_changed: 'Отметка: пароль сменён', checklist: 'Пункт чек-листа', leave: 'Передача при уходе сотрудника', grant: 'Права на раздел', responsible: 'Ответственный за раздел',
  section_add: 'Раздел добавлен', section_rename: 'Раздел переименован', section_delete: 'Раздел удалён', company_add: 'В список компании добавлено', company_delete: 'Из списка компании убрано',
};
function logDetails(l: VLog): string {
  const d = (l.details ?? {}) as { changes?: { field: string; to?: string | null }[]; section?: string; to?: string; whom?: string | null; list?: boolean; reveal?: boolean; edit?: boolean; value?: string; step?: string };
  if (d.changes) return d.changes.map((c) => (c.to === undefined ? c.field : `${c.field} → ${c.to ?? 'не указано'}`)).join('; ');
  if (l.action === 'grant') return `«${d.section}», ${d.whom}: ${[d.list && 'видит список', d.reveal && 'видит пароли', d.edit && 'вносит и меняет'].filter(Boolean).join(', ') || 'без прав'}`;
  return [d.section && `«${d.section}»`, d.to && `→ «${d.to}»`, d.whom, d.value, d.step].filter(Boolean).join(' ');
}

export function LogDialog({ item, onClose }: { item?: { id: string; service: string }; onClose: () => void }) {
  const [rows, setRows] = useState<VLog[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const load = (before?: string) => vaultApi.log(item?.id, before).then((r) => { setRows((x) => (before ? [...(x ?? []), ...r] : r)); setMore(r.length === 100); }).catch((e) => setErr(errText(e)));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title={item ? `Журнал · ${item.service}` : 'Журнал раздела «Доступы»'} description="Записи журнала нельзя удалить или изменить.">
      {err && <p className="error">{err}</p>}
      {rows && !rows.length && <p className="dim">Записей пока нет.</p>}
      {!!rows?.length && (
        <div className="va-table-wrap"><table className="va-table">
          <thead><tr><th>Когда</th><th>Кто</th><th>Что</th></tr></thead>
          <tbody>{rows.map((l) => (
            <tr key={l.id}><td className="va-nowrap">{new Date(l.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td><td>{l.userName}</td>
              <td>{ACTION[l.action] ?? l.action}{!item && l.itemName ? ` · ${l.itemName}` : ''}{logDetails(l) && <div className="dim va-small">{logDetails(l)}</div>}</td></tr>))}</tbody>
        </table></div>)}
      {more && <Button variant="outline" size="sm" onClick={() => void load(rows?.[rows.length - 1]?.id)}>Показать ещё</Button>}
    </Dialog>
  );
}
