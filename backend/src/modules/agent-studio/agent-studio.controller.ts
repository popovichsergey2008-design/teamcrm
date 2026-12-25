import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { Request } from 'express';
import type { BotTextKind } from '../bot-texts/bot-texts.service';
import { Public } from '../../common/auth/decorators';
import { CurrentPc, PcAuth, PcNeed, PcStepUp } from '../pconsole/pc.guard';
import { AgentStudioGuard } from './agent-studio.guard';
import { AgentStudioService } from './agent-studio.service';

class TextItemDto {
  @IsIn(['handbook', 'qa', 'tool', 'setting']) kind!: BotTextKind;
  @IsString() @MaxLength(120) name!: string;
  @IsInt() @Min(1) version!: number;
}
class TextsActivateDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => TextItemDto) items!: TextItemDto[];
}
class TokenDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
}
class DraftDto {
  // #5176: детектор петель (agent.loops) — 25 тыс. знаков; потолок 60 тыс.
  @IsString() @MinLength(20) @MaxLength(60000) body!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class AskDto {
  @IsString() @MinLength(2) @MaxLength(4000) question!: string;
  @IsOptional() @IsObject() overrides?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(32) sessionId?: string;
}
class LoopsSandboxDto {
  @IsObject() input!: Record<string, unknown>;
  @IsOptional() @IsObject() overrides?: Record<string, string>;
}
class MeetingSandboxDto {
  @IsOptional() @IsString() @MaxLength(32) meetingId?: string;
  @IsOptional() @IsString() @MaxLength(200_000) transcript?: string;
  @IsOptional() @IsObject() overrides?: Record<string, string>;
}
class SandboxRunDto {
  @IsString() @MaxLength(80) key!: string;
  @IsOptional() input?: unknown;
  @IsOptional() @IsObject() overrides?: Record<string, string>;
}
class HandbookDraftDto {
  @IsString() @MaxLength(400_000) markdown!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class QaDraftDto {
  @IsOptional() @IsString() @MaxLength(500) question?: string;
  @IsOptional() @IsString() @MaxLength(8000) answer?: string;
  @IsOptional() aliases?: string[];
  @IsOptional() @IsString() @MaxLength(120) segment?: string;
  @IsOptional() handoff?: boolean;
  @IsOptional() hidden?: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class ToolDraftDto {
  @IsString() @MaxLength(3000) description!: string;
  @IsOptional() @IsObject() params?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class SettingDraftDto {
  @IsOptional() value?: unknown;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class EvalDto {
  @IsString() @MaxLength(80) key!: string;
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  // #5508: без этого вложенные {input, expected} превращались в пустые списки при разборе запроса
  @IsOptional() @Transform(({ obj }) => (obj as { cases?: unknown }).cases) cases?: unknown[];
}
class EvalRunDto {
  @IsOptional() version?: number;
  @IsOptional() @IsString() @MaxLength(60000) override?: string;
}
class LoopsModeDto {
  @IsIn(['off', 'shadow', 'single', 'team']) mode!: 'off' | 'shadow' | 'single' | 'team';
  @IsOptional() @IsString() @MaxLength(32) singleUserId?: string | null;
}
class KbDto {
  @IsString() @MinLength(2) @MaxLength(200) fileName!: string;
  @IsString() @MinLength(20) @MaxLength(1_200_000) text!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
class KbVersionDto { @IsInt() @Min(1) version!: number }
class LoopsCloseDto { @IsString() @MaxLength(80) reason!: string }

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
  ask(@CurrentPc() pc: PcAuth, @Body() dto: AskDto) { return this.studio.check(() => this.studio.sandboxAsk(pc, dto)); }

  @Get('traces') traces(
    @Query('limit') limit?: string, @Query('source') source?: string, @Query('action') action?: string, @Query('user') user?: string,
    @Query('from') from?: string, @Query('to') to?: string,
  ) {
    // #5176: source=loops — журнал фонового помощника (фильтры: action, user, from, to)
    if (source === 'loops') return this.studio.loopsJournal({ limit: Number(limit) || 50, action, userId: user, from, to });
    return this.studio.traces(Number(limit) || 50);
  }

  // ── #5176: фоновый помощник ──
  @Post('sandbox/loops') @HttpCode(200)
  loopsSandbox(@CurrentPc() pc: PcAuth, @Body() dto: LoopsSandboxDto) { return this.studio.check(() => this.studio.loopsSandbox(pc, dto)); }
  @Get('loops') loops() { return this.studio.loops(); }
  // ── #5304: договорённости из созвона ──
  @Post('sandbox/meeting') @HttpCode(200)
  meetingSandbox(@Body() dto: MeetingSandboxDto) { return this.studio.check(() => this.studio.meetingSandbox(dto)); }
  // ── #5309 ──
  @Get('ai-places') aiPlaces() { return this.studio.aiPlaces(); }
  @Post('sandbox/run') @HttpCode(200)
  sandboxRun(@Body() dto: SandboxRunDto) { return this.studio.check(() => this.studio.sandboxRun(dto)); }
  @Get('tasks/:id') task(@Param('id') id: string) { return this.studio.sandboxTask(id); }
  @Get('chats') chats() { return this.studio.sandboxChats(); }
  @Get('chats/:id/messages') chatMessages(@Param('id') id: string, @Query('limit') limit?: string) { return this.studio.sandboxChatMessages(id, Number(limit) || 100); }
  @Get('meetings') meetings(@Query('limit') limit?: string) { return this.studio.sandboxMeetings(Number(limit) || 30); }
  @Get('meetings/:id/transcript') transcript(@Param('id') id: string) { return this.studio.sandboxTranscript(id); }
  @Put('loops/mode') loopsMode(@CurrentPc() pc: PcAuth, @Body() dto: LoopsModeDto, @Req() req: Request) { return this.studio.loopsMode(pc, dto, req.ip); }
  @Post('loops/activate') @PcStepUp() @HttpCode(200)
  loopsActivate(@CurrentPc() pc: PcAuth, @Req() req: Request) { return this.studio.loopsGlobal(pc, true, req.ip); }
  @Post('loops/deactivate') @PcStepUp() @HttpCode(200)
  loopsDeactivate(@CurrentPc() pc: PcAuth, @Req() req: Request) { return this.studio.loopsGlobal(pc, false, req.ip); }
  @Post('loops/:id/close') @HttpCode(200)
  loopsClose(@Param('id') id: string, @Body() dto: LoopsCloseDto) { return this.studio.loopsClose(id, dto.reason); }
  @Get('stats') stats(@Query('days') days?: string) { return this.studio.stats(Number(days) || 7); }
  @Get('tools') tools() { return this.studio.tools(); }
  // ── #5309, пп. 4–5: описания инструментов и настройки — черновик/песочница ключу, для всех и откат — человек ──
  @Get('tools/:name/versions') toolVersions(@Param('name') name: string) { return this.studio.textVersions('tool', name); }
  @Put('tools/:name')
  toolDraft(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Body() dto: ToolDraftDto, @Req() req: Request) { return this.studio.toolDraft(pc, name, dto, req.ip); }
  @Post('tools/:name/versions/:v/sandbox') @HttpCode(200)
  toolSandbox(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textSandbox(pc, 'tool', name, Number(v), req.ip); }
  @Post('tools/:name/versions/:v/activate') @PcStepUp() @HttpCode(200)
  toolActivate(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textActivate(pc, 'tool', name, Number(v), req.ip); }
  @Post('tools/:name/rollback') @PcStepUp() @HttpCode(200)
  toolRollback(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Req() req: Request) { return this.studio.textRollback(pc, 'tool', name, req.ip); }
  @Get('settings') settings() { return this.studio.settings(); }
  // ── #5309, п. 7: наборы проверок ──
  @Get('evals') evals() { return this.studio.evalList(); }
  @Get('evals/:id') evalGet(@Param('id') id: string) { return this.studio.evalGet(id); }
  @Post('evals') @HttpCode(200)
  evalCreate(@CurrentPc() pc: PcAuth, @Body() dto: EvalDto) { return this.studio.evalCreate(pc, dto); }
  @Post('evals/:id/run') @HttpCode(200)
  evalRun(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: EvalRunDto) { return this.studio.check(() => this.studio.evalRun(pc, id, dto)); }
  @Get('settings/:key/versions') settingVersions(@Param('key') key: string) { return this.studio.textVersions('setting', key); }
  @Put('settings/:key')
  settingDraft(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Body() dto: SettingDraftDto, @Req() req: Request) { return this.studio.settingDraft(pc, key, dto, req.ip); }
  @Post('settings/:key/versions/:v/sandbox') @HttpCode(200)
  settingSandbox(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textSandbox(pc, 'setting', key, Number(v), req.ip); }
  @Post('settings/:key/versions/:v/activate') @PcStepUp() @HttpCode(200)
  settingActivate(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textActivate(pc, 'setting', key, Number(v), req.ip); }
  @Post('settings/:key/rollback') @PcStepUp() @HttpCode(200)
  settingRollback(@CurrentPc() pc: PcAuth, @Param('key') key: string, @Req() req: Request) { return this.studio.textRollback(pc, 'setting', key, req.ip); }
  // #5239 п. 5: «База знаний для всех». Менять — только человек с кодом из приложения: файл сразу читают все компании
  // #5228, Б8: качество Ловца договорённостей — недельный отчёт для разработки (обезличенно)
  @Get('catcher') catcher(@Query('days') days?: string) { return this.studio.catcherReport(Number(days) || 7); }
  // #5339, п. 7: журнал утреннего обхода Инфоцентра — когда прошёл, сколько изучено, ошибки, кому ушла сводка
  @Get('hub-runs') hubRuns(@Query('limit') limit?: string) { return this.studio.hubRuns(Number(limit) || 100); }
  @Get('kb') kbList() { return this.studio.kbList(); }
  @Get('kb/:slug') kbVersions(@Param('slug') slug: string) { return this.studio.kbVersions(slug); }
  @Get('kb/:slug/file') kbFile(@Param('slug') slug: string, @Query('version') v?: string) { return this.studio.kbFile(slug, v ? Number(v) : undefined); }
  @Post('kb') @PcStepUp() @HttpCode(200)
  kbPublish(@CurrentPc() pc: PcAuth, @Body() dto: KbDto, @Req() req: Request) { return this.studio.kbPublish(pc, dto, req.ip); }
  @Post('kb/:slug/rollback') @PcStepUp() @HttpCode(200)
  kbRollback(@CurrentPc() pc: PcAuth, @Param('slug') slug: string, @Body() dto: KbVersionDto, @Req() req: Request) { return this.studio.kbRollback(pc, slug, dto.version, req.ip); }
  @Delete('kb/:slug') @PcStepUp()
  kbRemove(@CurrentPc() pc: PcAuth, @Param('slug') slug: string, @Req() req: Request) { return this.studio.kbRemove(pc, slug, req.ip); }
  // ── #5619: справка, ответы, инструменты и настройки списком; включить несколько — человек, одним кодом ──
  @Get('texts') textList() { return this.studio.textList(); }
  @Post('texts/activate') @PcStepUp() @HttpCode(200)
  textActivateMany(@CurrentPc() pc: PcAuth, @Body() dto: TextsActivateDto, @Req() req: Request) { return this.studio.textActivateMany(pc, dto.items, req.ip); }
  @Get('handbook') handbook() { return this.studio.handbook(); }
  @Get('handbook/:name') handbookFile(@Param('name') name: string) { return this.studio.handbookFile(name); }
  @Get('qa') qa(@Query('q') q?: string) { return this.studio.qa(String(q ?? '')); }
  // ── #5309, п. 3: справка и ответы с версиями. Черновик и песочница — ключу можно; для всех и откат — человек с кодом ──
  @Get('handbook/:name/versions') handbookVersions(@Param('name') name: string) { return this.studio.textVersions('handbook', name); }
  @Put('handbook/:name')
  handbookDraft(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Body() dto: HandbookDraftDto, @Req() req: Request) { return this.studio.handbookDraft(pc, name, dto, req.ip); }
  @Post('handbook/:name/versions/:v/sandbox') @HttpCode(200)
  handbookSandbox(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textSandbox(pc, 'handbook', name, Number(v), req.ip); }
  @Post('handbook/:name/versions/:v/activate') @PcStepUp() @HttpCode(200)
  handbookActivate(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textActivate(pc, 'handbook', name, Number(v), req.ip); }
  @Post('handbook/:name/rollback') @PcStepUp() @HttpCode(200)
  handbookRollback(@CurrentPc() pc: PcAuth, @Param('name') name: string, @Req() req: Request) { return this.studio.textRollback(pc, 'handbook', name, req.ip); }
  @Post('qa') @HttpCode(200)
  qaNew(@CurrentPc() pc: PcAuth, @Body() dto: QaDraftDto, @Req() req: Request) { return this.studio.qaDraft(pc, null, dto, req.ip); }
  @Get('qa/:id/versions') qaVersions(@Param('id') id: string) { return this.studio.textVersions('qa', id); }
  @Put('qa/:id')
  qaDraft(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: QaDraftDto, @Req() req: Request) { return this.studio.qaDraft(pc, id, dto, req.ip); }
  @Post('qa/:id/versions/:v/sandbox') @HttpCode(200)
  qaSandbox(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textSandbox(pc, 'qa', id, Number(v), req.ip); }
  @Post('qa/:id/versions/:v/activate') @PcStepUp() @HttpCode(200)
  qaActivate(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Param('v') v: string, @Req() req: Request) { return this.studio.textActivate(pc, 'qa', id, Number(v), req.ip); }
  @Post('qa/:id/rollback') @PcStepUp() @HttpCode(200)
  qaRollback(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Req() req: Request) { return this.studio.textRollback(pc, 'qa', id, req.ip); }
}
