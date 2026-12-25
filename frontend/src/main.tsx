import React, { lazy, Suspense } from 'react';
import { installEnClock } from './lib/en-clock';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/inter';
import './index.css';
import './app.css';
import './ui.css';
// мобильный аудит 21.12 (#5425–#5434): правки для телефона — отдельным файлом, только на узком экране (не в бюджете первого экрана)
if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 720px)').matches) void import('./mobile.css');
import { App } from './App';
import { apiUrl } from './lib/origin';
import { AuthProvider } from './state/auth';
import { initTheme } from './lib/theme';
import { initFontScale } from './lib/font-scale';
import { initRouter } from './lib/router';
import { startMetrika } from './lib/metrika';
import { unlockAudio } from './lib/sound';
import { preloadFeedback } from './lib/feedback';
import { platform, platformKind, setPlatformBridge } from './platform';
import { installSupportErrorCapture } from './lib/support-context';
import { installChunkRecovery } from './lib/chunk-recovery';
import { ScreenBoundary } from './components/ScreenBoundary';

installEnClock();

const TgApp = lazy(() => import('./tg/TgApp'));
// запись по ссылке (#4787): страница для гостя без входа — своим лёгким куском
const BookingApp = lazy(() => import('./booking/BookingApp'));
// согласование результата клиентом (#4798 §19): без входа, своим куском
const ShareApp = lazy(() => import('./share/ShareApp'));
// #4902 п. 15: клиент в чате без регистрации — `/cc/<ссылка>`, своим куском
const ClientChatApp = lazy(() => import('./client-chat/ClientChatApp'));

initTheme(); // до первой отрисовки: иначе тёмная тема мигнёт светлым
initFontScale(); // тоже до отрисовки: увеличенный шрифт не должен моргать обычным
startMetrika(); // сразу (#5409) и до первой смены адреса: визит с сайта продолжается здесь (#5175)
initRouter(); // адрес должен быть разобран до первого рендера, иначе экран мигнёт разделом по умолчанию
unlockAudio(); // браузер не даст звучать до первого касания страницы — готовимся заранее
preloadFeedback(); // звуки и движения действий (ТЗ-23) — на первом касании, не в стартовой сборке
installSupportErrorCapture(); // сбои окна — в контекст обращения в службу заботы
installChunkRecovery(); // кусок старой сборки не загрузился после выкладки — обновиться самим (14.10)
window.setTimeout(() => { void import('./lib/launch-ping').then((m) => m.pingLaunch()); }, 5000); // учёт установок (§5.3), не в стартовой сборке

/*
  Мост в ОС подменяется ДО первого рендера (ТЗ-9).

  В оболочке Capacitor токены лежат в Keychain/Keystore, и поднять их в память надо
  раньше, чем AuthProvider спросит «есть ли сессия» — иначе человек на каждом
  запуске видел бы экран входа. Код оболочки грузится динамически и только в этом
  режиме: в веб-бандл Capacitor не попадает.
*/
/**
 * Сбой JS в оболочке — на сервер, в ту же ленту, что и нативные падения (волна 12).
 * Белый экран на телефоне человеку не объяснить, а нам без стека не починить.
 * Только в Capacitor: в браузере есть консоль и служба заботы с контекстом.
 */
function reportShellCrash(where: string, e: unknown): void {
  if (platformKind() !== 'capacitor') return;
  const err = e as { message?: string; stack?: string } | undefined;
  const stack = `${where}: ${err?.stack ?? err?.message ?? String(e)}`.slice(0, 15_000);
  try {
    // адрес сервера — из сборки (lib/origin): с 26.10 это app.qevo.one
    void fetch(apiUrl('/api/mobile/crash'), {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appVersion: `js ${platform.info().bundleVersion}`, device: platform.info().model ?? undefined, os: navigator.userAgent.slice(0, 40), stack, at: new Date().toISOString() }),
    });
  } catch { /* нет сети — молчим */ }
}

async function boot(): Promise<void> {
  if (platformKind() === 'capacitor') {
    const { capacitorBridge } = await import('./platform/capacitor');
    setPlatformBridge(capacitorBridge);
    await platform.secureStorage.ready();
    window.addEventListener('error', (ev) => reportShellCrash('window.error', ev.error ?? ev.message));
    window.addEventListener('unhandledrejection', (ev) => reportShellCrash('unhandledrejection', (ev as PromiseRejectionEvent).reason));
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      {/* шторка Telegram (#4619): своя лёгкая оболочка без входа CRM, отдельным куском */}
      {location.pathname.startsWith('/tg/') ? <ScreenBoundary full><Suspense fallback={null}><TgApp /></Suspense></ScreenBoundary>
        : location.pathname.startsWith('/book/') ? <ScreenBoundary full><Suspense fallback={null}><BookingApp /></Suspense></ScreenBoundary>
        : location.pathname.startsWith('/r/') ? <ScreenBoundary full><Suspense fallback={null}><ShareApp /></Suspense></ScreenBoundary>
        : location.pathname.startsWith('/cc/') ? <ScreenBoundary full><Suspense fallback={null}><ClientChatApp /></Suspense></ScreenBoundary> : (
        <AuthProvider>
          <ScreenBoundary full>
            <App />
          </ScreenBoundary>
        </AuthProvider>
      )}
    </React.StrictMode>,
  );
}

boot().catch((e) => { reportShellCrash('boot', e); throw e; });
