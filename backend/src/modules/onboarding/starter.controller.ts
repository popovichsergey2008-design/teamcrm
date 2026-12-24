import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { STARTER_SPHERES, StarterSphere } from './starter-plan';
import { StarterService } from './starter.service';

class AnswerDto {
  @IsIn(['sphere', 'team']) step!: 'sphere' | 'team';
  @IsString() @MaxLength(500) text!: string;
}

class DemoTaskDto {
  @IsString() @MaxLength(500) title!: string;
}

class StarterDto {
  @IsIn(STARTER_SPHERES) sphere!: StarterSphere;
  /** Что человек сказал или написал вместо кнопки — в описание проекта. */
  @IsOptional() @IsString() @MaxLength(500) sphereText?: string;
  @IsString() @MaxLength(120) name!: string;
  @IsBoolean() team!: boolean;
  /** #4632: проект уже создан, человек вернулся «Назад» и поменял ответ — правим его, второй не заводим. */
  @IsOptional() @IsString() @MaxLength(40) projectId?: string;
  /** #5594: первая задача уже есть — забрать её в этот проект. */
  @IsOptional() @IsString() @MaxLength(40) taskId?: string;
}

class ExamplesDto {
  @IsString() @MaxLength(40) projectId!: string;
  @IsIn(STARTER_SPHERES) sphere!: StarterSphere;
}

/**
 * Qevo-бот при первом входе (#4620): создаёт первый проект по трём ответам.
 *
 * Сотруднику тоже: проект в QEVO может завести любой сотрудник (см. POST /projects),
 * а первый вход у него такой же, как у владельца. Заказчику (client) — нет.
 */
@ApiTags('onboarding')
@ApiBearerAuth()
@Controller('onboarding/starter')
@Roles('owner', 'manager', 'member')
export class StarterController {
  constructor(private readonly starter: StarterService) {}

  /** Ответ словами (голос или текст) вместо кнопки — какая сфера, один или с командой. */
  @Post('answer')
  answer(@Body() dto: AnswerDto) {
    return this.starter.understand(dto.step, dto.text);
  }

  /** #4779: задача из демо на сайте — после регистрации в новом проекте. */
  @Post('demo-task')
  demoTask(@CurrentUser() u: AuthUser, @Body() dto: DemoTaskDto) {
    return this.starter.demoTask({ tenantId: u.tenantId, userId: u.userId }, dto.title);
  }

  /** #5594: первая задача человека, если он уже её поставил. */
  @Get('first')
  first(@CurrentUser() u: AuthUser) {
    return this.starter.first({ tenantId: u.tenantId, userId: u.userId });
  }

  @Post('examples')
  examples(@CurrentUser() u: AuthUser, @Body() dto: ExamplesDto) {
    return this.starter.examples({ tenantId: u.tenantId, userId: u.userId }, dto.projectId, dto.sphere);
  }

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: StarterDto) {
    return this.starter.create({ tenantId: u.tenantId, userId: u.userId, role: u.role }, dto);
  }
}
