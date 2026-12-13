/**
 * #5190: русская это сборка или зарубежная (web.qevo.app). Английская сборка меняет
 * <html lang> при сборке (Dockerfile, LOCALE) — по нему и судим.
 * Галочки согласий (152-ФЗ) нужны только в РФ; за рубежом согласие — строкой под кнопкой.
 */
export const isRuBuild = (): boolean => (document.documentElement.lang || 'ru').slice(0, 2) === 'ru';

/** Документы зарубежной версии — на сайте qevo.app. */
export const EN_LEGAL = 'https://qevo.app/legal';
