import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { confirmAction, Dialog } from '../../components/ui/dialog';
import { ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { vaultApi, type VItem } from '../../lib/vault-api';
import { agoText, ConfirmMe, day, errText, LogDialog, MarkBadge } from './parts';

const HIDE_MS = 30_000;

/** Карточка доступа. Пароль живёт в памяти не дольше 30 секунд и только пока карточка открыта. */
export function VaultCard({ id, sectionName, onEdit, onChanged, onClose }: { id: string; sectionName: string; onEdit: (i: VItem) => void; onChanged: () => void; onClose: () => void }) {
  const [i, setI] = useState<VItem | null>(null);
  const [err, setErr] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [ask, setAsk] = useState<'show' | 'copy' | null>(null);
  const [log, setLog] = useState(false);
  const timer = useRef(0);
  useEffect(() => { vaultApi.one(id).then(setI).catch((e) => setErr(errText(e))); return () => window.clearTimeout(timer.current); }, [id]);

  const open = async (how: 'show' | 'copy') => {
    setErr('');
    try {
      const { password } = await vaultApi.reveal(id, how);
      if (how === 'show') {
        setShown(password); window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setShown(null), HIDE_MS);
      } else {
        await navigator.clipboard.writeText(password);
        toastSaved('Пароль скопирован', 'Через 30 секунд уберём его из буфера обмена, если устройство позволит');
        // таймер намеренно не привязан к карточке: её закроют, а буфер всё равно надо очистить
        window.setTimeout(() => { void navigator.clipboard.writeText('').catch(() => undefined); }, HIDE_MS);
      }
    } catch (e) {
      if ((e instanceof ApiError ? (e.details as { vaultConfirm?: boolean } | undefined) : undefined)?.vaultConfirm) setAsk(how);
      else setErr(e instanceof ApiError ? e.message : 'Скопировать не получилось: нажмите «Показать»');
    }
  };
  const act = async (fn: () => Promise<VItem>) => { setErr(''); try { setI(await fn()); onChanged(); } catch (e) { setErr(errText(e)); } };
  const remove = async () => {
    if (!(await confirmAction({ title: `Удалить доступ «${i?.service}»?`, description: 'Пароль сотрётся сразу, вернуть его нельзя. Записи журнала останутся.', confirmLabel: 'Удалить', danger: true }))) return;
    try { await vaultApi.remove(id); onChanged(); onClose(); } catch (e) { setErr(errText(e)); }
  };
  if (!i) return <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title="Доступ">{err ? <p className="error">{err}</p> : <p className="dim">Открываю…</p>}</Dialog>;

  const personal = i.contacts.filter((c) => c.mark === 'personal');
  const who = [...new Set(personal.map((c) => c.person?.name).filter(Boolean))].join(', ');
  const what = [personal.some((c) => c.kind === 'email') && 'личную почту', personal.some((c) => c.kind === 'phone') && 'личный номер'].filter(Boolean).join(' и ');
  const list = (k: 'email' | 'phone') => {
    const l = i.contacts.filter((c) => c.kind === k);
    return l.length ? l.map((c) => <div key={c.id} className="va-val"><span>{c.value}</span><MarkBadge c={c} /></div>) : <div className="va-val"><Badge>не указан{k === 'email' ? 'а' : ''}</Badge></div>;
  };
  const href = i.url ? (/^https?:\/\//i.test(i.url) ? i.url : `https://${i.url}`) : null;
  return (
    <>
      <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title={i.service} description={`${sectionName} · карточка доступа`}
        footer={<div className="va-acts">
          {i.can.edit && i.risk && <Button variant="primary" onClick={() => onEdit(i)}>Заменить на корпоративные</Button>}
          {i.can.edit && <Button variant="outline" onClick={() => onEdit(i)}>Изменить</Button>}
          <Button variant="outline" onClick={() => setLog(true)}>Журнал просмотров</Button>
          {i.can.edit && (i.hasPassword || !!i.changeAfter) && <Button variant="outline" onClick={() => void act(() => vaultApi.changed(id))}>Сменил пароль сегодня</Button>}
          {i.can.edit && <Button variant="ghost" onClick={() => void remove()}>Удалить</Button>}
        </div>}>
        {err && <p className="error" role="alert">{err}</p>}
        <dl className="va-card">
          <div><dt>Адрес входа</dt><dd>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{i.url}</a> : '—'}</dd></div>
          <div><dt>Логин</dt><dd className="va-val"><span>{i.login || '—'}</span>{i.login && <button type="button" className="va-link" onClick={() => void navigator.clipboard.writeText(i.login!).then(() => toastSaved('Логин скопирован')).catch(() => undefined)}>Копировать</button>}</dd></div>
          <div><dt>Пароль</dt><dd className="va-val">
            <span className={shown !== null ? 'va-pass' : undefined}>{!i.hasPassword ? 'не внесён' : shown ?? '•••••••••••'}</span>
            {i.hasPassword && i.can.reveal && <span className="va-links">
              <button type="button" className="va-link" onClick={() => (shown !== null ? setShown(null) : void open('show'))}>{shown !== null ? 'Скрыть' : 'Показать'}</button>
              <button type="button" className="va-link" onClick={() => void open('copy')}>Копировать</button></span>}</dd></div>
          <div><dt>Пароль меняли</dt><dd className="va-val"><span>{i.passwordChangedAt ? `${day(i.passwordChangedAt)} · ${agoText(i.passwordChangedAt)}` : '—'}</span>{i.stale && <Badge tone="warn">пора сменить</Badge>}</dd></div>
          <div><dt>Почта для входа и восстановления</dt><dd>{list('email')}</dd></div>
          <div><dt>Телефон для кодов</dt><dd>{list('phone')}</dd></div>
          <div><dt>Владелец доступа (отвечает за него)</dt><dd className="va-val"><span>{i.owner.name}</span>{!i.owner.active && <Badge tone="danger">отключён</Badge>}</dd></div>
          <div><dt>Кто ещё пользуется</dt><dd>{i.users.map((u) => u.name).join(', ') || '—'}</dd></div>
          {i.note && <div className="va-wide"><dt>Заметка</dt><dd className="va-pre">{i.note}</dd></div>}
        </dl>
        {i.changeAfter && <div className="va-note va-note-bad"><b>Смените пароль.</b> Его знает сотрудник, которого отключили: {i.changeAfter}. Смените пароль в самом сервисе и внесите новый сюда.</div>}
        {i.risk && <div className="va-note va-note-bad"><b>Риск потери доступа.</b> Коды и восстановление приходят на {what}{who ? ` (${who})` : ''}. Если человек уйдёт, компания может не войти в аккаунт. Замените на корпоративные.</div>}
      </Dialog>
      {ask && <ConfirmMe onClose={() => setAsk(null)} onDone={() => { const how = ask; setAsk(null); void open(how); }} />}
      {log && <LogDialog item={i} onClose={() => setLog(false)} />}
    </>
  );
}
