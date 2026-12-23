import { taskLink } from './work-report';

export interface HubNewsItem {
  project_id: string; project: string; title: string; url: string | null; kind: string; category: string | null;
  file_name?: string | null; task_id?: string | null;
}
export interface HubNewsTask { project_id: string; project: string; id: string; title: string }

const SHOW = 60;
const clean = (s: string) => s.replace(/\[/g, '(').replace(/\]/g, ')').replace(/\s+/g, ' ').trim();

/**
 * «Что нового в ТЗ по проекту за вчера» (#5487 п. 3) — полный список, у каждой строки ссылка.
 *
 * Ссылка — на сам документ, если он в сети; у файла — на задачу, где он лежит; иначе — на проект.
 * Один и тот же файл, приложенный к задаче дважды, — одна строка.
 */
export function hubNewsText(p: { items: HubNewsItem[]; tasks: HubNewsTask[]; base: string; label: string; onlySpec: boolean }): string {
  const byProject = new Map<string, string[]>();
  const add = (project: string, line: string) => { byProject.set(project, [...(byProject.get(project) ?? []), line]); };
  const seen = new Set<string>();
  let n = 0;
  for (const it of p.items) {
    const key = [it.project_id, it.file_name ?? it.url ?? it.title, it.task_id ?? ''].join('|').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    n++;
    const kind = it.category === 'spec' ? 'ТЗ' : it.kind === 'file' ? 'файл' : it.kind === 'link' ? 'ссылка' : it.kind === 'note' ? 'заметка' : 'запись';
    const href = it.url && /^https?:\/\//i.test(it.url) ? it.url
      : it.task_id ? `${p.base}/projects/${it.project_id}/task/${it.task_id}`
        : it.url?.startsWith('/') ? `${p.base}${it.url}` : `${p.base}/projects/${it.project_id}`;
    add(it.project, `- ${p.onlySpec ? '' : `${kind}: `}[${clean(it.title)}](${href.replace(/[()\s]/g, encodeURIComponent)})`);
  }
  for (const t of p.tasks) add(t.project, `- задача ${taskLink(p.base, t.project_id, t.id, t.title)} — описание новое или изменено`);
  const blocks = [...byProject].flatMap(([name, lines]) => ['', `**«${name}»**`, ...lines.slice(0, SHOW), ...(lines.length > SHOW ? [`- …и ещё ${lines.length - SHOW} — в Инфоцентре проекта`] : [])]);
  return [p.onlySpec ? `Новые ТЗ ${p.label}: ${n}.` : `Новое в Инфоцентре ${p.label}:`, ...blocks].join('\n');
}
