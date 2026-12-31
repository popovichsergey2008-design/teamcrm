import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { AiService } from '../ai/ai.service';
import { TemplatesRepository } from './templates.repository';
import {
  commonOf, MIN_TASKS, nearTitles, parseTemplate, plainTitle, SourceTask, tagGroups, TEMPLATE_PROMPT, TEMPLATE_SYSTEM, TemplateText, textGroups,
} from './template-rules';

export const TEMPLATE_FEATURE = 'task_template';
const TICK_MS = 24 * 60 * 60_000;
const FIRST_RUN_MS = 10 * 60_000;
/** За один проход — немного: список шаблонов должен расти понятно, а не вываливаться разом. */
const PER_RUN = 3;
/** Больше стольких собранных автоматически список уже не помогает, а мешает. */
const MAX_AUTO = 15;

/**
 * #1377: ИИ сам собирает шаблоны по однотипным задачам — раз в сутки.
 *
 * Что задачи однотипные и что у них общего (исполнитель, теги, наблюдатели, проект, срок),
 * решают правила: это счёт, модель тут только ошибётся. Модель пишет имя и заготовку текста;
 * не ответила — остаётся название без номеров, шаблон всё равно полезен.
 *
 * Закрытые проекты не читаем: шаблон виден всей компании. Копии по расписанию — тоже: они и так
 * появляются сами.
 */
@Injectable()
export class TemplateAutoService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TemplateAuto');
  private timers: NodeJS.Timeout[] = [];
  private busy = false;

  constructor(private readonly repo: TemplatesRepository, private readonly ai: AiService) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    this.timers = [setTimeout(() => void this.tick(), FIRST_RUN_MS), setInterval(() => void this.tick(), TICK_MS)];
    this.timers.forEach((t) => t.unref?.());
  }

  onModuleDestroy(): void { this.timers.forEach((t) => clearTimeout(t)); }

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let made = 0;
    try {
      for (const id of await this.repo.busyTenants(MIN_TASKS)) {
        try { made += await this.runTenant(id); }
        catch (e) { this.log.warn(`шаблоны организации ${id}: ${(e as Error).message}`); }
      }
    } catch (e) {
      this.log.warn(`проход не удался: ${(e as Error).message}`);
    } finally { this.busy = false; }
    return made;
  }

  async runTenant(tenantId: string): Promise<number> {
    let room = Math.min(PER_RUN, MAX_AUTO - (await this.repo.countAuto(tenantId)));
    if (room <= 0) return 0;
    let made = 0;
    const tasks = await this.repo.sourceTasks(tenantId);
    const byId = new Map(tasks.map((t) => [t.id, t]));

    for (const g of textGroups(nearTitles(tasks))) {
      if (room <= 0) return made;
      const list = g.ids.map((id) => byId.get(id)).filter((t): t is SourceTask => !!t);
      const sample = byId.get(g.sampleId);
      if (!sample || list.length < MIN_TASKS || (await this.repo.knownText(tenantId, sample.norm))) continue;
      const text = await this.write(tenantId, sample, list);
      if (await this.save(tenantId, `text:${sample.id}`, sample.norm, list, text)) { made += 1; room -= 1; }
    }

    const labels = await this.repo.labelNames(tenantId);
    for (const g of tagGroups(tasks)) {
      if (room <= 0) return made;
      const basis = `tag:${g.projectId}:${g.labelId}`;
      const label = labels.get(g.labelId);
      if (!label || (await this.repo.knownBasis(tenantId, basis))) continue;
      const name = `${label} — ${g.tasks[0].project_name}`.slice(0, 80);
      // название у таких задач каждый раз своё: шаблон ставит только поля вокруг него
      if (await this.save(tenantId, basis, '', g.tasks, { same: true, name, title: '', description: '' }, g)) { made += 1; room -= 1; }
    }
    return made;
  }

  private async write(tenantId: string, sample: SourceTask, list: SourceTask[]): Promise<TemplateText> {
    const plain = plainTitle(sample.title);
    const byRules: TemplateText = { same: true, name: plain.slice(0, 60), title: plain, description: '' };
    try {
      const res = await this.ai.generateWithModel(tenantId, TEMPLATE_SYSTEM, JSON.stringify({
        tasks: list.slice(0, 12).map((t) => ({ title: t.title, description: (t.description ?? '').replace(/\s+/g, ' ').slice(0, 500) })),
      }), TEMPLATE_FEATURE, { promptKey: TEMPLATE_PROMPT, promptTitle: 'Шаблон из похожих задач', params: { max_tokens: 1200 } });
      return (res.degraded ? null : parseTemplate(res.text)) ?? byRules;
    } catch (e) {
      this.log.warn(`текст шаблона: ${(e as Error).message}`);
      return byRules;
    }
  }

  private async save(
    tenantId: string, basis: string, sample: string, list: SourceTask[], text: TemplateText,
    fixed?: { projectId: string; labelId: string },
  ): Promise<boolean> {
    if (!text.same) { await this.repo.remember(tenantId, basis, sample, null); return false; }
    const c = commonOf(list);
    const taken = await this.repo.byName(tenantId, text.name);
    // такое имя уже завёл человек — его шаблон важнее нашего
    if (taken) { await this.repo.remember(tenantId, basis, sample, null); return false; }
    const row = await this.repo.create(tenantId, {
      name: text.name, title: text.title, description: text.description,
      priority: c.priority, assigneeId: c.assigneeId, estimateHours: c.estimateHours,
      requiresApproval: c.requiresApproval, deadlineDays: c.deadlineDays, checklist: c.checklist,
      labelIds: fixed ? [...new Set([fixed.labelId, ...c.labelIds])] : c.labelIds,
      projectId: fixed?.projectId ?? c.projectId, watcherIds: c.watcherIds, autoTasks: list.length,
    }, c.authorId);
    await this.repo.remember(tenantId, basis, sample, row.id);
    return true;
  }
}
