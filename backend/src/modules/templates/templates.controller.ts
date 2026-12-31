import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsNumberString, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { TemplatesService } from './templates.service';

class SaveTemplateDto {
  /** Как шаблон будет называться в списке. */
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  /** «Через сколько дней срок» — необязательно; не передали, считаем по задаче. */
  @IsOptional() @IsInt() @Min(0) @Max(365) deadlineDays?: number;
  /** Ставить задачи по шаблону всегда в проект этой задачи (#1377). */
  @IsOptional() @IsBoolean() withProject?: boolean;
}

/** Правка — всё содержимое разом: форма показывает шаблон целиком. */
class UpdateTemplateDto {
  @IsString() @MinLength(2) @MaxLength(80) name!: string;
  @IsString() @MaxLength(255) title!: string;
  @IsString() @MaxLength(20000) description!: string;
  @IsIn(['low', 'normal', 'high', 'urgent']) priority!: string;
  @IsOptional() @IsNumberString({ no_symbols: true }) assigneeId?: string | null;
  @IsOptional() @IsNumberString({ no_symbols: true }) projectId?: string | null;
  @IsOptional() @IsNumber() @Min(0) @Max(10000) estimateHours?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(365) deadlineDays?: number | null;
  @IsBoolean() requiresApproval!: boolean;
  @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(500, { each: true }) checklist!: string[];
  @IsArray() @ArrayMaxSize(50) @IsNumberString({ no_symbols: true }, { each: true }) labelIds!: string[];
  @IsArray() @ArrayMaxSize(50) @IsNumberString({ no_symbols: true }, { each: true }) watcherIds!: string[];
}

/**
 * Шаблоны задач (просьба заказчика: кнопка «сохранить как шаблон»).
 *
 * Доступ тот же, что к задачам: кто может поставить задачу, тот может и закрепить
 * способ, каким её ставят. Заказчику (роль client) чужая кухня не нужна. Удаление — уже
 * с отдельной проверкой, см. сервис.
 */
@ApiTags('task-templates')
@ApiBearerAuth()
@Controller('task-templates')
@Roles('owner', 'manager', 'member')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.templates.list(user.tenantId, { userId: user.userId, role: user.role });
  }

  @Post('from-task/:taskId')
  saveFromTask(
    @CurrentUser() user: AuthUser,
    @Param('taskId') taskId: string,
    @Body() dto: SaveTemplateDto,
  ) {
    return this.templates.saveFromTask(
      user.tenantId, taskId, dto.name, { userId: user.userId, role: user.role },
      dto.deadlineDays === undefined ? undefined : dto.deadlineDays, dto.withProject,
    );
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateTemplateDto) {
    return this.templates.update(user.tenantId, id, {
      ...dto, assigneeId: dto.assigneeId ?? null, projectId: dto.projectId ?? null,
      estimateHours: dto.estimateHours || null, deadlineDays: dto.deadlineDays ?? null,
    }, { userId: user.userId, role: user.role });
  }

  @Post(':id/used')
  markUsed(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.templates.markUsed(user.tenantId, id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.templates.remove(user.tenantId, id, { userId: user.userId, role: user.role })
      .then(() => ({ removed: true }));
  }
}
