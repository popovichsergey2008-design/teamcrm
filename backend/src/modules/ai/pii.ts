/**
 * Маскирование PII (master → Data Masking; Этап 3, Шаг 3.2).
 * Заменяет e-mail, телефоны, пароли/секреты и длинные числовые
 * последовательности (карты) плейсхолдерами ДО отправки текста во внешний LLM.
 * Чистая функция — покрыта unit-тестами; egress в ai.service неотключаем.
 */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/**
 * #5606: официальная почта QEVO — не чьи-то личные данные: её бот называет клиенту целиком.
 * Список точный, а не «всё на домене»: на @qevo.one есть и ящики сотрудников.
 */
const PUBLIC_EMAILS = new Set(['info@qevo.one']);
// "пароль: X" / "password is X" / "pin 1234"
// без \b: в JS \b опирается на ASCII \w и не работает с кириллицей ("пароль")
// #5341 п. 5: только целое слово (не «pin» в «Helping», «opinion») и только со значением:
// после подписи «:», «=», «—», «is», «это» — или само значение с цифрой («pin 1234»). Раньше
// справка EN теряла слова: «log in with your email and password» → «… and [SECRET]».
const SECRET = /(?<![\p{L}\d])(парол[а-яё]*|password|passwd|pwd|пин[\s-]?код|pin)(?![\p{L}])(?:\s*(?:[:=]|—|-(?=\s)|\bis\b|это)\s*(\S+)|\s+(?=\S*\d)\S{4,})/giu;
/**
 * #5666: слова, которыми о пароле рассказывают, а не называют его: «An app password is not your
 * regular email password», «Forgot password: where to click». Список закрытый: незнакомое слово
 * после подписи по-прежнему прячем — пароль бывает и обычным словом.
 */
const PROSE = new Set((
  'a an the not no never now also only still too your my our their his her its this that same different separate required needed optional missing '
  + 'wrong incorrect invalid correct expired empty weak strong safe stored sent saved hidden shown changed reset set where how what when why who if and or '
  + 'to for from in on at by with it you we they enter use see click open create check choose ask '
  + 'не нет уже ещё еще только тоже ваш ваша мой наш этот тот такой другой отдельный обязателен обязательно нужен нужно можно нельзя неверный неправильный '
  + 'истёк истек устарел пустой хранится где как что когда почему кто если и или а но для от в на из по с у к вы он она мы они введите откройте нажмите проверьте'
).split(' '));
const isProse = (v: string | undefined): boolean => !!v && PROSE.has(v.replace(/^[«"“(]+|[.,;:!?)»"”]+$/gu, '').toLowerCase());
// длинные числовые последовательности (телефоны/карты/счета) с любыми разделителями;
// решение PHONE vs NUMBER принимается по числу цифр в функции-заменителе
const NUMRUN = /\+?\d[\d\s\-()]{7,}\d/g;

/**
 * #5191: телефон — только с кодом страны (+…, 10–13 цифр) или российский из 11 цифр
 * с 7 или 8 в начале. Раньше телефоном считалась любая цепочка из 10–12 цифр, и номера
 * пунктов уходили в модель как [PHONE] — цитата из ответа модели уже не сходилась.
 */
function isPhone(run: string, digits: number): boolean {
  if (run.startsWith('+')) return digits >= 10 && digits <= 13;
  return digits === 11 && /^[78]/.test(run);
}

/** Перечень чисел через пробел или запятую с короткими группами — пункты, id, минуты. */
function isNumberList(run: string): boolean {
  const groups = run.split(/[\s,;]+/).filter(Boolean);
  return groups.length >= 3 && groups.some((g) => g.replace(/\D/g, '').length <= 2) && !/[()]/.test(run);
}

export interface MaskResult {
  masked: string;
  counts: { email: number; phone: number; secret: number; number: number };
}

export function maskPII(input: string): MaskResult {
  let email = 0;
  let phone = 0;
  let secret = 0;
  let number = 0;
  let text = input;

  text = text.replace(SECRET, (m: string, _label: string, value: string | undefined) => {
    if (isProse(value)) return m;
    secret++;
    return '[SECRET]';
  });
  text = text.replace(EMAIL, (m) => {
    if (PUBLIC_EMAILS.has(m.toLowerCase().replace(/\.+$/, ''))) return m;
    email++;
    return '[EMAIL]';
  });
  text = text.replace(NUMRUN, (m) => {
    const digits = (m.match(/\d/g) || []).length;
    if (digits < 10) return m; // короткие числа (id задач, минуты) не трогаем
    if (isPhone(m, digits)) {
      phone++;
      return '[PHONE]';
    }
    // #5191: «5 9 13 19 23 24» — номера пунктов, а не телефон и не карта
    if (isNumberList(m)) return m;
    if (digits >= 13) {
      number++;
      return '[NUMBER]';
    }
    return m;
  });

  return { masked: text, counts: { email, phone, secret, number } };
}
