import { FormEvent, useEffect, useRef, useState } from 'react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { api, ApiError } from '../../lib/api';
import { en } from '../../lib/locale';
import { toastSaved } from '../../lib/notifications';

/** #5467: когда снова предложить после «Позже» — не раньше чем через 2 дня, и только один раз. */
const LATER_MS = 2 * 24 * 60 * 60 * 1000;
export type TgOfferPrefs = { due?: string; later?: number; done?: boolean };

/**
 * #5467: «Пространство готово!» — одно спокойное окно сразу после создания пространства.
 *
 * До пространства про Telegram и WhatsApp не спрашиваем: регистрация должна оставаться
 * быстрой. Бот уже подключён — окно не нужно, закрываем молча. «Позже» — ещё один раз
 * через два дня, потом больше не предлагаем.
 */
export default function TgOffer({ prefs, again, mail, onClose }: { prefs: TgOfferPrefs; /** не сразу после создания пространства */ again?: boolean; /** пришёл по кнопке письма */ mail?: boolean; onClose: () => void }) {
  const [linked, setLinked] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const poll = useRef<number | null>(null);

  const save = (next: TgOfferPrefs) => api.saveUiPrefs({ tgOffer: next }).catch(() => undefined);
  const finish = async () => { await save({ ...prefs, done: true }); onClose(); };

  useEffect(() => {
    api.telegramStatus().then((s) => {
      // бот уже подключён (или у сервера его нет вовсе) — предлагать нечего
      if (s.linked && mail) toastSaved(en('Telegram уже подключён', 'Telegram is already connected'), '');
      if (s.linked || !s.botUrl) void finish();
      else setLinked(false);
    }).catch(() => setLinked(false));
    return () => { if (poll.current) window.clearInterval(poll.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    setErr('');
    // окно открываем сразу, по нажатию: иначе браузер посчитает его всплывающей рекламой
    const tab = window.open('', '_blank');
    try {
      const r = await api.telegramLinkCode();
      const url = r.startUrl ?? r.botUrl;
      if (!url) throw new Error('no bot');
      if (tab) tab.location.href = url; else window.location.href = url;
      setWaiting(true);
      let n = 0;
      poll.current = window.setInterval(async () => {
        n += 1;
        const s = await api.telegramStatus().catch(() => null);
        if (s?.linked) { if (poll.current) window.clearInterval(poll.current); setLinked(true); setWaiting(false); await save({ ...prefs, done: true }); }
        else if (n > 60) { if (poll.current) window.clearInterval(poll.current); setWaiting(false); }
      }, 3000);
    } catch (e) {
      tab?.close();
      setErr(e instanceof ApiError ? e.message : en('Не получилось открыть Telegram — попробуйте ещё раз', 'Could not open Telegram, please try again'));
    }
  };

  const later = async () => {
    const times = (prefs.later ?? 0) + 1;
    await save(times >= 2 ? { ...prefs, later: times, done: true } : { ...prefs, later: times, due: new Date(Date.now() + LATER_MS).toISOString() });
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!contact.trim()) return;
    setBusy(true); setErr('');
    try { await api.telegramContact(contact.trim()); setSaved(true); }
    catch (er) { setErr(er instanceof ApiError ? er.message : en('Не сохранилось — попробуйте ещё раз', 'Could not save, please try again')); }
    finally { setBusy(false); }
  };

  if (linked === null) return null;
  const care = 'https://t.me/qevo_care_ru';
  return (
    <Dialog open onOpenChange={(o) => { if (!o) void (linked ? finish() : later()); }} size="sm"
      title={again ? en('Подключите Telegram', 'Connect Telegram') : en('Пространство готово!', 'Your space is ready!')}
      description={linked
        ? en('Telegram подключён: сюда будут приходить новые сообщения и задачи.', 'Telegram is connected: new messages and tasks will come there.')
        : en('Подключите Telegram-бот Qevo, чтобы не пропускать новые сообщения и задачи, когда вы не за компьютером. Туда же будут приходить советы по работе в Qevo.',
          "Connect the Qevo Telegram bot so you don't miss new messages and tasks when you're away from your computer. You'll also get tips on working in Qevo there.")}
      footer={linked
        ? <Button variant="primary" onClick={() => void finish()}>{en('Готово', 'Done')}</Button>
        : <>
          <Button variant="ghost" onClick={() => void later()}>{en('Позже', 'Later')}</Button>
          <Button variant="primary" onClick={() => void connect()} disabled={waiting}>{waiting ? en('Жду подключения…', 'Waiting…') : en('Подключить Telegram', 'Connect Telegram')}</Button>
        </>}>
      {waiting && <p className="dim" style={{ marginTop: 0 }}>{en('В Telegram нажмите «Запустить» — бот подключится сам.', 'In Telegram, tap “Start” and the bot will connect.')}</p>}
      {err && <div className="error-text">{err}</div>}
      <details style={{ marginTop: 12 }} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary style={{ cursor: 'pointer', color: 'var(--accent)' }}>{en('Удобнее переписываться с нами в WhatsApp?', 'Prefer to chat with us on WhatsApp?')}</summary>
        {saved ? <p>{en('Сохранили, спасибо!', 'Saved, thank you!')}</p> : (
          <form onSubmit={submit}>
            <p className="dim" style={{ marginTop: 6 }}>
              {en('Оставьте номер, если вам так удобнее. Вопрос можно задать и сейчас: ', 'Leave your number if that works better for you. Questions right now? Message ')}
              <a href={care} target="_blank" rel="noopener noreferrer">@qevo_care_ru</a>
            </p>
            <div className="field">
              <label htmlFor="tg-offer-wa">{linked ? en('Номер WhatsApp', 'WhatsApp number') : en('Номер WhatsApp или ник в Telegram', 'WhatsApp number or Telegram handle')}</label>
              <input id="tg-offer-wa" className="input" value={contact} onChange={(e) => setContact(e.target.value)} maxLength={80} autoComplete="tel" />
            </div>
            <Button type="submit" variant="outline" size="sm" disabled={busy || !contact.trim()}>{en('Сохранить', 'Save')}</Button>
            <p className="dim" style={{ fontSize: 12 }}>
              {en('Нажимая «Сохранить», вы соглашаетесь на обработку персональных данных по ', 'By tapping Save you agree to our ')}
              <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">{en('политике конфиденциальности', 'Privacy Policy')}</a>
            </p>
          </form>
        )}
      </details>
    </Dialog>
  );
}
