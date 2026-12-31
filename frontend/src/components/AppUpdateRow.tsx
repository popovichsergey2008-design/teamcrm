import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { api } from '../lib/api';
import { withStore } from '../lib/store-release';
import { compareVersions, mobileConfig, MobileConfig, setMobileConfig } from '../lib/mobile-config';
import { isNativeShell, platform } from '../platform';
import { toastSaved } from '../lib/notifications';

/** Открыть окно установки обновления (его держит App через useMobileConfig). */
export const UPDATE_OPEN_EVENT = 'teamcrm:update-open';

function day(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

/**
 * «Приложение» в панели разделов — только в приложении на телефоне (просьба заказчика).
 *
 * Видно, какая версия стоит и какой последний выпуск с датой. Кнопка одна и меняется
 * по положению дел: стоит последняя — «Обновить» (проверить, не вышло ли новое);
 * вышла новая, а у человека старая — «Запустить обновление» (скачать и поставить).
 * Раньше узнать о новой версии можно было только из окна, которое само всплывает
 * при запуске, — закрыл его, и до следующего запуска о нём не вспомнить.
 */
export function AppUpdateRow() {
  const [release, setRelease] = useState<MobileConfig['android']>(() => mobileConfig()?.android ?? null);
  const [busy, setBusy] = useState(false);
  const installed = platform.info().nativeVersion;

  // конфиг мог прийти уже после первой отрисовки — подхватываем
  useEffect(() => {
    if (release) return;
    const t = window.setInterval(() => {
      const r = mobileConfig()?.android;
      if (r) { setRelease(r); window.clearInterval(t); }
    }, 2000);
    return () => window.clearInterval(t);
  }, [release]);

  if (!isNativeShell()) return null;

  const behind = !!release && !release.store && !!installed && compareVersions(installed, release.latestNative) < 0;

  const check = async () => {
    setBusy(true);
    try {
      const c = await withStore(await api.mobileConfig());
      setMobileConfig(c);
      setRelease(c.android);
      const newer = !!c.android && !c.android.store && !!installed && compareVersions(installed, c.android.latestNative) < 0;
      // веб-часть обновляется отдельно, по воздуху (ТЗ-34, этап D)
      const web = newer ? null : await platform.appUpdate.check();
      if (newer) window.dispatchEvent(new Event(UPDATE_OPEN_EVENT));
      else if (web) toastSaved('Обновление интерфейса скачано', 'Применится, когда вы свернёте приложение');
      else toastSaved('У вас последняя версия', `QEVO ${installed?.split(' ')[0] ?? ''}`.trim());
    } catch {
      toastSaved('Не удалось проверить обновления', 'Проверьте связь и попробуйте ещё раз');
    } finally { setBusy(false); }
  };

  return (
    // 10.11: одной строкой — три строки подробностей занимали полменю; они — в подсказке
    <div
      className="app-update-row"
      title={`${release
        ? `Последнее обновление: ${release.latestNative}${release.publishedAt ? ` от ${day(release.publishedAt)}` : ''}${behind ? ' — не установлено' : ' — установлено'}`
        : 'Проверяем, есть ли обновления…'}
Интерфейс ${platform.info().bundleVersion}`}
    >
      <div className="app-update-text">
        <span className="app-update-title">
          <Icon name="download" size={14} /> Приложение {installed?.split(' ')[0] ?? ''}
          {behind && release && <span className="app-update-new"> · есть {release.latestNative}</span>}
        </span>
      </div>
      {behind ? (
        <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => window.dispatchEvent(new Event(UPDATE_OPEN_EVENT))}>
          Запуск обновления
        </button>
      ) : (
        <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => void check()} disabled={busy}>
          {busy ? 'Проверяю…' : 'Обновить'}
        </button>
      )}
    </div>
  );
}
