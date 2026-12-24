import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AppException } from '../../common/http/app-exception';
import { AiPlanService } from '../ai-plan/ai-plan.service';
import { AiService } from '../ai/ai.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { HubLearningRepository, LearnItemRow, UnreadRow } from './hub-learning.repository';
import { CONFLICT_SYSTEM, conflictsFromModel, digestText, LEARN_SYSTEM, Learned, learnedFromModel, mergeLearned, splitParts } from './hub-learning-rules';
import { HubLibrarianService } from './hub-librarian.service';
import { ProjectHubRepository } from './project-hub.repository';
import { HubUser, learnedOf, ProjectHubService } from './project-hub.service';

/** Файлов за вечер на пространство: книги большие, остальное дождётся следующего вечера. */
const PER_EVENING = 20;

/** Месячный потолок изучения, $: работа фоновая, счёт не должен удивлять. */
function monthlyLimitUsd(): number {
  const v = Number(process.env.HUB_LEARNING_MONTHLY_USD ?? 5);
  return Number.isFinite(v) && v >= 0 ? v : 5;
}

/**
 * «Что я выучил» (#5110, BOT_KNOWLEDGE пп. 2–3). Каждый вечер бот разбирает новые и изменённые файлы
 * Инфоцентров: выписывает правила, ищет противоречия между файлами, предлагает навыки — и присылает
 * сводку в «Заметки». Человек проверяет: «Верно», «Исправить», «Не использовать». Поправки
 * действуют в ответах сразу (KnowledgeService.applyMarks). Нового нет — сводки нет.
 */
@Injectable()
export class HubLearningService {
  private readonly log = new Logger('HubLearning');

