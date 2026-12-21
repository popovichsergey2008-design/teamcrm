export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'teamcrm.theme';

/**
 * Тема оформления. Три состояния, а не два: «как в системе» — это отдельный выбор,
 * иначе человек, работающий по расписанию светлая/тёмная, вынужден переключать руками.
 * Явный выбор записывается в data-theme и перебивает системную настройку.
 */
export function getThemeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

const LIGHT_BAR = '#f5f1ea';
const DARK_BAR = '#172033';

/**
 * #5428 п. 9: цвет строки состояния телефона (время, батарея) — по теме приложения, а не системы.
 * В index.html два meta theme-color по prefers-color-scheme: при тёмной теме приложения и
 * светлой системе строка была бежевой над тёмным экраном. Явный выбор переписывает оба.
 */
function syncThemeColor(choice: ThemeChoice): void {
  const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  for (const m of metas) {
    const media = m.getAttribute('data-media') ?? m.getAttribute('media') ?? '';
    if (!m.hasAttribute('data-media')) m.setAttribute('data-media', media);
    if (choice === 'system') {
      if (media) m.setAttribute('media', media);
      m.content = /dark/.test(media) ? DARK_BAR : LIGHT_BAR;
    } else {
      m.removeAttribute('media');
      m.content = choice === 'dark' ? DARK_BAR : LIGHT_BAR;
    }
  }
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  syncThemeColor(choice);
}

export function setThemeChoice(choice: ThemeChoice): void {
  if (choice === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, choice);
  applyTheme(choice);
}

/** Вызывается до отрисовки, чтобы не мигало светлым при тёмной теме. */
export function initTheme(): void {
  applyTheme(getThemeChoice());
}
