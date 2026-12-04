import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Request } from 'express';
import { Public } from '../../common/auth/decorators';
import { CurrentPc, PcAuth, PcNeed, PcStepUp } from '../pconsole/pc.guard';
import { AgentStudioGuard } from './agent-studio.guard';
import { AgentStudioService } from './agent-studio.service';

class TokenDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
}
class DraftDto {
  @IsString() @MinLength(20) @MaxLength(20000) body!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class AskDto {
  @IsString() @MinLength(2) @MaxLength(4000) question!: string;
  @IsOptional() @IsObject() overrides?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(32) sessionId?: string;
}

/**
 * #5127: «Обучение агента» — /api/pc/agent. @Public — только для guard'а CRM: здесь своя
 * охрана (сессия консоли с ролью trainer или ключ qevo_agent_…). Чувствительное — @PcStepUp:
 * ключу такие маршруты закрыты ещё в охране, человеку нужен код из приложения.
 */
@Public()
@UseGuards(AgentStudioGuard)
@PcNeed('owner.agent')
@Controller('pc/agent')
export class AgentStudioController {
  constructor(private readonly studio: AgentStudioService) {}

  @Get('overview') overview() { return this.studio.overview(); }
  @Get('docs') docs() { return this.studio.docs(); }

  @Get('tokens') tokens() { return this.studio.tokens(); }
  @Post('tokens') @PcStepUp() @HttpCode(200)
  createToken(@CurrentPc() pc: PcAuth, @Body() dto: TokenDto, @Req() req: Request) { return this.studio.createToken(pc, dto, req.ip); }
  @Delete('tokens/:id') @PcStepUp()
  revokeToken(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Req() req: Request) { return this.studio.revokeToken(pc, id, req.ip); }

  @Get('prompts') prompts() { return this.studio.promptList(); }
  @Get('prompts/:key') prompt(@Param('key') key: string) { return this.studio.prompt(key); }
  @Get('prompts/:key/metrics') metrics(@Param('key') key: string, @Query('days') days?: string) {
    return this.studio.metrics(key, Math.min(Math.max(Number(days) || 30, 1), 365));
  }
  @Post('prompts/:key/versions') @HttpCode(200)
  draft(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Body() dto: DraftDto, @Req() req: Request) { return this.studio.createDraft(pc, key, dto, req.ip); }
  @Post('prompts/:key/versions/:v/sandbox') @HttpCode(200)
  sandbox(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Param('v') v: string, @Req() req: Request) { return this.studio.applySandbox(pc, key, Number(v), req.ip); }
  @Post('prompts/:key/versions/:v/activate') @PcStepUp() @HttpCode(200)
  activate(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Param('v') v: string, @Req() req: Request) { return this.studio.activateGlobal(pc, key, Number(v), req.ip); }
  @Post('prompts/:key/rollback') @PcStepUp() @HttpCode(200)
  rollback(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Req() req: Request) { return this.studio.rollback(pc, key, req.ip); }

  @Post('sandbox/ask') @HttpCode(200)
  ask(@CurrentPc() pc: PcAuth, @Body() dto: AskDto) { return this.studio.sandboxAsk(pc, dto); }

  @Get('traces') traces(@Query('limit') limit?: string) { return this.studio.traces(Number(limit) || 50); }
  @Get('stats') stats(@Query('days') days?: string) { return this.studio.stats(Number(days) || 7); }
  @Get('tools') tools() { return this.studio.tools(); }
  @Get('handbook') handbook() { return this.studio.handbook(); }
  @Get('handbook/:name') handbookFile(@Param('name') name: string) { return this.studio.handbookFile(name); }
  @Get('qa') qa(@Query('q') q?: string) { return this.studio.qa(String(q ?? '')); }
}