  constructor(
    private readonly repo: HubLearningRepository,
    private readonly hubRepo: ProjectHubRepository,
    private readonly hub: ProjectHubService,
    private readonly librarian: HubLibrarianService,
    private readonly ai: AiService,
    private readonly aiPlan: AiPlanService,
    private readonly knowledge: KnowledgeService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async tick(now = new Date()): Promise<number> {
    let done = 0;
    const due = await this.repo.dueTenants(now);
    if (due.length) {
      // текст запроса поменяли в коде — без этого действовала бы сохранённая в базе прежняя версия
      await this.ai.refreshPrompt('hub.learn', LEARN_SYSTEM);
      await this.ai.refreshPrompt('hub.conflicts', CONFLICT_SYSTEM);
    }
    for (const t of due) {
      if (!(await this.canUseModel(t.id))) continue; // ИИ подключат — вечер ещё не занят
      if (!(await this.repo.claimDay(t.id, t.day))) continue; // занял другой экземпляр
      const n = await this.evening(t.id, t.day).catch((e) => { this.log.warn(`пространство ${t.id}: ${(e as Error).message}`); return 0; });
      await this.repo.finishDay(t.id, t.day, n);
      done += n;
    }
    return done;
  }

  private async canUseModel(tenantId: string): Promise<boolean> {
    if (!(await this.ai.hasModel(tenantId).catch(() => false))) return false;
    if (!(await this.aiPlan.can(tenantId, 'ai.internal').catch(() => false))) return false;
    return (await this.hubRepo.spentThisMonth(tenantId, 'hub_learning')) < monthlyLimitUsd();
  }

  /** Один вечер одного пространства. Возвращает, сколько файлов изучено. */
  async evening(tenantId: string, day: string): Promise<number> {
    const learned: LearnItemRow[] = [];
    for (const it of await this.repo.toLearn(tenantId, PER_EVENING)) {
      if (!(await this.canUseModel(tenantId))) break;
      const got = await this.learnItem(tenantId, it).catch((e) => { this.log.warn(`запись ${it.id}: ${(e as Error).message}`); return null; });
      if (!got) continue; // не ответила модель — повторим завтра
      await this.repo.saveLearned(tenantId, it.id, it.hash, got.summary, got.rules, got.skill);
      learned.push(it);
    }
    for (const projectId of new Set(learned.map((l) => l.project_id))) {
      await this.findConflicts(tenantId, projectId, learned.filter((l) => l.project_id === projectId).map((l) => l.id))
        .catch((e) => this.log.warn(`противоречия, проект ${projectId}: ${(e as Error).message}`));
      this.hub.changed(tenantId, projectId);
    }
    const unread = (await this.repo.unread(tenantId)).map((u) => {
      const why = learnedOf({ kind: 'file', file_id: u.file_id, file_name: u.file_name, file_type: u.file_type, file_size: u.file_size, trust: null } as never,
        { at: new Date(), has_text: false });
      return { ...u, reason: why?.reason ?? 'текст не прочитан', can: !!why?.canRecognize };
    });
    const people = new Set([...learned, ...unread].map((x) => x.to_user).filter((x): x is string => !!x));
    for (const to of people) {
      await this.sendDigest(tenantId, to, day, learned.filter((l) => l.to_user === to), unread.filter((u) => u.to_user === to))
        .catch((e) => this.log.warn(`сводка ${to}: ${(e as Error).message}`));
    }
    await this.repo.markUnread(unread.map((u) => u.id));
    return learned.length;
  }

  private async learnItem(tenantId: string, it: LearnItemRow): Promise<Learned | null> {
    const parts: Learned[] = [];
    for (const text of splitParts(await this.repo.text(tenantId, it.id))) {
      const r = await this.ai.generateWithModel(tenantId, LEARN_SYSTEM, `Документ «${it.title}»:\n${text}`, 'hub_learning', {
        promptKey: 'hub.learn', promptTitle: 'Инфоцентр: что важно в документе', maxTokens: 5000,
      });
      const got = r.degraded ? null : learnedFromModel(r.text, `${it.title}\n${text}`);
      if (!got) return null;
      parts.push(got);
    }
    return parts.length ? mergeLearned(parts) : null;
  }

  private async findConflicts(tenantId: string, projectId: string, fresh: string[]): Promise<void> {
    const rules = await this.repo.projectRules(tenantId, projectId, fresh);
    if (new Set(rules.map((r) => r.item_id)).size < 2) return;
    const r = await this.ai.generateWithModel(tenantId, CONFLICT_SYSTEM, rules.map((x) => `${x.id} | «${x.title}» | ${x.text}`).join('\n'), 'hub_learning', {
      promptKey: 'hub.conflicts', promptTitle: 'Инфоцентр: противоречия между документами', maxTokens: 2000,
    });
    if (r.degraded) return;
    const by = new Map(rules.map((x) => [x.id, x]));
    for (const p of conflictsFromModel(r.text, rules.map((x) => ({ id: x.id, itemId: x.item_id })))) {
      const [a, b] = [by.get(p.a)!.trust === 'standard', by.get(p.b)!.trust === 'standard'];
      await this.repo.addConflict(tenantId, projectId, p.a, p.b, p.topic, a === b ? 'open' : a ? 'a' : 'b');
    }
  }

  private async sendDigest(tenantId: string, userId: string, day: string, learned: LearnItemRow[], unread: (LearnItemRow & { reason: string; can: boolean })[]): Promise<void> {
    const ids = learned.map((l) => l.id);
    const rules = await this.repo.rules(tenantId, ids);
    const [conflicts, skills] = await Promise.all([
      this.repo.openConflicts(tenantId, [...new Set(learned.map((l) => l.project_id))]), this.repo.skills(tenantId, ids),
    ]);
    const rows: UnreadRow[] = unread.map((u) => ({ item_id: u.id, project_id: u.project_id, file_id: u.file_id, title: u.title, reason: u.reason, can: u.can }));
    const id = await this.repo.createDigest(tenantId, userId, day, ids, rows);
    if (!id) return; // сегодня уже присылали или человек отключён
    const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
    const files = learned.map((l) => ({ title: l.title, project: l.project, rules: rules.filter((r) => r.item_id === l.id && r.status !== 'off').map((r) => r.text) }));
    await this.librarian.botNote(tenantId, userId, 'QEVO-бот: что я выучил сегодня',
      (chatId) => digestText(files, rows, conflicts.length, skills.filter((s) => s.status === 'offered').length, `${base}/chat/${chatId}?hub-learned=${id}`), 'hub.learned');
  }

  // ── проверка человеком ──

  /** Запись, если человек видит и проект, и её саму; иначе — «не найдено». */
  private async itemFor(u: HubUser, itemId: string) {
    const it = /^\d+$/.test(itemId) ? await this.repo.item(u.tenantId, itemId, u.userId) : null;
    if (!it) throw AppException.notFound('Запись не найдена');
    await this.hub.access(u, it.project_id);
    return it;
  }

  /** Сводка — только тому, кому она пришла; файлы проекта, который ему закрыли, не показываем. */
  async digest(u: HubUser, id: string) {
    const d = /^\d+$/.test(id) ? await this.repo.digest(u.tenantId, u.userId, id) : null;
    if (!d) throw AppException.notFound('Сводка не найдена');
    const all = await this.repo.items(u.tenantId, d.item_ids);
    const projects = [...new Set([...all.map((i) => i.project_id), ...d.unread.map((x) => x.project_id)])];
    const open = new Set<string>();
    for (const p of projects) if (await this.hub.access(u, p).then(() => true, () => false)) open.add(p);
    const items = all.filter((i) => open.has(i.project_id));
    const ids = items.map((i) => i.id);
    const [rules, conflicts, skills] = await Promise.all([
      this.repo.rules(u.tenantId, ids), this.repo.openConflicts(u.tenantId, [...new Set(items.map((i) => i.project_id))]), this.repo.skills(u.tenantId, ids),
    ]);
    return {
      id: d.id, day: d.day,
      files: items.map((i) => ({ itemId: i.id, projectId: i.project_id, project: i.project, title: i.title, trust: i.trust, summary: i.summary, rules: rules.filter((r) => r.item_id === i.id).map(ruleOut) })),
      conflicts: conflicts.map((c) => ({ id: c.id, topic: c.topic, a: { text: c.a_text, title: c.a_title }, b: { text: c.b_text, title: c.b_title } })),
      skills: skills.map((s) => ({ id: s.id, name: s.name, when: s.when_to_use, steps: s.steps, status: s.status, title: s.title })),
      unread: d.unread.filter((x) => open.has(x.project_id)).map((x) => ({ itemId: x.item_id, fileId: x.file_id, title: x.title, reason: x.reason, canRecognize: !!x.can })),
    };
  }

  async itemRules(u: HubUser, itemId: string) {
    const it = await this.itemFor(u, itemId);
    return { itemId: it.id, title: it.title, summary: it.summary, rules: (await this.repo.rules(u.tenantId, [it.id])).map(ruleOut) };
  }

  async review(u: HubUser, ruleId: string, action: 'ok' | 'fix' | 'off', text?: string) {
    const r = /^\d+$/.test(ruleId) ? await this.repo.rule(u.tenantId, ruleId) : null;
    if (!r) throw AppException.notFound('Правило не найдено');
    await this.itemFor(u, r.item_id);
    const fixed = action === 'fix' ? String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600) : null;
    if (action === 'fix' && !fixed) throw AppException.validation('Напишите, как правильно');
    // «Верно» у исправленного ранее правила оставляет исправление в силе
    const status = action === 'fix' ? 'fixed' : action === 'off' ? 'off' : r.original ? 'fixed' : 'ok';
    await this.repo.setRule(r.id, u.userId, status, fixed);
    return ruleOut((await this.repo.rule(u.tenantId, r.id))!);
  }

