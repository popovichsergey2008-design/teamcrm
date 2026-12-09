import type { MouseEvent } from 'react';

/**
 * #5202: задача — настоящая ссылка. Адрес тот же, что у ссылок в комментариях и письмах:
 * по нему приложение открывается сразу на карточке задачи.
 */
export const taskHref = (projectId: string | number | null | undefined, taskId: string | number): string =>
  `/projects/${projectId ?? ''}/task/${taskId}`;

/**
 * Обычный клик левой кнопкой без Ctrl/Cmd/Shift/Alt — открываем задачу внутри приложения.
 * Остальное (новая вкладка, новое окно, колесо) отдаём браузеру: так задачи открываются пачкой.
 */
export function plainClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
}
