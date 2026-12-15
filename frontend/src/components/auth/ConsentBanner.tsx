import { useState } from 'react';
import { consent, ensureMetrika, setConsent } from '../../lib/metrika';
import { isRuBuild } from '../../lib/region';

/*
  #5039: баннер согласия на экранах входа и регистрации — как на qevo.one. Сайт уже
  спросил — молчим и уважаем его выбор; пришли сразу в приложение — спрашиваем здесь,
  ответ пишем в ту же cookie qevo_consent. Стили на месте: CSS первого экрана упёрся в предел.
*/
const BOX: React.CSSProperties = {
  position: 'fixed', left: 12, right: 12, bottom: 12, zIndex: 50, maxWidth: 560, margin: '0 auto',
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '12px 14px',
  background: 'var(--bg-elev)', color: 'var(--text)', border: '1px solid var(--border)',
  borderRadius: 'var(--radius)', boxShadow: 'var(--shadow)', fontSize: 14,
};

export function ConsentBanner() {
  // #5259 п. 4: в зарубежной версии нет ни Метрики, ни пикселя VK — спрашивать не о чем
  const [asked, setAsked] = useState(() => {
    if (!isRuBuild()) return true;
    const c = consent();
    if (c === 'all') ensureMetrika();
    return c !== null;
  });
  if (asked) return null;
  const pick = (v: 'all' | 'necessary') => { setConsent(v); setAsked(true); };
  return (
    <div role="dialog" aria-label="Cookie" style={BOX}>
      <span style={{ flex: '1 1 240px' }}>
        Cookie помогают работе сайта. <a href="/legal/privacy" target="_blank" rel="noopener noreferrer">Подробнее</a>. Принять — <a href="https://qevo.one/legal/metrics/" target="_blank" rel="noopener noreferrer">согласие на Метрику и пиксель VK</a>.
      </span>
      <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => pick('all')}>Принять</button>
      <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => pick('necessary')}>Только необходимые</button>
    </div>
  );
}
