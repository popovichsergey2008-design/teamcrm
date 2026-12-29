import { useEffect, useState, type MouseEvent } from 'react';
import { enLegalUrl, isRuBuild } from '../../lib/region';
import { LEGAL } from '../../legal';

/** Документы сайта (#4680) — тексты живут на qevo.one, здесь только ссылки. */
const SITE = 'https://qevo.one/legal';

/**
 * Согласия при регистрации (#4675, #4680) — на всех формах, где заводится аккаунт.
 *
 * Как в форме сайта qevo.one, две галочки: условия оферты и соглашений с политикой и
 * отдельно — согласие на обработку персональных данных (по закону его дают отдельно).
 * `checked` — обе отмечены; без них кнопка регистрации неактивна, а сервер ответит 400.
 *
 * Политика конфиденциальности — своя страница `/legal/privacy`: щелчок открывает её окном
 * поверх формы, заполненное не теряется. Остальное — на сайте, в новой вкладке.
 */
export function PolicyCheck({ checked, onChange, initial, missing }: {
  checked: boolean; onChange: (v: boolean) => void;
  /** #5247: галочки, отмеченные в лёгкой форме до загрузки приложения */
  initial?: { terms: boolean; pd: boolean };
  /** #5707: кнопку уже нажали — под неотмеченной галочкой написать, что она нужна */
  missing?: boolean;
}) {
  // #5259 п. 8: за рубежом — без галочек 152-ФЗ: строка согласия с английскими документами qevo.app
  const foreign = !isRuBuild();
  useEffect(() => { if (foreign && !checked) onChange(true); }, [foreign, checked, onChange]);
  const [terms, setTerms] = useState(checked || !!initial?.terms);
  const [pd, setPd] = useState(checked || !!initial?.pd);
  const set = (t: boolean, p: boolean) => { setTerms(t); setPd(p); onChange(t && p); };
  const need = <div className="error-text" role="alert" style={{ margin: '0 0 8px' }}>Отметьте галочку выше, чтобы продолжить</div>;
  const show = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    void import('./LegalOverlay').then((m) => m.openLegal('privacy')).catch(() => window.open(LEGAL.privacy.path, '_blank'));
  };
  const site = (path: string, text: string) => <a href={`${SITE}/${path}/`} target="_blank" rel="noopener">{text}</a>;
  if (foreign) {
    return (
      <p className="dim" style={{ fontSize: 13, lineHeight: 1.45, margin: '6px 0 8px' }}>
        By continuing, you agree to the <a href={enLegalUrl('terms')} target="_blank" rel="noopener">Terms of Service</a> and
        confirm you have read the <a href={enLegalUrl('privacy')} target="_blank" rel="noopener">Privacy Policy</a>.
      </p>
    );
  }
  return (
    <>
      <label className="policy-check">
        <input type="checkbox" checked={terms} onChange={(e) => set(e.target.checked, pd)} required />
        <span>
          Принимаю условия {site('offer', 'Публичной оферты')}, {site('terms', 'Пользовательского соглашения')},{' '}
          {site('license', 'Лицензионного соглашения')} и{' '}
          <a href={LEGAL.privacy.path} target="_blank" rel="noopener" onClick={show}>Политики конфиденциальности</a>
        </span>
      </label>
      {missing && !terms && need}
      <label className="policy-check">
        <input type="checkbox" checked={pd} onChange={(e) => set(terms, e.target.checked)} required />
        <span>Даю {site('consent', 'согласие на обработку моих персональных данных')}</span>
      </label>
      {missing && !pd && need}
    </>
  );
}
