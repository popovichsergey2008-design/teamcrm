import type { DbService } from '../../../database/db.service';
import { projectVisibleSql, viewerParams } from '../../../common/access/project-visibility';
import { maskBodies } from '../../../common/secrets';
import { dateHuman, whenHuman } from '../../../common/time/human';
import type { CommitmentsService } from '../../commitments/commitments.service';
import type { FilesService } from '../../files/files.service';
import { extractText } from '../../knowledge/file-text';
import type { ToolContext, ToolDef } from '../tools';
import { chatPeriod, pickChats, queryStems, SpecDoc, specParts, stemHits } from './chat-find';
import { personMatches } from './nav-rules';
import { taskLink } from './work-report';

export interface FindDeps { db: DbService; files?: FilesService; commitments?: CommitmentsService }

interface Found { id: string; chat_id: string; body: string; created_at: Date; author: string; title: string | null; kind: string }

const clip = (s: string, n: number) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };
const esc = (s: string) => s.replace(/\[/g, '(').replace(/\]/g, ')');
const S = (v: unknown, n = 200) => String(v ?? '').trim().slice(0, n);

/** Чаты, которые человек видит: свои и чаты видимых ему проектов. Параметры — $2, $3, $4. */
const CHAT_VISIBLE = `(EXISTS (SELECT 1 FROM chat_members cm WHERE cm.chat_id = c.id AND cm.user_id = $2::bigint)
  OR (c.kind = 'project' AND ${projectVisibleSql('c.project_id', { user: '$2', all: '$3', client: '$4' })}))`;

/**
 * #5505: статус задачи по номеру, чат по названию и дню, сообщения по автору и дню, обещания как на
 * вкладке «Обещания», пункт ТЗ из приложенного файла.
 */
