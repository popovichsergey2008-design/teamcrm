/**
 * Справочник направлений и отделов для автораспределения задач (ТЗ-10, этап 3).
 *
 * Список закрытый и короткий намеренно. Свободный ввод здесь выглядит гибче, но
 * ломает главное: этот же список уходит в промпт как допустимые значения, и модель
 * должна выбирать ИЗ него, а не изобретать «fullstack-разработчик middle+». Что
 * человек называет «Разработчик» в должности — его дело; для подбора нужен признак,
 * который у всех означает одно и то же.
 *
 * Чистый модуль без зависимостей: одни и те же значения нужны и серверу, и промпту,
 * и проверкам.
 */

export const SKILLS = ['backend', 'frontend', 'fullstack', 'content', 'design', 'qa', 'analytics', 'other'] as const;
export type BaseSkill = (typeof SKILLS)[number];

/**
 * Направления других сфер (#5594): у стройки нет «бэкенда», у неё сметы и монтаж. Показываем
 * их только компаниям этих сфер (набор — в tenants.directions); в промпты моделям они не идут.
 */
export const EXTRA_LABEL = {
  estimates: 'Сметы', purchasing: 'Закупки', installation: 'Монтаж', acceptance: 'Приёмка',
  sales: 'Продажи', marketing: 'Маркетинг', finance: 'Финансы', clients: 'Работа с клиентами',
} as const;
export type ExtraSkill = keyof typeof EXTRA_LABEL;
/** Направление, которое компания вписала сама: код несёт название. */
export type OwnSkill = `own:${string}`;
export type Skill = BaseSkill | ExtraSkill | OwnSkill;
/** Код направления во входных данных: из списка или своё. */
export const SKILL_CODE = new RegExp(`^(?:${[...SKILLS, ...Object.keys(EXTRA_LABEL)].join('|')}|own:[^\\s,"'{}\\\\][^,"'{}\\\\]{1,39})$`, 'u');

/** Своё направление из слов человека; пусто или слишком коротко — null. */
export function ownSkill(label: string): OwnSkill | null {
  const t = String(label ?? '').replace(/[,"'{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return t.length < 2 ? null : `own:${t.charAt(0).toUpperCase()}${t.slice(1)}`;
}

/** Набор направлений по сфере, выбранной при первом входе, или отрасли компании. */
const BY_SPHERE: Record<string, Skill[]> = {
  it: ['backend', 'frontend', 'content', 'design', 'qa', 'analytics'],
  services: ['estimates', 'purchasing', 'installation', 'acceptance'],
  construction: ['estimates', 'purchasing', 'installation', 'acceptance'],
  manufacturing: ['estimates', 'purchasing', 'installation', 'acceptance'],
  business: ['sales', 'marketing', 'purchasing', 'finance', 'clients'],
  custom: ['sales', 'marketing', 'purchasing', 'finance', 'clients'],
  personal: ['clients', 'finance', 'purchasing'],
};
export const directionsOfSphere = (sphere: string | null | undefined): Skill[] | null => BY_SPHERE[String(sphere ?? '')] ?? null;

/** Отдел — то, что видит человек в предпросмотре; направления внутри него. */
export const DEPARTMENTS = ['development', 'content', 'unknown'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const SKILL_LABEL: Record<BaseSkill, string> = {
  backend: 'Бэкенд',
  frontend: 'Фронтенд',
  fullstack: 'Фулстек',
  content: 'Контент',
  design: 'Дизайн',
  qa: 'Тестирование',
  analytics: 'Аналитика',
  other: 'Другое',
};

/** Название любого направления: общего, своей сферы или вписанного компанией. */
export function skillLabel(skill: string): string {
  if (skill.startsWith('own:')) return skill.slice(4);
  return SKILL_LABEL[skill as BaseSkill] ?? EXTRA_LABEL[skill as ExtraSkill] ?? skill;
}

export const DEPARTMENT_LABEL: Record<Department, string> = {
  development: 'Программирование',
  content: 'Контент',
  unknown: 'Не определён',
};

/** Какие направления относятся к отделу: этим же списком ограничен выбор исполнителя. */
export const DEPARTMENT_SKILLS: Record<Department, Skill[]> = {
  development: ['backend', 'frontend', 'fullstack', 'qa'],
  content: ['content', 'design', 'analytics'],
  unknown: [...SKILLS],
};

/** Отдел по направлению: нужен, когда направление нашли по словам, а не модель. */
export function departmentOf(skill: Skill | null): Department {
  if (!skill) return 'unknown';
  if (DEPARTMENT_SKILLS.development.includes(skill)) return 'development';
  if (DEPARTMENT_SKILLS.content.includes(skill)) return 'content';
  return 'unknown';
}

export function isSkill(value: unknown): value is Skill {
  return typeof value === 'string' && SKILL_CODE.test(value);
}

export function isDepartment(value: unknown): value is Department {
  return typeof value === 'string' && (DEPARTMENTS as readonly string[]).includes(value);
}

/**
 * Подходит ли человек под нужное направление.
 *
 * Фулстек закрывает и бэкенд, и фронтенд — иначе на команду из двух фулстеков
 * подобрать некого. Обратное неверно: бэкендер не берёт фронтовую задачу, пока его
 * об этом не попросят руками.
 */
export function skillFits(userSkills: readonly string[], needed: Skill | null): boolean {
  if (!needed) return true;
  if (userSkills.includes(needed)) return true;
  if (userSkills.includes('fullstack') && (needed === 'backend' || needed === 'frontend')) return true;
  return false;
}

/** Справочник для промпта: отделы, их направления и русские названия — одним куском. */
export function skillsCatalog() {
  return {
    departments: DEPARTMENTS.filter((d) => d !== 'unknown').map((code) => ({
      code,
      name: DEPARTMENT_LABEL[code],
      specializations: DEPARTMENT_SKILLS[code],
    })),
    labels: SKILL_LABEL,
  };
}
