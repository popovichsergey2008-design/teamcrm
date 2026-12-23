import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { HubLearningService } from './hub-learning.service';

class ReviewDto {
  @IsIn(['ok', 'fix', 'off']) action!: 'ok' | 'fix' | 'off';
  @IsOptional() @IsString() @MaxLength(600) text?: string;
}
class VerdictDto { @IsIn(['a', 'b', 'none']) verdict!: 'a' | 'b' | 'none' }
class SkillDto { @IsIn(['create', 'dismiss']) action!: 'create' | 'dismiss' }
class TrustDto { @IsIn(['standard', 'off', null]) trust!: 'standard' | 'off' | null }
class HourDto { @IsInt() @Min(0) @Max(23) hour!: number }

/** «Что я выучил» (#5110): сводка вечера, проверка правил, пометки «эталон» и «не использовать». */
@ApiTags('project-hub')
@ApiBearerAuth()
@Controller('hub-learning')
@Roles('owner', 'manager', 'member')
export class HubLearningController {
  constructor(private readonly svc: HubLearningService) {}

  @Get('settings') settings(@CurrentUser() u: AuthUser) { return this.svc.settings(u); }
  @Patch('settings') setHour(@CurrentUser() u: AuthUser, @Body() dto: HourDto) { return this.svc.setHour(u, dto.hour); }
  @Get('digests/:id') digest(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.digest(u, id); }
  @Get('items/:id/rules') rules(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.itemRules(u, id); }
  @Patch('items/:id/trust') trust(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: TrustDto) { return this.svc.trust(u, id, dto.trust); }
  @Post('rules/:id') review(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReviewDto) { return this.svc.review(u, id, dto.action, dto.text); }
  @Post('conflicts/:id') resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: VerdictDto) { return this.svc.resolve(u, id, dto.verdict); }
  @Post('skills/:id') skill(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: SkillDto) { return this.svc.skill(u, id, dto.action); }
}
