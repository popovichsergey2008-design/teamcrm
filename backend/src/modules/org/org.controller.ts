import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { Skill, SKILL_CODE } from '../team/skills';
import { OrgService } from './org.service';

class DirectionLeadDto {
  @Matches(SKILL_CODE) skill!: string;
  @IsString() userId!: string;
}

class DirectionDto {
  @IsString() @MaxLength(80) label!: string;
}

/** Структура компании: оргсхема и «кто отвечает за направление» (#4615, доработка 23.10). */
@ApiTags('org')
@ApiBearerAuth()
@Controller('org')
@Roles('owner', 'manager', 'member')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  @Get('structure')
  structure(@CurrentUser() user: AuthUser) {
    return this.org.structure(user.tenantId);
  }

  /** Направления работы компании — для галочек в задаче, у сотрудника и отдела (#5594). */
  @Get('directions')
  directions(@CurrentUser() user: AuthUser) {
    return this.org.directionList(user.tenantId);
  }

  @Post('directions')
  @Roles('owner', 'manager')
  addDirection(@CurrentUser() user: AuthUser, @Body() dto: DirectionDto) {
    return this.org.addDirection(user.tenantId, dto.label);
  }

  @Delete('directions/:code')
  @Roles('owner', 'manager')
  removeDirection(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.org.removeDirection(user.tenantId, code);
  }

  /** Назначить руководителя направления: создаёт или правит отдел. Структуру меняют владелец и руководитель. */
  @Post('direction-lead')
  @Roles('owner', 'manager')
  directionLead(@CurrentUser() user: AuthUser, @Body() dto: DirectionLeadDto) {
    return this.org.setDirectionLead(user.tenantId, dto.skill as Skill, String(dto.userId));
  }
}
