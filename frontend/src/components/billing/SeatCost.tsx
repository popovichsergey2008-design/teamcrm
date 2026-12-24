import { useEffect, useState } from 'react';
import { billingApi, type BillingView } from '../../lib/billing-api';
import { IS_EN, money } from '../../lib/locale';

const rub = (n: number) => (IS_EN ? money(n) : `${n.toLocaleString('ru-RU')} ₽`);
const day = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });

/**
 * #5595, п. 7: приглашая коллегу, видно, сколько он добавит к счёту и с какого дня. Доплаты
 * посреди оплаченного срока нет: люди считаются при следующей оплате (billing.service, checkout).
 */
export default function SeatCost({ adding = 1 }: { adding?: number }) {
  const [v, setV] = useState<BillingView | null>(null);
  useEffect(() => { void billingApi.view().then(setV).catch(() => undefined); }, []);
  const plan = v?.plan?.perMember ? v.plan : v?.plans.find((p) => p.perMember);
  if (!v || v.complimentary || !plan) return null;
  const n = Math.max(1, adding);
  const year = plan.priceYear != null ? Math.round(plan.priceYear / 12) : null;
  const price = `${rub(plan.price * n)} в месяц${year ? ` (${rub(year * n)} при оплате за год)` : ''}`;
  const free = (v.seats ?? 0) - v.members;
  const who = n > 1 ? `Коллеги (${n}) добавят` : 'Каждый коллега добавит';
  return (
    <p className="dim tpl-hint" role="note" style={{ margin: '4px 0' }}>
      {v.paymentsOff ? `Сейчас приглашать можно бесплатно. Когда подключим оплату: ${who.toLowerCase()} к счёту ${price}.`
        : v.status === 'TRIAL' && v.until ? `До ${day(v.until)} — бесплатно, идёт пробный период. С этого дня: ${who.toLowerCase()} к счёту ${price}.`
          : v.status === 'ACTIVE' && v.until ? (free >= n ? `Есть оплаченные места: ${free}. Доплачивать не нужно до ${day(v.until)}.` : `До ${day(v.until)} доплаты нет. Со следующей оплаты: ${who.toLowerCase()} к счёту ${price}.`)
            : `${who} к счёту ${price} — с ближайшей оплаты.`}
    </p>
  );
}
