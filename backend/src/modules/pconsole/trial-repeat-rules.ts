/**
 * #5687: похоже ли новое пространство на второй пробный период того же человека.
 *
 * Отметка — подсказка владельцу платформы: никого не блокируем и пробный не урезаем.
 * Одного сильного признака хватает, средних нужно два. Общий интернет-адрес не признак:
 * в одном офисе он у всех один.
 */
export interface RepeatProfile {
  id: string; name: string; createdAt: Date; trialEndsAt: Date;
  /** люди с ролью владельца: признаки человека берём только у них */
  emails: string[]; phones: string[]; telegrams: string[]; browsers: string[];
  /** остальные участники и приглашённые */
  colleagues: string[]; sites: string[];
}
export type ReasonCode = 'phone' | 'telegram' | 'browser' | 'email' | 'name' | 'site' | 'colleagues' | 'tasks';
export interface RepeatReason { code: ReasonCode; strong: boolean; count?: number }
export interface RepeatMatch { tenantId: string; name: string; trialEndsAt: string; reasons: RepeatReason[] }

/** Столько одинаковых названий задач — уже «много». */
export const SAME_TASKS = 5;

const YANDEX = /^(yandex\.(ru|com|by|kz|ua)|ya\.ru)$/;
/** Одна почта, записанная по-разному: регистр, «+метка», точки у Gmail, точка вместо дефиса у Яндекса. */
export function mailKey(email: string | null | undefined): string | null {
  const m = String(email ?? '').trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+\.[^@\s]+)$/);
  if (!m) return null;
  let [, local, host] = m;
  local = local.replace(/\+.*$/, '');
  if (host === 'googlemail.com') host = 'gmail.com';
  if (host === 'gmail.com') local = local.replace(/\./g, '');
  if (YANDEX.test(host)) { host = 'yandex.ru'; local = local.replace(/\./g, '-'); }
  return local ? `${local}@${host}` : null;
}

/** Последние 10 цифр: «8 926…» и «+7 926…» — один номер. */
export function phoneKey(phone: string | null | undefined): string | null {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}

/** Названия, которые система ставит сама или ставят все подряд. */
const COMMON_NAMES = new Set(['моё пространство', 'мое пространство', 'my workspace', 'моя компания', 'my company', 'компания', 'команда', 'тест', 'test', 'работа', 'учёба', 'учеба']);
const LEGAL = new Set(['ооо', 'ип', 'ао', 'llc', 'inc', 'ltd']);
const nameKey = (n: string) => n.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter((w) => w && !LEGAL.has(w)).join(' ');
export function similarName(a: string, b: string): boolean {
  if ([a, b].some((x) => COMMON_NAMES.has(x.trim().toLowerCase()))) return false;
  const x = nameKey(a); const y = nameKey(b);
  if (x.length < 4 || y.length < 4) return false;
  if (x === y) return true;
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  if (s.length >= 6 && ` ${l} `.includes(` ${s} `)) return true;
  return s.length >= 6 && l.length - s.length <= 1 && oneEdit(s, l);
}
/** Отличие в одну букву. */
function oneEdit(s: string, l: string): boolean {
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(s.length === l.length ? i + 1 : i) === l.slice(i + 1);
}

const SERVICE_SITES = /(^|\.)(google\.[a-z]+|youtube\.com|yandex\.[a-z]+|ya\.ru|github\.com|figma\.com|notion\.so|notion\.site|trello\.com|bitrix24\.[a-z]+|t\.me|telegram\.org|vk\.com|qevo\.(one|app)|anthill\.team|example\.com|dropbox\.com|miro\.com|whatsapp\.com|instagram\.com|facebook\.com|mail\.ru|gmail\.com|icloud\.com|outlook\.com)$/;
/** Адреса сайтов из текста проекта; почтовые и общие сервисы не считаются. */
export function sitesOf(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of String(text ?? '').toLowerCase().matchAll(/(^|[^\w@.а-яё-])(?:https?:\/\/)?(?:www\.)?((?:[a-zа-яё0-9-]+\.)+(?:ru|рф|com|net|org|online|site|store|shop|pro|io|app|one|dev|su|by|kz|uk|de|us|co|info|biz|team|space))(?![\wа-яё-])/giu)) {
    if (!SERVICE_SITES.test(m[2])) out.add(m[2]);
  }
  return [...out];
}

const common = (a: string[], b: string[]) => { const s = new Set(b); return new Set(a.filter((x) => s.has(x))).size; };

/** Что совпало у нового пространства с прежним. Пусто — отметки нет. */
export function repeatReasons(fresh: RepeatProfile, old: RepeatProfile, sameTasks = 0): RepeatReason[] {
  const strong: RepeatReason[] = []; const medium: RepeatReason[] = [];
  if (common(fresh.phones, old.phones)) strong.push({ code: 'phone', strong: true });
  if (common(fresh.telegrams, old.telegrams)) strong.push({ code: 'telegram', strong: true });
  if (common(fresh.browsers, old.browsers)) strong.push({ code: 'browser', strong: true });
  if (common(fresh.emails, old.emails)) strong.push({ code: 'email', strong: true });
  if (similarName(fresh.name, old.name)) medium.push({ code: 'name', strong: false });
  const sites = common(fresh.sites, old.sites); if (sites) medium.push({ code: 'site', strong: false, count: sites });
  const people = common(fresh.colleagues, old.colleagues); if (people) medium.push({ code: 'colleagues', strong: false, count: people });
  if (sameTasks >= SAME_TASKS) medium.push({ code: 'tasks', strong: false, count: sameTasks });
  return strong.length || medium.length >= 2 ? [...strong, ...medium] : [];
}

/** Отметки для всех пространств: каждое сравнивается только с теми, что созданы раньше него. */
export function findRepeats(all: RepeatProfile[], tasks: Map<string, number>, dismissed: Set<string>): Record<string, RepeatMatch[]> {
  const list = [...all].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || Number(a.id) - Number(b.id));
  const out: Record<string, RepeatMatch[]> = {};
  list.forEach((fresh, i) => {
    for (const old of list.slice(0, i)) {
      if (dismissed.has(`${fresh.id}:${old.id}`)) continue;
      const reasons = repeatReasons(fresh, old, tasks.get(`${fresh.id}:${old.id}`) ?? tasks.get(`${old.id}:${fresh.id}`) ?? 0);
      if (reasons.length) (out[fresh.id] ??= []).push({ tenantId: old.id, name: old.name, trialEndsAt: old.trialEndsAt.toISOString(), reasons });
    }
  });
  return out;
}
