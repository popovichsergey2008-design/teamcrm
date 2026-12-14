/*
  #5247: форма регистрации из index.html — видна до загрузки приложения. Страница
  регистрации при первом показе забирает из неё введённое и убирает её. Если
  человек уже нажал «Начать бесплатно», `submit` — отправить сразу.
*/
export interface PreRegister { email: string; password: string; terms: boolean; pd: boolean; submit: boolean }

const box = () => (typeof document === 'undefined' ? null : document.getElementById('pre-reg'));

/** Что успели ввести в лёгкой форме; null — её не было (или она уже убрана). */
let taken: PreRegister | null | undefined;
export function takePreRegister(): PreRegister | null {
  if (taken !== undefined) return taken; // повторный вызов (строгий режим React) — то же самое
  const el = box();
  if (!el) return (taken = null);
  const shown = !el.hidden;
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null);
  const out: PreRegister = {
    email: val('pre-email')?.value.trim() ?? '',
    password: val('pre-pass')?.value ?? '',
    terms: !!val('pre-terms')?.checked,
    pd: !!val('pre-pd')?.checked,
    submit: el.getAttribute('data-submit') === '1',
  };
  el.remove();
  return (taken = shown ? out : null);
}

/** Убрать лёгкую форму, если страница регистрации так и не открылась (человек уже вошёл). */
export function dropPreRegister(): void {
  box()?.remove();
}
