import { openAiKeys } from '../lib/ai-keys';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { useAuth } from '../state/auth';

type Limit = Awaited<ReturnType<typeof api.aiLimit>>;
const num = (n: number) => Math.round(n).toLocaleString('ru-RU');
const dayMonth = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '1-го числа');

/**
 * Лимит ИИ в тарифе (#4779, п. 6.6; #5194 п. 10–11): «Использовано N из 1 000 000 · обновится
 * ДД.ММ» и состояние «лимит закончился» с кнопкой «Подключить ключ». Со своим ключом лимита
 * нет; у пространства площадки — тоже, это говорим словами, а не прячем шкалу молча.
 */
export function AiLimitBar() {
  const { user } = useAuth();
  const [l, setL] = useState<Limit | null>(null);
  useEffect(() => { api.aiLimit().then(setL).catch(() => undefined); }, []);
  if (!l) return null;
  const title = <div className="drawer-section-title">ИИ в тарифе: 1 000 000 токенов в месяц на пространство</div>;
  if (l.own || l.platform || !l.tokensLimit) {
    return (
      <div className="drawer-section">
        {title}
        <p className="dim" style={{ margin: 0, fontSize: 13 }}>
          {l.own
            ? 'Подключён ваш ключ нейросети: ИИ работает с него и оплачивается напрямую, лимита QEVO нет.'
            : 'У этого пространства лимита нет.'}
        </p>
      </div>
    );
  }
  const pct = Math.min(100, Math.round((l.tokensUsed / l.tokensLimit) * 100));
  const over = (l.forecast ?? 0) > l.tokensLimit;
  const done = !l.allowed || l.tokensUsed >= l.tokensLimit;
  const reset = dayMonth(l.resetsAt);
  return (
    <>
      <div className="drawer-section">
        {title}
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Израсходовано лимита ИИ"
          style={{ height: 8, borderRadius: 4, background: 'var(--hover)', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: done ? 'var(--warn)' : pct >= 80 ? 'var(--warn)' : 'var(--accent)' }} />
        </div>
        <div className="dim" style={{ fontSize: 13, marginTop: 6 }}>
          Использовано {num(Math.min(l.tokensUsed, l.tokensLimit))} из {num(l.tokensLimit)} · обновится {reset}
          {!done && l.forecast != null && over ? `. При нынешнем темпе лимита до ${reset} не хватит — заранее подключите свой ключ` : ''}
        </div>
      </div>
      {done && (
        <div className="drawer-section" role="status" style={{ border: '1px solid var(--warn)', borderRadius: 'var(--radius)', padding: 12 }}>
          <b>Лимит ИИ на этот месяц закончился</b>
          <p style={{ margin: '6px 0 10px' }}>
            Чтобы ИИ работал дальше, подключите свой ключ нейросети и оплачивайте её напрямую. Токены сверх лимита идут с вашего ключа, подписка QEVO не меняется. Без ключа ИИ-функции остановятся до {reset}, остальной QEVO работает.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {user?.role === 'owner'
              ? <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={openAiKeys}>Подключить ключ</button>
              : <span className="dim">Ключ подключает владелец компании.</span>}
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => navigate({ section: 'settings', tab: 'ai-usage' })}>Как это работает</button>
          </div>
        </div>
      )}
    </>
  );
}
