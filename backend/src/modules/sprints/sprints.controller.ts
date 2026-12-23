import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { TasksService } from '../tasks/tasks.service';
import { zonedTime } from '../focus/close-day';
import { SprintsService, Viewer } from './sprints.service';
import { SprintsAiService } from './sprints-ai.service';
import { SprintsScrumService } from './sprints-scrum.service';
import { SprintsReportService } from './sprints-report.service';

/**
 * Спринты (#5079, #5078). Тела запросов разбирает сервис: настройки приходят частями
 * (окно «Настройки спринтов», экран включения), каждое поле проверяется там.
 */
@Controller('sprints')
export class SprintsController {
  constructor(
    private readonly sprints: SprintsService,
    private readonly ai: SprintsAiService,
    private readonly scrum: SprintsScrumService,
    private readonly report: SprintsReportService,
    private readonly tasks: TasksService,
  ) {}

  private v(u: AuthUser): Viewer { return { tenantId: u.tenantId, userId: u.userId, role: u.role }; }

  @Get('nav')
  nav(@CurrentUser() u: AuthUser) { return this.sprints.nav(this.v(u)); }

  @Get('spaces')
  spaces(@CurrentUser() u: AuthUser, @Query('mode') mode?: string) { return this.sprints.spaces(this.v(u), mode === 'full' ? 'full' : 'simple'); }

  @Post('spaces')
  enable(@CurrentUser() u: AuthUser, @Body() dto: Record<string, unknown>) {
    return this.sprints.enable(this.v(u), dto as never);
  }

  @Patch('spaces/:id')
  updateSpace(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.sprints.updateSpace(this.v(u), id, dto ?? {});
  }

  @Delete('spaces/:id')
  disable(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.sprints.disable(this.v(u), id); }

  @Get('spaces/:id/sprints')
  list(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.sprints.list(this.v(u), id); }

  @Post('spaces/:id/sprints')
  create(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.sprints.createSprint(this.v(u), id, {
      name: typeof dto?.name === 'string' ? dto.name : null,
      startsOn: typeof dto?.startsOn === 'string' ? dto.startsOn : null,
      endsOn: typeof dto?.endsOn === 'string' ? dto.endsOn : null,
      goal: typeof dto?.goal === 'string' ? dto.goal : null,
      keyResults: Array.isArray(dto?.keyResults) ? (dto.keyResults as { title: string; ownerId?: string }[]) : [],
    });
  }

  @Get('spaces/:id/results')
  results(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('unit') unit?: string) {
    return this.sprints.results(this.v(u), id, unit === 'points' ? 'points' : 'tasks');
  }

  @Post('spaces/:id/backlog-order')
  reorder(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { taskIds?: string[] }) {
    return this.sprints.reorderBacklog(this.v(u), id, Array.isArray(dto?.taskIds) ? dto.taskIds : []);
  }

  @Post('spaces/:id/backlog')
  toBacklog(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { taskIds?: string[] }) {
    return this.sprints.moveTasks(this.v(u), null, Array.isArray(dto?.taskIds) ? dto.taskIds : [], { spaceId: id });
  }

  @Post('spaces/:id/meetings')
  meetings(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.report.createMeetings(this.v(u), id); }

  @Get('spaces/:id/standup')
  standup(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('day') day?: string) { return this.scrum.teamStandup(this.v(u), id, day); }

  @Get('project/:projectId')
  forProject(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) { return this.sprints.forProject(this.v(u), projectId); }

  @Get('for-task/:taskId')
  forTask(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) { return this.sprints.forTask(this.v(u), taskId); }

  @Put('tasks/:taskId')
  async setTask(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body() dto: { sprintId?: string | null }) {
    const v = this.v(u);
    const t = await this.sprints.forTask(v, taskId);
    if (!t.enabled) return { ok: false };
    const sid = dto?.sprintId ? String(dto.sprintId) : null;
    if (sid) await this.sprints.moveTasks(v, sid, [taskId], { force: true });
    else await this.sprints.moveTasks(v, null, [taskId], { spaceId: t.spaceId });
    return this.sprints.forTask(v, taskId);
  }

