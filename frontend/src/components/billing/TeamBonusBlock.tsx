import { useEffect, useState } from 'react';
import { request } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { Icon } from '../Icon';
import { InviteTeamDialog } from '../InviteTeamDialog';
import { dayMonth } from '../../lib/tg-bonus';
import type { BillingView } from '../../lib/billing-api';
import './billing.css';

/** Условия акции на сайте (#5194). */
const TERMS = 'https://qevo.one/akcii/plus-mesyac-za-komandu/';
/** #5195 (11.12): что засчитывается — прямо, без «начал работать». */
const RULE = 'Засчитываются коллеги, которые приняли приглашение и сами написали сообщение, комментарий или создали задачу. Владелец и клиенты не в счёт, бонус один раз на пространство.';
const peopleWord = (n: number) => { const a = n % 100; const b = n % 10; return a > 10 && a < 20 ? 'человек' : b >= 2 && b <= 4 ? 'человека' : 'человек'; };
/** #5195 (14.12): «остался 1 человек», «осталось 2 человека», «осталось 5 человек» (21 — «остался»). */
export const leftPhrase = (n: number) => `${n % 10 === 1 && n % 100 !== 11 ? 'остался' : 'осталось'} ${n} ${peopleWord(n)}`;

/**
 * Акция «+1 месяц за команду» (Борис, чат 10.11; #5194): 6 коллег, не считая владельца, — и
 * месяц бесплатно, один раз, к пробному или оплаченному сроку. Засчитываются только принявшие
 * приглашение, вошедшие и сделавшие в QEVO хоть что-то (правило — billing.repository).
 *
 * view="team" — блок в «Команда и пространство» (п. 3): прогресс, «Пригласить коллег»,
 * «Скопировать ссылку», «Условия акции»; после начисления — одна строка «Бонус получен ДД.ММ».
 * view="billing" — строка в «Тариф и оплата» (п. 6): начислен или сколько осталось, новая дата.
 */