export function buildFindTools(d: FindDeps): ToolDef[] {
  const tzOf = (ctx: ToolContext) => ctx.timezone || 'Europe/Moscow';
  const viewer = (ctx: ToolContext) => viewerParams({ userId: ctx.user.userId, role: ctx.user.role });
  const link = (ctx: ToolContext, m: Found) => `${ctx.base}/chat/${m.chat_id}#m${m.id}`;
  const src = (ctx: ToolContext, m: Found) => ({ kind: 'message' as const, id: m.id, title: `${m.title ?? 'Личный чат'}: ${clip(m.body, 60)}`, url: link(ctx, m) });
  const line = (ctx: ToolContext, m: Found, withChat: boolean) =>
    `- ${m.author}, ${whenHuman(new Date(m.created_at), tzOf(ctx))}${withChat ? `, чат «${m.title ?? 'личный'}»` : ''}: ${clip(m.body, 500)} [открыть сообщение](${link(ctx, m)})`;

  const chatsOf = (ctx: ToolContext) => d.db.many<{ id: string; title: string | null }>(
    `SELECT c.id::text, COALESCE(c.title, p.name, (SELECT u.full_name FROM chat_members x JOIN users u ON u.id = x.user_id
                                                    WHERE x.chat_id = c.id AND x.user_id <> $2::bigint AND c.kind = 'dm' LIMIT 1)) AS title
       FROM chats c LEFT JOIN projects p ON p.id = c.project_id WHERE c.tenant_id = $1 AND ${CHAT_VISIBLE}`, [ctx.tenantId, ...viewer(ctx)]);

  const messages = async (ctx: ToolContext, f: { chatId?: string | null; authorId?: string | null; from?: Date | null; to?: Date | null; like?: string[]; limit: number }): Promise<Found[]> =>
    maskBodies(await d.db.many<Found>(
      `SELECT m.id::text, m.chat_id::text, m.body, m.created_at, CASE WHEN m.is_ai THEN 'QEVO-бот' ELSE COALESCE(u.full_name, 'Гость') END AS author, c.kind,
              COALESCE(c.title, p.name, (SELECT pu.full_name FROM chat_members x JOIN users pu ON pu.id = x.user_id
                                          WHERE x.chat_id = c.id AND x.user_id <> $2::bigint AND c.kind = 'dm' LIMIT 1)) AS title
         FROM chat_messages m JOIN chats c ON c.id = m.chat_id LEFT JOIN projects p ON p.id = c.project_id LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND m.deleted_at IS NULL AND length(btrim(COALESCE(m.body, ''))) > 0 AND ${CHAT_VISIBLE}
          AND ($5::bigint IS NULL OR m.chat_id = $5::bigint) AND ($6::bigint IS NULL OR m.author_id = $6::bigint)
          AND ($7::timestamptz IS NULL OR m.created_at >= $7::timestamptz) AND ($8::timestamptz IS NULL OR m.created_at < $8::timestamptz)
          AND ($9::text[] IS NULL OR replace(lower(m.body), 'ё', 'е') LIKE ANY($9::text[]))
        ORDER BY m.id DESC LIMIT $10`,
      [ctx.tenantId, ...viewer(ctx), f.chatId ?? null, f.authorId ?? null, f.from?.toISOString() ?? null, f.to?.toISOString() ?? null,
        f.like?.length ? f.like.map((x) => `%${x.replace(/[\\%_]/g, '\\$&')}%`) : null, f.limit]));

  const person = async (ctx: ToolContext, name: string) => {
    if (/^(я|мной|меня|мне)$/i.test(name)) return { id: String(ctx.user.userId), name: 'вы' };
    const users = await d.db.many<{ id: string; full_name: string }>(`SELECT id::text, full_name FROM users WHERE tenant_id = $1 AND NOT is_service ORDER BY is_active DESC, id`, [ctx.tenantId]);
    const hits = users.filter((u) => personMatches(name, u.full_name));
    return hits.length ? { id: hits[0].id, name: hits[0].full_name } : null;
  };

  return [
    {
      name: 'task_status', kind: 'read', direct: true,
      description: 'Статус, исполнитель и срок одной задачи по её номеру. Для «какой статус у задачи 5488», «кто исполнитель задачи #12», «какой срок у задачи 40».',
      params: { taskId: 'номер задачи' },
      async run(ctx, p) {
        const id = S(p.taskId, 20).replace(/\D/g, '');
        const t = id ? await d.db.one<{ id: string; title: string; project_id: string; project: string; col: string; closed_at: Date | null; due: Date | null; assignee: string | null; author: string | null; wait: boolean }>(
          `SELECT t.id::text, t.title, t.project_id::text, p.name AS project, bc.name AS col, t.closed_at, COALESCE(t.fix_deadline_at, t.deadline_at) AS due,
                  a.full_name AS assignee, cr.full_name AS author, (bc.stage_type <> 'work') AS wait
             FROM tasks t JOIN projects p ON p.id = t.project_id JOIN board_columns bc ON bc.id = t.column_id
             LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN users cr ON cr.id = t.created_by
            WHERE t.tenant_id = $1 AND t.id = $5::bigint AND t.deleted_at IS NULL AND ${projectVisibleSql('t.project_id', { user: '$2', all: '$3', client: '$4' })}`,
          [ctx.tenantId, ...viewer(ctx), id]) : null;
        if (!t) return { text: `Задачи #${id || '—'} нет или она вам не видна.`, sources: [] };
        const tz = tzOf(ctx);
        const late = !t.closed_at && !t.wait && t.due && new Date(t.due).getTime() < ctx.now.getTime();
        return {
          text: [
            `${taskLink(ctx.base, t.project_id, t.id, t.title)}`,
            `- Статус: ${t.col}${t.closed_at ? ` (завершена ${dateHuman(new Date(t.closed_at), tz)})` : ''}`,
            `- Исполнитель: ${t.assignee ?? 'не назначен'}`,
            `- Срок: ${t.due ? `${whenHuman(new Date(t.due), tz)}${late ? ' — просрочена' : ''}` : 'не задан'}`,
            `- Постановщик: ${t.author ?? '—'}`, `- Проект: ${t.project}`,
          ].join('\n'),
          sources: [{ kind: 'task', id: t.id, title: `#${t.id} ${t.title}`, url: `${ctx.base}/projects/${t.project_id}/task/${t.id}` }],
        };
      },
    },
    {
      name: 'chat_period', kind: 'read',
      description: 'Что писали в чате за день или период: чат по НАЗВАНИЮ в любой форме, день словами. Для «что писали в чате «Разработка» сегодня», «о чём говорили в чате X вчера», «перескажи чат X за неделю».',
      params: { chat: 'название чата, как сказал человек', period: '«сегодня», «вчера», «во вторник», «22 декабря», «за неделю» (не сказано — сегодня)' },
      async run(ctx, p) {
        const hits = pickChats(await chatsOf(ctx), S(p.chat, 120));
        if (!hits.length) return { text: `Чат «${S(p.chat, 80)}» не нашёл среди доступных вам — уточните название.`, sources: [] };
        if (hits.length > 1) return { text: `Подходит несколько чатов: ${hits.slice(0, 6).map((c) => `«${c.title}»`).join(', ')}. Уточните, какой.`, sources: [] };
        const chat = hits[0];
        const per = chatPeriod(S(p.period, 80), ctx.now, tzOf(ctx)) ?? chatPeriod('сегодня', ctx.now, tzOf(ctx))!;
        const rows = (await messages(ctx, { chatId: chat.id, from: per.from, to: per.to, limit: 150 })).reverse();
        const source = { kind: 'chat' as const, id: chat.id, title: chat.title ?? 'Чат', url: `${ctx.base}/chat/${chat.id}` };
        if (!rows.length) {
          const last = (await messages(ctx, { chatId: chat.id, limit: 1 }))[0];
          return { text: `В чате «${chat.title}» за ${per.label} сообщений нет.${last ? ` Последнее: ${last.author}, ${whenHuman(new Date(last.created_at), tzOf(ctx))}.` : ''}`, sources: [source] };
        }
        let size = 0;
        const kept = [...rows].reverse().filter((m) => { size += Math.min(500, m.body.length) + 120; return size < 30_000; }).reverse();
        return {
          text: `Чат «${chat.title}», ${per.label}: сообщений ${rows.length}${kept.length < rows.length ? `, ниже последние ${kept.length}` : ''}. Перескажи коротко по людям: кто что написал, без выдумок; у важного дай ссылку на сообщение.\n${kept.map((m) => line(ctx, m, false)).join('\n')}`,
          sources: [source],
        };
      },
    },
    {
      name: 'find_messages', kind: 'read',
      description: 'Найти сообщение в чатах по автору, дню и смыслу; в ответе автор, дата и ссылка. Для «на какой баг жаловался Константин во вторник», «кто предложил вынести кнопку в меню», «что Вера писала про договор вчера». Слова — своими словами, точное совпадение не нужно.',
      params: { q: 'о чём сообщение (необязательно, если назван автор или день)', author: 'имя автора (необязательно)', period: 'день или период словами (необязательно)', chat: 'название чата (необязательно)' },
      async run(ctx, p) {
        const who = S(p.author, 80); const author = who ? await person(ctx, who) : null;
        if (who && !author) return { text: `Сотрудника «${who}» не нашёл — уточните имя.`, sources: [] };
        const chat = S(p.chat, 120) ? pickChats(await chatsOf(ctx), S(p.chat, 120))[0] ?? null : null;
        const per = chatPeriod(S(p.period, 80), ctx.now, tzOf(ctx));
        const q = S(p.q, 300); const stems = queryStems(q);
        const base = { chatId: chat?.id, authorId: author?.id, from: per?.from, to: per?.to };
        let rows: Found[] = [];
        if (stems.length) {
          const found = await messages(ctx, { ...base, like: stems, limit: 600 });
          rows = found.map((m) => ({ m, n: stemHits(m.body, stems) })).filter((x) => x.n >= Math.max(1, Math.ceil(stems.length * 0.4)))
            .sort((a, b) => b.n - a.n || Number(b.m.id) - Number(a.m.id)).slice(0, 15).map((x) => x.m);
        }
        // автор и день названы — показываем и остальное за этот день: «баг» в самом сообщении могли не написать
        if (author && per) {
          const all = await messages(ctx, { ...base, limit: 60 });
          rows = [...rows, ...all.filter((m) => !rows.some((r) => r.id === m.id)).reverse()].slice(0, 60);
        } else if (author && !stems.length) rows = await messages(ctx, { ...base, limit: 30 });
        const cond = [author ? `автор ${author.name}` : null, per ? per.label : null, chat ? `чат «${chat.title}»` : null].filter(Boolean).join(', ');
        if (!rows.length) return { text: `Подходящих сообщений не нашёл${cond ? ` (${cond})` : ''}.`, sources: [] };
        return {
          text: `Найденные сообщения${cond ? ` (${cond})` : ''}, самые похожие сверху. В ответе назови автора, дату и дай ссылку «открыть сообщение» на то, о котором спросили; если ни одно не подходит — скажи прямо.\n${rows.map((m) => line(ctx, m, true)).join('\n')}`,
          sources: rows.slice(0, 5).map((m) => src(ctx, m)),
        };
      },
    },
    {
      name: 'promises', kind: 'read', direct: true,
      description: 'Обещания — те же записи, что на вкладке «Обещания» в ИИ-агенте: что я обещал и что обещали мне. Для «что я обещал», «что мне обещали», «кто что обещал».',
      params: { side: 'mine — что обещал я, theirs — что обещали мне, all — и то и другое' },
      async run(ctx, p) {
        if (!d.commitments) return { text: 'Обещания сейчас недоступны.', sources: [] };
        const tz = tzOf(ctx);
        const live = (await d.commitments.list({ tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role })).filter((c) => ['detected', 'tracked', 'needs_followup'].includes(c.status));
        const mine = live.filter((c) => c.mine); const theirs = live.filter((c) => !c.mine);
        const row = (c: (typeof live)[number]) => {
          const late = c.deadlineAt && new Date(c.deadlineAt).getTime() < ctx.now.getTime();
          const href = c.source.link ? (/^https?:/.test(c.source.link) ? c.source.link : `${ctx.base}${c.source.link}`) : null;
          return `- ${c.mine ? '' : `${c.speaker}: `}${esc(clip(c.action, 160))}${c.mine && c.assigner ? ` — для: ${c.assigner}` : ''}${c.deadlineAt ? `, срок ${whenHuman(new Date(c.deadlineAt), tz)}${late ? ' (прошёл)' : ''}` : ', без срока'}${href ? ` [источник](${href})` : ''}`;
        };
        const block = (title: string, list: typeof live, empty: string) => (list.length ? [`**${title} · ${list.length}**`, ...list.slice(0, 25).map(row), ...(list.length > 25 ? [`- …и ещё ${list.length - 25}`] : [])] : [`**${title}**: ${empty}`]);
        const side = S(p.side, 10) || 'all';
        return {
          text: [...(side !== 'theirs' ? block('Я обещал', mine, 'открытых обещаний нет') : []), ...(side === 'all' ? [''] : []), ...(side !== 'mine' ? block('Мне обещали', theirs, 'открытых обещаний нет') : [])].join('\n'),
          sources: [], buttons: [{ kind: 'nav', label: 'Открыть «Обещания»', href: '/secretary/commitments' }],
        };
      },
    },
    {
      name: 'task_spec', kind: 'read',
      description: 'Ответ по ТЗ задачи: читает описание и ВСЕ приложенные файлы целиком и находит нужный пункт. Для «#5118 п. 7: какое сочетание клавиш…», «что в ТЗ задачи 40 про оплату», «пункт 3 задачи #12».',
      params: { taskId: 'номер задачи', item: 'номер пункта (необязательно)', question: 'вопрос человека целиком' },
      async run(ctx, p) {
        const id = S(p.taskId, 20).replace(/\D/g, '');
        const t = id ? await d.db.one<{ id: string; title: string; description: string | null; project_id: string }>(
          `SELECT t.id::text, t.title, t.description, t.project_id::text FROM tasks t WHERE t.tenant_id = $1 AND t.id = $5::bigint AND t.deleted_at IS NULL
              AND ${projectVisibleSql('t.project_id', { user: '$2', all: '$3', client: '$4' })}`, [ctx.tenantId, ...viewer(ctx), id]) : null;
        if (!t) return { text: `Задачи #${id || '—'} нет или она вам не видна.`, sources: [] };
        const files = await d.db.many<{ id: string; file_name: string; content_type: string | null }>(
          `SELECT f.id::text, f.file_name, f.content_type FROM task_attachments a JOIN files f ON f.id = a.file_id
            WHERE a.tenant_id = $1 AND a.task_id = $2 AND COALESCE(f.content_type, '') !~ '^(image|video|audio)/' ORDER BY f.id LIMIT 20`, [ctx.tenantId, id]);
        const bad: string[] = [];
        const read = await Promise.all(files.map(async (f): Promise<SpecDoc | null> => {
          try {
            const { stream } = await d.files!.getForDownload(ctx.tenantId, f.id);
            const chunks: Buffer[] = [];
            for await (const c of stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
            const got = (await extractText(Buffer.concat(chunks), f.file_name, f.content_type ?? ''))
              ?? await d.db.one<{ text: string }>(`SELECT text FROM file_texts WHERE tenant_id = $1 AND file_id = $2 AND status = 'done'`, [ctx.tenantId, f.id]);
            if (got?.text.trim()) return { name: f.file_name, text: got.text };
          } catch { /* ниже скажем, что файл не прочитался */ }
          bad.push(f.file_name);
          return null;
        }));
        const docs = [{ name: 'описание задачи', text: t.description ?? '' }, ...read.filter((x): x is SpecDoc => !!x)];
        const item = S(p.item, 10).replace(/[^\d.]/g, '').replace(/\.$/, '') || null;
        const parts = specParts(docs, S(p.question, 500) || t.title, item);
        const source = { kind: 'task' as const, id: t.id, title: `#${t.id} ${t.title}`, url: `${ctx.base}/projects/${t.project_id}/task/${t.id}` };
        const note = bad.length ? `\nНе прочитались: ${bad.join(', ')}.` : '';
        if (!parts.length) return { text: `В описании и файлах задачи #${t.id} (${docs.map((x) => x.name).join(', ')}) этого не нашёл.${note}`, sources: [source] };
        return {
          text: `ТЗ задачи #${t.id} «${t.title}». Отвечай по этим отрывкам и назови файл; самые подходящие сверху.${note}\n\n${parts.map((x) => `── ${x.name} ──\n${x.text}`).join('\n\n')}`,
          sources: [source],
        };
      },
    },
  ];
}
