import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { noticeNeeded, noticeSeen, startVk } from '../../lib/metrika-signup';
import { isRuBuild } from '../../lib/region';

/*
  #5409: уведомление о cookie на экранах входа и регистрации — тот же текст и та же cookie
  qevo_cookie_notice, что на qevo.one: закрыли там — здесь не показываем. Стили на месте:
  CSS первого экрана упёрся в предел.
*/
const BOX: React.CSSProperties = {
  position: 'fixed', left: 12, right: 12, bottom: 12, zIndex: 50, maxWidth: 560, margin: '0 auto',
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '12px 14px',
  background: 'var(--bg-elev)', color: 'var(--text)', border: '1px solid var(--border)',
  borderRadius: 'var(--radius)', boxShadow: 'var(--shadow)', fontSize: 14,
};

export function ConsentBanner() {
  // #5259 п. 4: в зарубежной версии нет ни Метрики, ни пикселя VK — говорить не о чем
  const [open, setOpen] = useState(() => isRuBuild() && noticeNeeded());
  useEffect(() => { if (isRuBuild()) startVk(); }, []);
  // #5707: на телефоне плашка лежала поверх «Начать бесплатно», и прокрутить форму было некуда —
  // пока плашка открыта, оставляем под формой место по её высоте
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const screen = box.current?.parentElement;
    if (!open || !box.current || !screen) return;
    const fit = () => { screen.style.paddingBottom = `${(box.current?.offsetHeight ?? 0) + 24}px`; };
    fit();
    window.addEventListener('resize', fit);
    return () => { window.removeEventListener('resize', fit); screen.style.paddingBottom = ''; };
  }, [open]);
  if (!open) return null;
  return (
    <div ref={box} role="region" aria-label="Использование файлов cookie" style={BOX}>
      <span style={{ flex: '1 1 240px' }}>
        Мы используем cookie, Яндекс Метрику и пиксель VK, чтобы понимать, как работает сайт и реклама. Подробнее — в <a href="https://qevo.one/legal/cookies/" target="_blank" rel="noopener noreferrer">Политике cookie</a>.
      </span>
      <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => { noticeSeen(); setOpen(false); }}>Понятно</button>
    </div>
  );
}
