import { Injectable, Optional } from '@nestjs/common';
import { DbService } from '../../../database/db.service';
import { SearchService } from '../../search/search.service';
import { ChatsService } from '../../chats/chats.service';
import { AuthService } from '../../auth/auth.service';
import { NextButton } from '../next-steps';
import { entityQuery, matchPages, nameMatches, navTarget, navText, personMatches, splitCombined, stem, words } from './nav-rules';

export interface NavViewer { tenantId: string; userId: string; role: string }
export interface NavAnswer { text: string; buttons: NextButton[]; rest?: string }

/**
 * #5118, волна 1, п. 1: куда ведёт фраза — разделы по словарю, проекты, чаты и люди по
 * названию и имени в любом падеже. Ищет теми же запросами, что и поиск приложения, то есть
 * предлагает только то, что человек вправе открыть. Переход — только по кнопке.
 */
@Injectable()
export class NavService {
  constructor(
    private readonly db: DbService,
    private readonly search: SearchService,
    private readonly chats: ChatsService,
    @Optional() private readonly auth?: AuthService,
  ) {}

  /** null — это не переход, пусть отвечает бот. */
  async resolve(v: NavViewer, text: string): Promise<NavAnswer | null> {
    const combined = splitCombined(text);
    const { target, verb } = navTarget(combined ? combined.nav : text);
    if (!target) return null;
    // без глагола берём только короткие фразы: «календарь на неделю» — да, длинный вопрос — нет
    if (!verb && target.split(' ').length > 4) return null;
    const hits = await this.hits(v, target, verb);
    if (!hits.length) return null;
    // «dm:<id>» — личный чат, которого ещё нет: заводится по нажатию, а не при разборе фразы
    const buttons: NextButton[] = hits.slice(0, 3).map((h) => (h.path.startsWith('dm:')
      ? { kind: 'ui' as const, label: `Открыть «${h.title}»`, action: 'dm' as const, arg: h.path.slice(3) }
      : { kind: 'nav' as const, label: `Открыть «${h.title}»`, href: h.path }));
    if (hits.length === 1 && !hits[0].path.startsWith('dm:')) buttons.push({ kind: 'nav', label: 'Открыть рядом с ботом', href: hits[0].path, side: true });
    return { text: navText(hits.slice(0, 3)), buttons, ...(combined ? { rest: combined.rest } : {}) };
  }

  private async hits(v: NavViewer, target: string, verb: boolean): Promise<{ path: string; title: string }[]> {
    const pages = matchPages(target, v.role);
    if (pages.length) return this.withNotes(v, pages);
    const q = entityQuery(target);
    if (!q) return [];
    if (q.kind === 'task') {
      const r = await this.search.all(v.tenantId, v.userId, v.role, q.id, { type: 'tasks' }).catch(() => null);
      const hit = (r?.tasks as { id: string; title: string; project_id: string }[] | undefined)?.find((x) => String(x.id) === q.id);
      return hit ? [{ path: `/projects/${hit.project_id}/task/${hit.id}`, title: `#${hit.id} ${hit.title}` }] : [];
    }
    if (q.kind === 'project') return this.projects(v, q.q);
    if (q.kind === 'person') return this.people(v, q.q);
    if (q.kind === 'chat') {
      const chats = await this.chatsByName(v, q.q);
      return chats.length ? chats : this.people(v, q.q);
    }
    // без вида: название проекта или чата целиком — только с глаголом или если нашлось ровно одно
    const found = [...await this.projects(v, q.q), ...await this.chatsByName(v, q.q)];
    if (!found.length) return [];
    return verb || found.length === 1 ? found : [];
  }

  /** «Заметки» — чат с собой, адрес у каждого свой. */
  private async withNotes(v: NavViewer, pages: { path: string; title: string }[]) {
    const out = [];
    for (const p of pages) {
      if (p.path !== '/chat/notes') { out.push(p); continue; }
      const self = await this.chats.selfChat(v.tenantId, { userId: v.userId, role: v.role }).catch(() => null) as { id?: string } | null;
      if (self?.id) out.push({ path: `/chat/${self.id}`, title: p.title });
    }
    return out;
  }

