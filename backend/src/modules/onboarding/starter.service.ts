import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { OrgService } from '../org/org.service';
import { ProjectsRepository } from '../projects/projects.repository';
import { ProjectsService } from '../projects/projects.service';
import { TasksService } from '../tasks/tasks.service';
import { isStarterDescription, reshapeColumns, sphereFromText, STARTER_EXAMPLES, StarterSphere, starterPlan, teamFromText } from './starter-plan';

/**
 * Первый проект от Qevo-бота (#4620): три ответа → проект с этапами. Примеры задач — только
 * по просьбе и с пометкой (#5594).
 *
 * Через обычные проекты и задачи, а не своими INSERT: у задачи есть журнал изменений,
 * синхронизация с телефоном и события в реальном времени — пример обязан быть
 * такой же задачей, как любая другая, иначе первая же правка его сломает.
 */
@Injectable()
export class StarterService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly projectsRepo: ProjectsRepository,
    private readonly tasks: TasksService,
    private readonly db: DbService,
    private readonly org: OrgService,
  ) {}

  /** Свободный ответ (голос или текст) — в сферу или «один / с командой». */
  understand(step: 'sphere' | 'team', text: string) {
    return step === 'sphere' ? { sphere: sphereFromText(text) } : { team: teamFromText(text) };
  }

  /**
   * Задача, которую человек написал в демо на сайте (#4779): после регистрации она
   * ждёт его в новом проекте — на нём самом, в первой колонке.
   */
  async demoTask(a: { tenantId: string; userId: string }, title: string) {
    const text = title.replace(/\s+/g, ' ').trim();
    if (!text) return { projectId: null, taskId: null };
    const project = await this.projects.create(a.tenantId, {
      name: 'Первый проект', description: 'Проект с задачей из демо на сайте QEVO.', aliases: [],
    }) as { id: string | number };
    const projectId = String(project.id);
    const columns = await this.columns(a.tenantId, projectId);
    const task = await this.tasks.create(a.tenantId, {
      projectId, columnId: columns[0]?.id, title: text.slice(0, 250), assigneeId: a.userId, managerId: a.userId,
      description: text.length > 250 ? text : 'Задача из демо на сайте QEVO.',
    } as never, a.userId);
    return { projectId, taskId: String(task.id) };
  }

  /**
   * Первая задача человека, если она уже есть (#5594): бот предлагает забрать её в новый
   * проект, а не просит «первую реальную задачу» второй раз. Задач уже больше трёх — человек
   * работает, предлагать нечего.
   */
  async first(a: { tenantId: string; userId: string }): Promise<{ id: string; title: string; projectId: string; projectName: string } | null> {
    const rows = await this.db.many<{ id: string; title: string; project_id: string; project_name: string }>(
      `SELECT t.id::text, t.title, t.project_id::text, p.name AS project_name
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND t.created_by = $2 AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND p.status <> 'archived' AND NOT p.is_demo AND t.title NOT LIKE 'Пример: %'
        ORDER BY t.id LIMIT 4`, [a.tenantId, a.userId]);
    const t = rows[0];
    return t && rows.length <= 3 ? { id: t.id, title: t.title, projectId: t.project_id, projectName: t.project_name } : null;
  }

  /** Два примера под сферу — по кнопке «Добавить примеры», с пометкой в названии. Повторно не заводим. */
  async examples(a: { tenantId: string; userId: string }, projectId: string, sphere: StarterSphere) {
    await this.projects.getOrThrow(a.tenantId, projectId);
    const columns = await this.columns(a.tenantId, projectId);
    const taskIds: string[] = [];
    for (const text of STARTER_EXAMPLES[sphere] ?? STARTER_EXAMPLES.custom) {
      const title = `Пример: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
      const was = await this.db.one(`SELECT id FROM tasks WHERE tenant_id = $1 AND project_id = $2 AND title = $3 AND deleted_at IS NULL`, [a.tenantId, projectId, title]);
      if (was) continue;
      // на самого человека: доска по умолчанию показывает «мои», и чужие примеры он бы не увидел
      const task = await this.tasks.create(a.tenantId, {
        projectId, columnId: columns[0]?.id, title, assigneeId: a.userId, managerId: a.userId,
        description: 'Это пример от Qevo-бота. Его можно переименовать, передвинуть или удалить.',
      } as never, a.userId);
      taskIds.push(String(task.id));
    }
    return { taskIds };
  }

  async create(a: { tenantId: string; userId: string; role?: string }, input: {
    sphere: StarterSphere; sphereText?: string | null; name: string; team: boolean; projectId?: string | null; taskId?: string | null;
  }) {
    const plan = starterPlan(input);
    // направления работы — под названную сферу: стройке сметы и монтаж, а не «бэкенд»
    if (a.role === 'owner') await this.org.useSphere(a.tenantId, input.sphere);
    // #4632: «Назад» в боте и другой ответ — правим уже созданный проект, второй не заводим
    if (input.projectId) return this.revise(a, String(input.projectId), plan);

    // первая задача уже есть: её «Первый проект» становится этим проектом; лежит в чужом — переносим
    const task = input.taskId ? await this.ownTask(a, String(input.taskId)) : null;
    if (task && isStarterDescription(task.description)) return this.revise(a, task.project_id, plan);

    const project = await this.projects.create(a.tenantId, {
      name: plan.name, description: plan.description, aliases: [],
    }, { columns: plan.columns }) as { id: string | number; name: string };
    const projectId = String(project.id);
    if (task) await this.tasks.moveToProject(a.tenantId, task.id, { userId: a.userId, role: a.role ?? 'member' }, projectId);
    return { projectId, name: project.name, columns: await this.columns(a.tenantId, projectId), taskIds: [] as string[], revised: false };
  }

  private ownTask(a: { tenantId: string; userId: string }, taskId: string) {
    return /^\d{1,18}$/.test(taskId) ? this.db.one<{ id: string; project_id: string; description: string | null }>(
      `SELECT t.id::text, t.project_id::text, p.description FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND t.id = $2 AND t.created_by = $3 AND t.deleted_at IS NULL`, [a.tenantId, taskId, a.userId]) : Promise.resolve(null);
  }

  /**
   * Тот же проект с новыми ответами: другое имя — переименовать; другой вариант
   * «один / с командой» — перестроить колонки, если они ещё от бота. Описание
   * переписываем, только если его не трогал человек. Примеры задач не дублируем.
   * Чужой организации проект не найдётся — 404 из getOrThrow.
   */
  private async revise(a: { tenantId: string; userId: string; role?: string }, projectId: string, plan: ReturnType<typeof starterPlan>) {
    const project = await this.projects.getOrThrow(a.tenantId, projectId);
    const patch: { name?: string; description?: string } = {};
    if (project.name !== plan.name) patch.name = plan.name;
    if (isStarterDescription(project.description) && project.description !== plan.description) patch.description = plan.description;
    if (patch.name !== undefined || patch.description !== undefined) {
      await this.projects.update(a.tenantId, projectId, { userId: a.userId, role: a.role ?? 'member' }, patch);
    }
    const before = await this.projectsRepo.listColumns(a.tenantId, projectId);
    for (const op of reshapeColumns(before.map((c) => c.name), plan.columns)) {
      if (op.op === 'rename') await this.projects.renameColumn(a.tenantId, projectId, String(before[op.index].id), op.name);
      else if (op.op === 'add') await this.projects.addColumn(a.tenantId, projectId, op.name);
      else await this.projects.deleteColumn(a.tenantId, projectId, String(before[op.index].id));
    }
    return { projectId, name: patch.name ?? project.name, columns: await this.columns(a.tenantId, projectId), taskIds: [] as string[], revised: true };
  }

  private async columns(tenantId: string, projectId: string) {
    return (await this.projectsRepo.listColumns(tenantId, projectId)).map((c) => ({ id: String(c.id), name: c.name }));
  }
}