  async trust(u: HubUser, itemId: string, trust: 'standard' | 'off' | null) {
    const it = await this.itemFor(u, itemId);
    await this.repo.setTrust(u.tenantId, it.id, u.userId, trust);
    // «не использовать» — из памяти долой, вернули — прочитать заново
    await this.knowledge.enqueue(u.tenantId, 'hub', it.id);
    this.hub.changed(u.tenantId, it.project_id);
    return { itemId: it.id, trust };
  }

  async resolve(u: HubUser, id: string, verdict: 'a' | 'b' | 'none') {
    const c = /^\d+$/.test(id) ? await this.repo.conflict(u.tenantId, id) : null;
    if (!c) throw AppException.notFound('Противоречие не найдено');
    await this.itemFor(u, c.a_item);
    await this.itemFor(u, c.b_item);
    await this.repo.resolveConflict(c.id, u.userId, verdict);
    return { id: c.id, verdict };
  }

  async skill(u: HubUser, id: string, action: 'create' | 'dismiss') {
    const own = /^\d+$/.test(id) ? await this.repo.skillItem(u.tenantId, id) : null;
    if (!own) throw AppException.notFound('Предложение не найдено');
    await this.itemFor(u, own.item_id);
    const s = (await this.repo.skills(u.tenantId, [own.item_id])).find((x) => x.id === id);
    if (!s || !(await this.repo.takeSkill(id, action === 'create' ? 'created' : 'dismissed'))) throw AppException.conflict('С этим предложением уже разобрались');
    if (action === 'create') {
      // require внутри: бот тянет полприложения — кольцевой импорт не нужен
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { AnthillService } = require('../anthill/anthill.service');
      try {
        await this.moduleRef.get(AnthillService, { strict: false }).addSkill(u.tenantId, u.userId, {
          name: s.name, whenToUse: s.when_to_use, description: `По документу «${s.title}» из Инфоцентра`, steps: s.steps, visibility: 'company',
        });
      } catch (e) {
        await this.repo.reofferSkill(id);
        if ((e as { code?: string }).code === '23505') throw AppException.conflict('Навык с таким названием у вас уже есть');
        throw e;
      }
    }
    return { id, status: action === 'create' ? 'created' : 'dismissed' };
  }

  async settings(u: HubUser) {
    return { hour: await this.repo.hour(u.tenantId), canEdit: u.role === 'owner' };
  }

  async setHour(u: HubUser, hour: number) {
    if (u.role !== 'owner') throw AppException.forbidden('Время вечернего изучения меняет владелец пространства');
    await this.repo.setHour(u.tenantId, hour);
    return { hour, canEdit: true };
  }
}

function ruleOut(r: { id: string; text: string; original: string | null; section: string | null; status: string }) {
  return { id: r.id, text: r.text, original: r.original, section: r.section, status: r.status };
}
