import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { TimeTrackingService } from './timetracking.service';

class TimeEntryDto {
  @IsDateString() start!: string;
  @IsDateString() end!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string | null;
}
class TimeReportDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to!: string;
  @IsOptional() @IsIn(['user', 'project', 'task', 'tag', 'client']) group?: string;
  @IsOptional() @IsString() userId?: string;
  @IsOptional() @IsString() projectId?: string;
  @IsOptional() @IsIn(['xlsx', 'csv']) format?: string;
}

@ApiTags('timetracking')
@ApiBearerAuth()
@Controller()
@Roles('owner', 'manager', 'member') // клиенты не трекают время
export class TimeTrackingController {
  constructor(private readonly service: TimeTrackingService) {}

  @Post('tasks/:id/timer/start')
  start(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.start(user.tenantId, user.userId, id);
  }

  @Post('tasks/:id/timer/stop')
  stop(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.stop(user.tenantId, user.userId, id);
  }

  /** #5016: «Потрачено» и таймер в карточке задачи. */
  @Get('tasks/:id/time')
  taskTime(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.taskTime(user.tenantId, user.userId, id);
  }

  @Get('me/timer')
  active(@CurrentUser() user: AuthUser) {
    return this.service.active(user.tenantId, user.userId);
  }

  // ── #5406 ──
  /** Карточка: всего, по людям, план/факт и записи. */
  @Get('tasks/:id/time/detail')
  detail(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.taskDetail(user, id);
  }

  /** Ручной отрезок задним числом (себе). */
  @Post('tasks/:id/time')
  add(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: TimeEntryDto) {
    return this.service.addEntry(user, id, dto);
  }

  @Patch('time/:id')
  edit(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: TimeEntryDto) {
    return this.service.editEntry(user, id, dto);
  }

  @Delete('time/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.deleteEntry(user, id);
  }

  /** Отчёт «Время» за период. */
  @Get('reports/time')
  report(@CurrentUser() user: AuthUser, @Query() q: TimeReportDto) {
    return this.service.report(user, q).then(({ entries, ...rest }) => ({ ...rest, entries: entries.length }));
  }

  /** Выгрузка — файл мимо общего конверта. */
  @Get('reports/time/export')
  async export(@CurrentUser() user: AuthUser, @Query() q: TimeReportDto, @Res() res: Response) {
    const f = await this.service.exportReport(user, q);
    const ascii = f.fileName.replace(/[^\x20-\x7e]/g, '_');
    res.setHeader('Content-Type', f.type);
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(f.buffer);
  }
}
