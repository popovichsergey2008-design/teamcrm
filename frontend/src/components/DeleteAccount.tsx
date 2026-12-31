import { useState } from 'react';
import { ApiError, request } from '../lib/api';
import { useAuth } from '../state/auth';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';

interface Plan { graceDays: number; spaces: string[]; blocked: string[]; solo: string[] }
const names = (list: string[]) => list.map((n) => `«${n}»`).join(', ');

/** Удаление аккаунта (#5663 п. 6): магазины требуют, чтобы человек мог сделать это сам. */
export function DeleteAccount() {
  const { logout } = useAuth();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState('');

  const open = async () => {
    setErr(''); setPassword('');
    try { setPlan(await request<Plan>('GET', '/me/deletion')); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось открыть. Проверьте связь.'); }
  };
  const remove = async () => {
    setBusy(true); setErr('');
    try {
      const r = await request<{ deleteAfter: string }>('POST', '/me/deletion', { password });
      setUntil(new Date(r.deleteAfter).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось. Проверьте связь.'); }
    setBusy(false);
  };

  const blocked = !!plan?.blocked.length;
  return (
    <>
      <div className="drawer-section-title" style={{ marginTop: 18 }}>Удаление аккаунта</div>
      <div className="dim" style={{ marginBottom: 8 }}>Почта, пароль и личные данные удалятся. Задачи и переписка останутся у компании без вашего имени.</div>
      <Button variant="outline" size="sm" onClick={() => void open()}>Удалить аккаунт</Button>
      {!plan && err && <div className="error-text" role="alert">{err}</div>}
      {plan && (
        <Dialog
          open
          size="sm"
          title={until ? 'Аккаунт будет удалён' : 'Удалить аккаунт?'}
          onOpenChange={(o) => { if (!o && !busy) { setPlan(null); if (until) void logout(); } }}
          footer={until
            ? <Button variant="primary" onClick={() => void logout()}>Выйти</Button>
            : (
              <>
                <Button variant="ghost" onClick={() => setPlan(null)} disabled={busy}>Отмена</Button>
                {!blocked && <Button variant="destructive" onClick={() => void remove()} loading={busy} disabled={!password}>Удалить аккаунт</Button>}
              </>
            )}
        >
          {until ? (
            <p>Удалим {until}. Передумали — просто войдите до этого дня, и удаление отменится.</p>
          ) : blocked ? (
            <p>Вы единственный владелец: {names(plan.blocked)}. Сначала назначьте владельцем другого сотрудника в разделе «Команда», иначе компания останется без управления.</p>
          ) : (
            <>
              <p>Вы сразу выйдете на всех устройствах. Через {plan.graceDays} дней аккаунт удалится навсегда. Если войти раньше, удаление отменится.</p>
              {plan.spaces.length > 0 && <p>Вы потеряете доступ к пространствам: {names(plan.spaces)}.</p>}
              {plan.solo.length > 0 && <p>В этих пространствах вы одни, их данные удалятся вместе с аккаунтом: {names(plan.solo)}.</p>}
              <Field label="Пароль" htmlFor="del-pass" hint="Не помните — выйдите и нажмите «Забыли пароль?» на странице входа">
                <Input id="del-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          )}
          {err && <div className="error-text" role="alert">{err}</div>}
        </Dialog>
      )}
    </>
  );
}
