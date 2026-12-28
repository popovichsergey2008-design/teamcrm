import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { Dialog } from '../../components/ui/dialog';
import { Field, Textarea } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { OptionSelect } from '../../components/ui/option-select';
import { Icon } from '../../components/Icon';
import { ApiError } from '../../lib/api';
import { vaultApi, type VContact, type VInput, type VItem, type VSection } from '../../lib/vault-api';
import { errText, MarkBadge, useTeam } from './parts';

/** Почта или телефон: пометка и предупреждение — сразу при вводе, до сохранения. */
function ContactRow({ c, team, first, canCompany, onChange, onRemove }: {
  c: VContact; team: { id: string; name: string }[]; first: boolean; canCompany: boolean; onChange: (c: VContact) => void; onRemove: () => void;
}) {
  const mail = c.kind === 'email';
  const [err, setErr] = useState('');
  const last = useRef(c); last.current = c;
  const check = () => {
    const now = last.current;
    if (!now.value.trim()) { if (now.mark) onChange({ ...now, mark: undefined, person: null }); return; }
    vaultApi.check([{ kind: now.kind, value: now.value, isPersonal: now.isPersonal, personalUserId: now.personalUserId }])
      .then(([r]) => { if (last.current.value === now.value) onChange({ ...last.current, mark: r?.mark, person: r?.person ?? null }); }).catch(() => undefined);
  };
  useEffect(() => { const t = window.setTimeout(check, 350); return () => window.clearTimeout(t); }, [c.value, c.isPersonal, c.personalUserId]); // eslint-disable-line react-hooks/exhaustive-deps
  const company = async () => {
    setErr('');
    try { await vaultApi.addCompany(mail ? { kind: 'domain', value: c.value.split('@').pop() ?? '' } : { kind: 'phone', value: c.value }); check(); } catch (e) { setErr(errText(e)); }
  };
  const label = mail ? 'Почта для входа и восстановления' : 'Телефон для кодов';
  return (
    <div className="va-contact">
      <Field label={first ? label : undefined} error={err}>
        <div className="va-contact-line">
          <Input type={mail ? 'email' : 'tel'} aria-label={label} autoComplete="off" value={c.value} trailing={c.mark ? <MarkBadge c={c} /> : undefined}
            onChange={(e) => onChange({ ...c, value: e.target.value, mark: undefined, person: null, isPersonal: false, personalUserId: null })} />
          {!first && <Button variant="ghost" size="icon-sm" aria-label="Убрать" onClick={onRemove}><Icon name="close" size={14} /></Button>}
        </div>
      </Field>
      {c.mark === 'personal' && (
        <div className="va-note va-note-warn" role="status"><b>{mail ? 'Почта личная.' : 'Номер личный.'}</b>{' '}
          {mail ? 'Восстановление идёт на личную почту сотрудника' : 'Код приходит на личный номер сотрудника'}. При его уходе компания может потерять доступ.</div>)}
      {c.mark === 'unknown' && (
        <div className="va-note va-note-info" role="status">
          {mail ? <>Домен {c.value.split('@').pop()} не в списке компании. Чья это почта?</> : <><b>Номера нет в списке компании.</b> Это личный номер сотрудника?</>}
          <div className="va-note-acts">
            {mail
              ? <Button size="sm" variant="outline" onClick={() => onChange({ ...c, isPersonal: true })}>Это личная почта</Button>
              : <OptionSelect aria-label="Чей это номер" value="" onChange={(e) => onChange({ ...c, isPersonal: true, personalUserId: e.target.value })}>
                  <option value="">Да, личный — выбрать кого</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect>}
            {canCompany && <Button size="sm" variant="outline" onClick={() => void company()}>{mail ? 'Это домен компании' : 'Нет, номер компании — добавить в список'}</Button>}
          </div>
        </div>)}
    </div>
  );
}

