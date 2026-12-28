import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { DatabaseModule } from './database/database.module';
import { CacheModule } from './cache/cache.module';
import { MessagingModule } from './messaging/rabbitmq.service';
import { AllExceptionsFilter } from './common/http/all-exceptions.filter';
import { ResponseInterceptor } from './common/http/response.interceptor';
import { IdempotencyInterceptor } from './common/http/idempotency.interceptor';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { RolesGuard } from './common/auth/roles.guard';

import { HealthModule } from './modules/health/health.module';
import { PconsoleModule } from './modules/pconsole/pconsole.module';
import { AppErrorsModule } from './modules/app-errors/app-errors.module';
import { AppInstallsModule } from './modules/app-installs/app-installs.module';
import { SharedSecretsModule } from './modules/shared-secrets/shared-secrets.module';
import { LeadsModule } from './modules/leads/leads.module';
import { DemoShareModule } from './modules/demo-share/demo-share.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { SupportModule } from './modules/support/support.module';
import { BotTextsModule } from './modules/bot-texts/bot-texts.service';
import { PlatformModule } from './modules/platform/platform.module';
import { MobileModule } from './modules/mobile/mobile.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { AnthillModule } from './modules/anthill/anthill.module';
import { DealsModule } from './modules/deals/deals.module';
import { BoardModule } from './modules/board/board.module';
import { FlowModule } from './modules/flow/flow.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { EconomicsModule } from './modules/economics/economics.module';
import { TimeTrackingModule } from './modules/timetracking/timetracking.module';
import { RatesModule } from './modules/rates/rates.module';
import { AiModule } from './modules/ai/ai.module';
import { TelegramModule } from './modules/telegram/telegram.module';
import { StandupModule } from './modules/standup/standup.module';
import { TelegramBotModule } from './modules/telegram-bot/telegram-bot.module';
import { VelocityModule } from './modules/velocity/velocity.module';
import { ReportsModule } from './modules/reports/reports.module';
import { ForecastModule } from './modules/forecast/forecast.module';
import { FilesModule } from './modules/files/files.module';
import { TeamModule } from './modules/team/team.module';
import { OrgModule } from './modules/org/org.module';
import { InvitesModule } from './modules/team/invites.module';
import { AccountModule } from './modules/account/account.module';
import { TaskCardModule } from './modules/taskcard/taskcard.module';
import { BeforeAfterModule } from './modules/before-after/before-after.module';
import { ProjectHubModule } from './modules/project-hub/project-hub.module';
import { TagsModule } from './modules/tags/tags.module';
import { LegalModule } from './modules/legal/legal.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { ChatAnalysisModule } from './modules/chat-analysis/chat-analysis.module';
import { SecurityModule } from './modules/security/security.module';
import { AiPlanModule } from './modules/ai-plan/ai-plan.module';
import { BillingModule } from './modules/billing/billing.module';
import { PartnersModule } from './modules/partners/partners.module';
import { TgChainModule } from './modules/tg-chain/tg-chain.module';
import { SalesLeadsModule } from './modules/sales-leads/sales-leads.module';
import { ApiTokensModule } from './modules/api-tokens/api-tokens.module';
import { AgentStudioModule } from './modules/agent-studio/agent-studio.module';
import { AgentLoopsModule } from './modules/agent-loops/agent-loops.module';
import { SprintsModule } from './modules/sprints/sprints.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { DiagModule } from './modules/diagnostics/diag.module';
import { BitrixModule } from './modules/integrations/bitrix/bitrix.module';
import { YougileModule } from './modules/integrations/yougile/yougile.module';
import { FileImportModule } from './modules/integrations/file/file-import.module';
import { TrelloModule } from './modules/integrations/trello/trello.module';
import { NotionModule } from './modules/integrations/notion/notion.module';
import { KnowledgeModule } from './modules/knowledge/knowledge.module';
import { GdocsModule } from './modules/gdocs/gdocs.module';
import { GoogleModule } from './modules/google/google.module';
import { NlModule } from './modules/nl/nl.module';
import { InboxModule } from './modules/inbox/inbox.module';
import { AgentsModule } from './modules/agents/agents.module';
import { BrainModule } from './modules/brain/brain.module';
import { PortalModule } from './modules/portal/portal.module';
import { PromptsModule } from './modules/prompts/prompts.module';
import { MeetingsModule } from './modules/meetings/meetings.module';
import { MediaModule } from './modules/media/media.module';
import { NavModule } from './modules/nav/nav.module';
import { FocusModule } from './modules/focus/focus.module';
import { FocusBriefModule } from './modules/focus-brief/focus-brief.module';
import { GuestPortalModule } from './modules/guest-portal/guest-portal.module';
import { ClientsModule } from './modules/clients/clients.module';
import { MailboxModule } from './modules/mailbox/mailbox.module';
import { RadarModule } from './modules/radar/radar.module';
import { DecisionRunModule } from './modules/decision-run/decision-run.module';
import { SearchModule } from './modules/search/search.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { SecretaryModule } from './modules/secretary/secretary.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { ChatsModule } from './modules/chats/chats.module';
import { ChatPlusModule } from './modules/chat-plus/chat-plus.module';
import { ChatActionsModule } from './modules/chat-actions/chat-actions.module'; // #4902 пп. 7–8
import { MeetingMemoryModule } from './modules/meeting-memory/meeting-memory.module'; // #4902 п. 12
import { ClipInsightModule } from './modules/clip-insight/clip-insight.module'; // #4902 п. 14
import { ProjectSecretsModule } from './modules/project-secrets/project-secrets.module';
import { ClientChatModule } from './modules/client-chat/client-chat.module'; // #4902 п. 15
import { ChatDecisionsModule } from './modules/chat-decisions/chat-decisions.module'; // #4902 п. 9
import { LinkCardsModule } from './modules/link-cards/link-cards.module';
import { MigrationImportModule } from './modules/migration-import/migration-import.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { CalendarPlusModule } from './modules/calendar-plus/calendar-plus.module';
import { CatcherModule } from './modules/catcher/catcher.module';
import { StickersModule } from './modules/stickers/stickers.module';
import { FocusPlusModule } from './modules/focus-plus/focus-plus.module';
import { BookingModule } from './modules/booking/booking.module';
import { FeedModule } from './modules/feed/feed.module';
import { ProactiveModule } from './modules/proactive/proactive.module';
import { CommitmentsModule } from './modules/commitments/commitments.module';
import { WorkloadModule } from './modules/workload/workload.module';
import { SecretaryDocsModule } from './modules/secretary-docs/secretary-docs.module';
import { WorkloadActionsModule } from './modules/workload/workload-actions.module';
import { SmartReplyModule } from './modules/smart-reply/smart-reply.module';
import { SecretarySkillsModule } from './modules/secretary-skills/secretary-skills.module';
import { FeedbackCoreModule } from './modules/feedback/nps-state.service';
import { VaultModule } from './modules/vault/vault.module';
import { FeedbackModule } from './modules/feedback/feedback.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        // секреты per-token задаются в sign/verify; здесь дефолт для access
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      }),
    }),
    DatabaseModule,
    // #4675: журнал согласий с политиками — глобальный, до модулей, которые в него пишут
    LegalModule,
    CacheModule,
    MessagingModule,
    HealthModule,
    PconsoleModule,
    AppErrorsModule,
    AppInstallsModule,
    SharedSecretsModule,
    LeadsModule,
    DemoShareModule,
    AuthModule,
    UsersModule,
    TenantsModule,
    PlatformModule,
    MobileModule,
    MetricsModule,
    ProjectsModule,
    TasksModule,
    SupportModule,
    BotTextsModule,
    AnthillModule,
    NotificationsModule,
    DiagModule,
    DealsModule,
    BoardModule,
    FlowModule,
    RealtimeModule,
    EconomicsModule,
    TimeTrackingModule,
    RatesModule,
    AiModule,
    TelegramModule,
    StandupModule,
    TelegramBotModule,
    VelocityModule,
    ReportsModule,
    ForecastModule,
    FilesModule,
    TeamModule,
    OrgModule,
    InvitesModule,
    AccountModule,
    TaskCardModule,
    BeforeAfterModule,
    ProjectHubModule,
    TagsModule,
    TemplatesModule,
    OnboardingModule,
    AnalyticsModule,
    ChatAnalysisModule,
    SecurityModule,
    // тарифы ИИ (ТЗ-33): что ИИ можно, интернет-кредиты
    AiPlanModule,
    BillingModule,
    PartnersModule,
    SalesLeadsModule,
    TgChainModule,
    // #5127: ключи доступа по API для внешних помощников (обучение бота извне)
    ApiTokensModule,
    // #5127: «Обучение агента» в консоли владельца + API для Claude Code
    AgentStudioModule,
    // #5176: фоновый помощник QEVO-бота
    AgentLoopsModule,
    SprintsModule,
    BitrixModule,
    YougileModule,
    FileImportModule,
    TrelloModule,
    NotionModule,
    KnowledgeModule,
    GdocsModule,
    GoogleModule,
    NlModule,
    InboxModule,
    AgentsModule,
    BrainModule,
    PortalModule,
    PromptsModule,
    MeetingsModule,
    MediaModule,
    CalendarModule,
    CalendarPlusModule,
    CatcherModule, // #5228 Ловец договорённостей
    StickersModule, // #4997: стикеры-напоминалки
    FocusPlusModule,
    BookingModule,
    FeedModule,
    ProactiveModule,
    CommitmentsModule,
    WorkloadModule,
    SecretaryDocsModule, // #1476: сроки документов, поздравления клиентам, проверка договора, чеки
    WorkloadActionsModule,
    SmartReplyModule,
    SecretarySkillsModule,
    NavModule,
    FocusModule,
    FocusBriefModule,
    GuestPortalModule,
    ClientsModule,
    MailboxModule,
    RadarModule,
    // #4890: разбор решений по одной карточке в «Фокусе дня»
    DecisionRunModule,
    SearchModule,
    ApprovalsModule,
    SecretaryModule,
    AssistantModule,
    ChatsModule,
    ChatPlusModule,
    ChatActionsModule,
    MeetingMemoryModule, // #4902 п. 12: прошлая встреча и «Кратко до сих пор»
    ClipInsightModule, // #4902 п. 14: видео и голос → текст и задачи
    ProjectSecretsModule,
    ClientChatModule, // #4902 п. 15: клиент в чате без регистрации
    ChatDecisionsModule, // #4902 п. 9: вкладка «Решения»
    LinkCardsModule,
    MigrationImportModule,
    FeedbackCoreModule,
    FeedbackModule,
    VaultModule, // #5682: раздел «Доступы»
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