  /**
   * #5222: поиск — по подстроке, а «сайта» не подстрока «Сайт». Ищем по самой длинной основе
   * слова (с теми же правами, что у поиска), а точное совпадение проверяет nameMatches.
   */
  private probe(q: string): string {
    const ws = words(q).map((w) => (w === 'кево' || w === 'киво' ? 'qevo' : stem(w)));
    return ws.sort((a, b) => b.length - a.length)[0] ?? q;
  }

  private async projects(v: NavViewer, q: string) {
    const r = await this.search.all(v.tenantId, v.userId, v.role, this.probe(q), { type: 'projects' }).catch(() => null);
    const list = (r?.projects as { id: string; name: string; status: string }[] | undefined) ?? [];
    return list.filter((p) => p.status !== 'archived' && nameMatches(q, p.name)).slice(0, 3)
      .map((p) => ({ path: `/projects/${p.id}`, title: `Доска «${p.name}»` }));
  }

  private async chatsByName(v: NavViewer, q0: string) {
    // «чат проекта QEVO» — чат называется как проект, слово «проекта» в названии не ищем
    const q = q0.replace(/^проект\S*\s+/i, '').trim() || q0;
    const r = await this.search.all(v.tenantId, v.userId, v.role, this.probe(q), { type: 'chats' }).catch(() => null);
    const list = (r?.chats as { id: string; title: string | null; kind: string }[] | undefined) ?? [];
    return list.filter((c) => c.title && nameMatches(q, c.title)).slice(0, 3)
      .map((c) => ({ path: `/chat/${c.id}`, title: `Чат «${c.title}»` }));
  }

  /** Человек по имени в любом падеже; один — сразу личный чат, несколько — выбор. */
  private async people(v: NavViewer, q: string) {
    const rows = await this.db.many<{ id: string; full_name: string }>(
      `SELECT id::text, full_name FROM users WHERE tenant_id = $1 AND is_active AND NOT is_service AND id <> $2::bigint ORDER BY full_name`,
      [v.tenantId, v.userId]);
    const found = rows.filter((u) => personMatches(q, u.full_name)).slice(0, 3);
    if (found.length === 1) {
      const dm = await this.chats.openDm(v.tenantId, v.userId, found[0].id).catch(() => null);
      return dm ? [{ path: `/chat/${dm.id}`, title: `Чат с ${found[0].full_name}` }] : [];
    }
    // несколько — личку с каждым заранее не заводим (появились бы лишние чаты): откроется по нажатию
    return found.map((u) => ({ path: `dm:${u.id}`, title: `Чат с ${u.full_name}` }));
  }

  /** «Переключи на пространство X» — кнопка переключения, если такое есть у человека. */
  async spaceButtons(v: NavViewer, name: string): Promise<{ text: string; buttons: NextButton[] }> {
    const orgs = this.auth ? await this.auth.organizations(v.tenantId, v.userId).catch(() => []) : [];
    const others = orgs.filter((o) => String(o.tenantId) !== String(v.tenantId));
    const found = others.filter((o) => nameMatches(name, o.name));
    if (!found.length) {
      return {
        text: others.length ? `Пространства «${name}» у вас нет. Доступны: ${others.map((o) => `«${o.name}»`).join(', ')}.` : 'У вас одно пространство — переключать не на что.',
        buttons: others.slice(0, 3).map((o) => ({ kind: 'ui', label: `Перейти в «${o.name}»`, action: 'switch_org', arg: String(o.tenantId) })),
      };
    }
    return {
      text: found.length === 1 ? `Переключаю на «${found[0].name}» — нажмите кнопку.` : 'Нашёл несколько пространств — какое?',
      buttons: found.slice(0, 3).map((o) => ({ kind: 'ui', label: `Перейти в «${o.name}»`, action: 'switch_org', arg: String(o.tenantId) })),
    };
  }

  /** «Позвони команде»: кого звать — активные сотрудники, кроме себя (до 30). */
  async teamIds(v: NavViewer): Promise<string[]> {
    const rows = await this.db.many<{ id: string }>(
      `SELECT u.id::text FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.tenant_id = $1 AND u.is_active AND NOT u.is_service AND u.id <> $2::bigint AND r.code <> 'client' ORDER BY u.last_seen_at DESC NULLS LAST LIMIT 30`,
      [v.tenantId, v.userId]);
    return rows.map((r) => r.id);
  }
}