  @Put('tasks/:taskId/points')
  points(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body() dto: { points?: number | null }) {
    return this.sprints.setPoints(this.v(u), taskId, dto?.points == null ? null : Number(dto.points));
  }

  @Get(':id')
  detail(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.sprints.detail(this.v(u), id); }

  @Patch(':id')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.sprints.updateSprint(this.v(u), id, dto as never);
  }

  @Post(':id/key-results/:krId')
  kr(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('krId') krId: string, @Body() dto: { done?: boolean }) {
    return this.sprints.toggleKeyResult(this.v(u), id, krId, !!dto?.done);
  }

  @Post(':id/tasks')
  addTasks(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { taskIds?: string[]; force?: boolean }) {
    return this.sprints.moveTasks(this.v(u), id, Array.isArray(dto?.taskIds) ? dto.taskIds : [], { force: !!dto?.force });
  }

  /** Массовые действия бэклога (п. 2.1): исполнитель, «срок до пт». */
  @Post(':id/bulk')
  async bulk(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { taskIds?: string[]; assigneeId?: string | null; deadline?: 'sprint_end' | string }) {
    const v = this.v(u);
    const { sprint } = await this.sprints.sprint(v, id);
    const ids = (Array.isArray(dto?.taskIds) ? dto.taskIds : []).map(String).slice(0, 200);
    const deadline = dto?.deadline === 'sprint_end' ? zonedTime(sprint.ends_on, '18:00', await this.sprints.tzOf(v)).toISOString()
      : typeof dto?.deadline === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dto.deadline) ? dto.deadline : undefined;
    let done = 0;
    for (const taskId of ids) {
      const patch: Record<string, unknown> = {};
      if (dto?.assigneeId !== undefined) patch.assigneeId = dto.assigneeId ? String(dto.assigneeId) : null;
      if (deadline) patch.deadlineAt = deadline;
      if (!Object.keys(patch).length) break;
      await this.tasks.update(u.tenantId, taskId, patch as never, u.userId).then(() => done++).catch(() => undefined);
    }
    return { updated: done };
  }

  @Get(':id/chart')
  chart(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('unit') unit?: string) {
    return this.sprints.chart(this.v(u), id, unit === 'points' ? 'points' : 'tasks');
  }

  @Get(':id/close')
  closePreview(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.sprints.closePreview(this.v(u), id); }

  @Post(':id/close')
  close(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    const v = this.v(u);
    return this.sprints.close(v, id, dto as never, async (projectId, title, sprintId) => {
      // 01.12 (п. 12): задача «Что меняем» — на того, кто завершает спринт, а не без исполнителя
      const t = await this.tasks.create(u.tenantId, { projectId, title, assigneeId: u.userId, confirmedWithoutTags: true } as never, u.userId);
      await this.sprints.setTaskSprint(u.tenantId, String(t.id), sprintId, u.userId);
      return String(t.id);
    }).then(async (r) => { void this.report.afterClose(v, id).catch(() => undefined); return r; });
  }

  // ── ИИ (п. 2.2, 6) ──
  @Post(':id/propose')
  propose(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { goal?: string }) { return this.ai.propose(this.v(u), id, dto?.goal); }

  @Post(':id/retro-draft')
  retro(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.ai.retroDraft(this.v(u), id); }

  // ── итоги: PDF и в чат команды (п. 7) ──
  @Get(':id/pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    const { buffer, name } = await this.report.pdf(this.v(u), id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.send(buffer);
  }

  @Post(':id/send-chat')
  sendChat(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.report.sendToChat(this.v(u), id); }

  // ── Scrum: стендап и препятствия (п. 12.3) ──
  @Get(':id/standup/me')
  myStandup(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.scrum.myDraft(this.v(u), id); }

  @Post(':id/standup/me')
  sendStandup(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: { yesterday?: string; today?: string; blockers?: string }) {
    return this.scrum.send(this.v(u), id, dto ?? {});
  }

  @Post(':id/impediments/:impId/task')
  impedimentTask(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('impId') impId: string) {
    return this.scrum.impedimentToTask(this.v(u), id, impId);
  }

  @Post(':id/impediments/:impId/resolve')
  resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('impId') impId: string) {
    return this.scrum.resolveImpediment(this.v(u), id, impId);
  }
}