export function TeamBonusBlock({ bonus, canInvite, onChanged, view = 'billing', onInvite, onCopyLink, link = true }: {
  bonus: NonNullable<BillingView['teamBonus']>;
  canInvite: boolean;
  onChanged: () => void;
  view?: 'team' | 'billing';
  /** «Пригласить коллег» — то же окно, что «+ Добавить людей»; нет — своё окно приглашений */
  onInvite?: () => void;
  /** «Скопировать ссылку» — ссылка-приглашение в пространство */
  onCopyLink?: () => void;
  /** «Знакомой команде — ссылка на сайт»: с запуском #5755 её заменяет блок про компании */
  link?: boolean;
}) {
  const [inviteOpen, setInviteOpen] = useState(false);
  // #4863: ссылка для знакомой команды через сайт — qevo.one/?invite=<код> (?ref= — только у партнёров, #5175)
  const [ref, setRef] = useState<{ url: string; joined: number } | null>(null);
  useEffect(() => {
    if (view !== 'billing' || !link) return;
    void request<{ url: string; joined: number }>('GET', '/me/referral-link').then(setRef).catch(() => undefined);
  }, [view, link]);
  const copyRef = async () => {
    if (!ref) return;
    try { await navigator.clipboard.writeText(ref.url); toastSaved('Ссылка скопирована', ref.url); }
    catch { window.prompt('Скопируйте ссылку:', ref.url); }
  };
  const invited = Math.min(bonus.invited, bonus.need);
  const left = Math.max(0, bonus.need - bonus.invited);
  const invite = () => (onInvite ? onInvite() : setInviteOpen(true));
  const dialog = inviteOpen && <InviteTeamDialog onClose={() => setInviteOpen(false)} onDone={() => { setInviteOpen(false); onChanged(); }} />;
  // #5195 (11.12): кто принял приглашение, но ещё не засчитан — иначе «осталось пригласить» сбивало с толку
  const pend = bonus.pending ?? [];
  const more = Math.max(0, (bonus.pendingTotal ?? pend.length) - pend.length);
  const pendingLine = pend.length
    ? `Ещё не засчитаны: ${pend.join(', ')}${more ? ` и ещё ${more}` : ''}. Они приняли приглашение, но пока ничего не написали и не создали задач.`
    : '';
  const granted = bonus.grantedAt ? new Date(bonus.grantedAt).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }) : '';

  if (view === 'team') {
    if (bonus.grantedAt) {
      return (
        <div className="drawer-section team-bonus team-bonus-done">
          <Icon name="check-circle" size={14} /> Бонус «+1 месяц за команду» получен {granted}{bonus.until ? `, ${bonus.paid ? 'срок продлён' : 'QEVO бесплатно'} до ${dayMonth(bonus.until)}` : ''}. Акция действует один раз на пространство.
        </div>
      );
    }
    return (
      <div className="drawer-section team-bonus" style={{ border: '1px solid var(--accent)', borderRadius: 'var(--radius)', padding: 12 }}>
        <b>Пригласите {bonus.need} коллег и получите +1 месяц QEVO бесплатно</b>
        <div className="team-bonus-bar" role="progressbar" aria-valuemin={0} aria-valuemax={bonus.need} aria-valuenow={invited} aria-label="Коллег в команде по акции">
          <span style={{ width: `${Math.min(100, Math.round((invited / bonus.need) * 100))}%` }} />
        </div>
        <p style={{ margin: '6px 0 4px' }}>
          <b>В команде {invited} из {bonus.need}.</b>{left ? ` До бонуса ${leftPhrase(left)}.` : ''}
        </p>
        {pendingLine && <p className="dim" style={{ margin: '0 0 4px', fontSize: 13 }}>{pendingLine}</p>}
        <p className="dim" style={{ margin: '0 0 8px', fontSize: 13 }}>{RULE}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {canInvite && <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={invite}>Пригласить коллег</button>}
          {canInvite && onCopyLink && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={onCopyLink}>Скопировать ссылку</button>}
          <a className="dim" href={TERMS} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>Условия акции</a>
        </div>
        {dialog}
      </div>
    );
  }

  return (
    <div className="drawer-section">
      <div className="drawer-section-title">Бонус «+1 месяц за команду»</div>
      {bonus.grantedAt ? (
        <p style={{ margin: 0 }}>
          <Icon name="check-circle" size={14} /> Бонус «+1 месяц за команду» начислен {granted}{bonus.until ? `: срок продлён до ${dayMonth(bonus.until)}` : ''}.
        </p>
      ) : (
        <>
          <p style={{ margin: '0 0 6px' }}>
            Бонус «+1 месяц за команду»: в команде {invited} из {bonus.need}{left ? `, до бонуса ${leftPhrase(left)}` : ''}. Месяц добавится сам к пробному периоду или к оплаченному сроку.{' '}
            <a href={TERMS} target="_blank" rel="noreferrer">Условия акции</a>
          </p>
          {pendingLine && <p className="dim" style={{ margin: '0 0 6px', fontSize: 13 }}>{pendingLine}</p>}
          <p className="dim" style={{ margin: '0 0 6px', fontSize: 13 }}>{RULE}</p>
          {canInvite && (
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={invite}>
              <Icon name="users" size={14} /> Пригласить коллег
            </button>
          )}
        </>
      )}
      {ref && (
        <p className="dim" style={{ margin: '8px 0 0', fontSize: 13 }}>
          Знакомой команде — ссылка на сайт: <a href={ref.url} target="_blank" rel="noreferrer">{ref.url.replace('https://', '')}</a>{' '}
          <button type="button" className="link-btn" onClick={() => void copyRef()}>Скопировать</button>
          {ref.joined > 0 ? ` · по ней уже зарегистрировались: ${ref.joined}` : ''}
        </p>
      )}
      {dialog}
    </div>
  );
}
