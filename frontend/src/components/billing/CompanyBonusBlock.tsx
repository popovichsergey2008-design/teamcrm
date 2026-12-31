import { useEffect, useState } from 'react';
import { request } from '../../lib/api';
import type { CompanyBonus } from '../../lib/billing-api';
import { toastSaved } from '../../lib/notifications';
import { dayMonth } from '../../lib/tg-bonus';
import { Icon } from '../Icon';
import './billing.css';

/**
 * #5755: «Приведите в QEVO другую компанию» — вместо блока про 6 коллег. Владельцу и
 * руководителю: ссылка на регистрацию отдельного пространства и счётчик. Названий компаний и
 * людей здесь нет.
 */
export function CompanyBonusBlock({ bonus }: { bonus: CompanyBonus }) {
  const [url, setUrl] = useState('');
  useEffect(() => { void request<{ url: string }>('GET', '/me/referral-link').then((r) => setUrl(r.url)).catch(() => undefined); }, []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toastSaved('Ссылка скопирована', 'Отправьте её компании — она получит своё отдельное пространство'); }
    catch { window.prompt('Скопируйте ссылку:', url); }
  };
  return (
    <div className="drawer-section team-bonus company-bonus">
      <b>Приведите в QEVO другую компанию и получите 1 месяц бесплатно после её первой оплаты</b>
      {url && (
        <div className="company-bonus-link">
          <input className="input" readOnly value={url} aria-label="Ваша ссылка для другой компании" onFocus={(e) => e.target.select()} />
          <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void copy()}>Скопировать ссылку</button>
        </div>
      )}
      <p>По вашей ссылке зарегистрировалось компаний: <b>{bonus.registered}</b>, оплатило: <b>{bonus.paid}</b>.</p>
      {bonus.granted > 0 && (
        <p><Icon name="check-circle" size={14} /> Начислено месяцев: {bonus.granted}{bonus.lastUntil ? `. После последнего начисления — до ${dayMonth(bonus.lastUntil)}` : ''}.</p>
      )}
      {bonus.skipped > 0 && <p className="dim">Не засчитано: {bonus.skipped}.</p>}
      <p className="dim">За каждую новую компанию — ещё месяц. Не засчитываются ваши сотрудники, второе пространство той же компании и компании, которые уже работали в QEVO.</p>
    </div>
  );
}