export function VaultForm({ item, sections, sectionId, me, canCompany, onSaved, onClose }: {
  item?: VItem; sections: VSection[]; sectionId?: string; me: string; canCompany: boolean; onSaved: (i: VItem) => void; onClose: () => void;
}) {
  const team = useTeam();
  const editable = sections.filter((s) => s.can.edit);
  const blank = (kind: 'email' | 'phone'): VContact => ({ kind, value: '' });
  const [f, setF] = useState({
    sectionId: item?.sectionId ?? (editable.some((s) => s.id === sectionId) ? sectionId! : editable[0]?.id ?? ''), service: item?.service ?? '', url: item?.url ?? '', login: item?.login ?? '',
    note: item?.note ?? '', ownerUserId: item ? (item.owner.active ? item.owner.id : '') : me, userIds: item?.users.map((u) => u.id) ?? [],
  });
  const [password, setPassword] = useState<string | null>(null);
  const [contacts, setContacts] = useState<VContact[]>(() => {
    const own = item?.contacts ?? [];
    return [...(own.some((c) => c.kind === 'email') ? [] : [blank('email')]), ...own, ...(own.some((c) => c.kind === 'phone') ? [] : [blank('phone')])];
  });
  const [err, setErr] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => { setF((x) => ({ ...x, ...p })); setMissing([]); setErr(''); };
  const save = async () => {
    const miss = [!f.service.trim() && 'сервис', !f.sectionId && 'раздел', !f.ownerUserId && 'владелец доступа'].filter((x): x is string => !!x);
    if (miss.length) { setMissing(miss); setErr(`Не хватает: ${miss.join(', ')}`); return; }
    setBusy(true); setErr('');
    const body: VInput = { ...f, contacts: contacts.filter((c) => c.value.trim()).map(({ kind, value, isPersonal, personalUserId }) => ({ kind, value, isPersonal: !!isPersonal, personalUserId: personalUserId || null })) };
    if (password !== null && (item || password)) body.password = password || null;
    try { onSaved(item ? await vaultApi.update(item.id, body) : await vaultApi.create(body)); } catch (e) {
      setErr(errText(e)); setMissing(((e instanceof ApiError ? e.details : null) as { missing?: string[] } | null)?.missing ?? []); setBusy(false);
    }
  };
  const bad = (x: string) => (missing.includes(x) ? 'Заполните это поле' : undefined);
  return (
    <Dialog open onOpenChange={(o, why) => { if (!o && why !== 'outside-press') onClose(); }} size="lg" title={item ? `Изменить · ${item.service}` : 'Новый доступ'}
      footer={<>{err && <span className="error va-foot-err" role="alert">{err}</span>}<Button variant="ghost" onClick={onClose}>Отмена</Button><Button variant="primary" disabled={busy} onClick={() => void save()}>Сохранить</Button></>}>
      <div className="va-form">
        <Field label="Сервис" error={bad('сервис')} htmlFor="va-service"><Input id="va-service" autoFocus value={f.service} maxLength={160} placeholder="Например, VK Реклама" onChange={(e) => set({ service: e.target.value })} /></Field>
        <Field label="Адрес входа" htmlFor="va-url"><Input id="va-url" value={f.url} maxLength={500} placeholder="ads.vk.com" onChange={(e) => set({ url: e.target.value })} /></Field>
        <Field label="Раздел" error={bad('раздел')}><OptionSelect className="input" aria-label="Раздел" value={f.sectionId} onChange={(e) => set({ sectionId: e.target.value })}>
          <option value="">Выберите</option>{editable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</OptionSelect></Field>
        <Field label="Владелец доступа (отвечает за него)" error={bad('владелец доступа')}><OptionSelect className="input" aria-label="Владелец доступа" value={f.ownerUserId} onChange={(e) => set({ ownerUserId: e.target.value })}>
          <option value="">Выберите</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect></Field>
        <Field label="Логин" htmlFor="va-login"><Input id="va-login" autoComplete="off" value={f.login} maxLength={200} onChange={(e) => set({ login: e.target.value })} /></Field>
        <Field label="Пароль" htmlFor="va-pass" hint={item?.hasPassword && password === null ? 'Внесён. Чтобы заменить, введите новый' : undefined}
          action={item?.hasPassword && password === null ? <button type="button" className="va-link" onClick={() => setPassword('')}>Убрать</button> : undefined}>
          <Input id="va-pass" type="password" autoComplete="new-password" data-1p-ignore value={password ?? ''} placeholder={item?.hasPassword && password === null ? '••••••••' : ''} maxLength={4000} onChange={(e) => setPassword(e.target.value)} /></Field>
        {(['email', 'phone'] as const).map((k) => (
          <div key={k} className="va-contacts">
            {contacts.map((c, i) => c.kind === k && (
              <ContactRow key={i} c={c} team={team} canCompany={canCompany} first={contacts.findIndex((x) => x.kind === k) === i}
                onChange={(n) => setContacts((l) => l.map((x, j) => (j === i ? n : x)))} onRemove={() => setContacts((l) => l.filter((_, j) => j !== i))} />))}
            <button type="button" className="va-link" onClick={() => setContacts((l) => [...l, blank(k)])}>+ {k === 'email' ? 'Ещё почта' : 'Ещё телефон'}</button>
          </div>))}
        <Field className="va-wide" label="Кто ещё пользуется">
          <div className="va-people">{team.filter((p) => p.id !== f.ownerUserId).map((p) => (
            <Checkbox key={p.id} label={p.name} checked={f.userIds.includes(p.id)} onCheckedChange={(on) => set({ userIds: on ? [...f.userIds, p.id] : f.userIds.filter((x) => x !== p.id) })} />))}</div>
        </Field>
        <Field className="va-wide" label="Заметка" htmlFor="va-note" hint="Заметку видят все, кому открыт список. Пароли пишите в поле «Пароль»"><Textarea id="va-note" rows={3} maxLength={4000} value={f.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}
