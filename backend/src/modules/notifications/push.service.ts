import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../cache/redis.service';
import { RealtimeService } from '../realtime/realtime.service';
import { FcmSender } from './fcm.sender';
import { InboxRepository, InboxRow } from './inbox.repository';
import { MailRow } from './notifications.repository';

/** Сообщение чата для push: кому, откуда, что показать (ТЗ-9, волна 6). */
export interface ChatPushInput {
  tenantId: string;
  chatId: string;
  /** dm | group | channel | project | task */
  chatKind: string;
  chatTitle: string | null;
  authorId: string;
  authorName: string | null;
  text: string;
  /** Нажатие открывает чат на этом сообщении (#5661). */
  messageId?: string | null;
  /** Все получатели сообщения (без автора отфильтруем сами). */
  recipients: string[];
  /** Кого упомянули: им шлём и при режиме «только упоминания». */
  mentioned: string[];
  /** Режимы уведомлений участников: all | mentions | none (нет строки — all). */
  modes: { user_id: string; notify: string }[];
  /** Ветка — в путь, чтобы открыть её сразу. */
  threadRootId?: string | null;
}

/** Виды писем о задачах: их строку в ящике заводит центр уведомлений, письмо к ней пристёгивается (#4655). */
const TASK_MAIL_KEYS = new Set(['task.created', 'task.commented', 'task.status']);
/** Виды писем, у которых строку в ящике и push уже отдал personal() — письмо ящик не трогает (#5197). */
const PERSONAL_MAIL_KEYS = new Set(['sprint']);

/** Не чаще одного push по одному чату одному человеку за это время — иначе оживлённая группа шлёт очередь. */
const CHAT_PUSH_THROTTLE_S = 120;

/**
 * Ящик + push для каждого письма из очереди (ТЗ-9, волна 4).
 *
 * Зовётся воркером до отправки письма, как и дубль в Telegram: событие обязано лечь
 * в ящик независимо от судьбы письма. Push — сигнал «есть новое», а не носитель
 * события: телефон, проснувшись, догоняет ящик по курсору.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger('Push');

  constructor(
    private readonly inbox: InboxRepository,
    private readonly fcm: FcmSender,
    private readonly realtime: RealtimeService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Задача увидена (`userId`) или больше не актуальна для всех (`null`): гасим её записи
   * в ящике и говорим устройствам пересчитать значок и шторку (#1531).
   */
  async taskSeen(tenantId: string, taskId: string, userId: string | null): Promise<void> {
    try {
      const users = await this.inbox.markTaskRead(String(tenantId), String(taskId), userId ? String(userId) : null);
      if (users.length) this.realtime.emitToUsers(String(tenantId), users, 'inbox.read', { taskId: String(taskId) });
    } catch (e) {
      this.log.warn(`ящик: отметка задачи ${taskId}: ${(e as Error).message}`);
    }
  }

  /**
   * Человек прочитал чат или ветку — гасим их уведомления в ящике и говорим его
   * устройствам пересчитать значок (#1538). Ошибка здесь не должна ломать чтение.
   */
  async chatRead(tenantId: string, userId: string, chatId: string, threadRootId: string | null = null): Promise<void> {
    try {
      const path = threadRootId ? `/chat/${chatId}/thread/${threadRootId}` : `/chat/${chatId}`;
      // прочитал на одном устройстве — счётчик чатов на остальных гаснет сразу (#1531)
      this.realtime.emitToUsers(tenantId, [String(userId)], 'chat.self-read', { chatId: String(chatId) });
      if (await this.inbox.markPathRead(String(userId), path)) {
        this.realtime.emitToUsers(tenantId, [String(userId)], 'inbox.read', { path });
      }
    } catch (e) {
      this.log.warn(`ящик: отметка прочтения ${chatId}: ${(e as Error).message}`);
    }
  }

  /** Человек ответил на напоминание — его записи по этим адресам гаснут на всех устройствах (#5537). */
  async pathsSeen(tenantId: string, userId: string, paths: string[], eventKeys: string[]): Promise<void> {
    try {
      const ids = await this.inbox.markPathsRead(userId, paths, eventKeys);
      // и когда запись уже прочитана: открытая на другом устройстве доска стикеров обновляется по этому сигналу
      this.realtime.emitToUsers(tenantId, [userId], 'inbox.read', { ids });
    } catch (e) {
      this.log.warn(`ящик: погасить напоминание: ${(e as Error).message}`);
    }
  }

  /**
   * Сообщение чата → тем, кого нет в сети (ТЗ-9, волна 6).
   *
   * Письмами чаты не ходят (это был бы спам), поэтому сюда — напрямую, минуя очередь.
   * Правила: автору не шлём; кто сейчас в приложении — видит сообщение сам; режим
   * «только упоминания» уважаем; «выключено» — молчим; по одному чату одному человеку
   * — не чаще раза в две минуты (дедуп в Redis), чтобы живая группа не заваливала
   * телефон. Запись в ящик — всегда (без письма, mail_id пуст): по курсору телефон
   * увидит её, даже если push сглотнули.
   */
  async chatMessage(m: ChatPushInput): Promise<void> {
    try {
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const modes = new Map(m.modes.map((x) => [String(x.user_id), x.notify]));
      const mentioned = new Set(m.mentioned.map(String));
      const path = m.threadRootId ? `/chat/${m.chatId}/thread/${m.threadRootId}` : `/chat/${m.chatId}`;
      const isDm = m.chatKind === 'dm';
      const who = m.authorName ?? 'Сообщение';
      const where = isDm ? who : `${m.chatTitle ?? 'Чат'} · ${who}`;
      for (const userId of new Set(m.recipients.map(String))) {
        if (userId === String(m.authorId)) continue;
        const mode = modes.get(userId) ?? 'all';
        if (mode === 'none') continue;
        if (mode === 'mentions' && !mentioned.has(userId)) continue;
        // Своё сообщение автор видит сам; в ящик пишем всегда — это правда о событии.
        const item = await this.inbox.record({
          tenantId: m.tenantId, userId, mailId: null, eventKey: mentioned.has(userId) ? 'chat.mention' : 'chat.message',
          title: where, body: PushService.previewOf(m.text), path,
          details: m.messageId ? { messageId: String(m.messageId) } : null,
        });
        if (!item || !this.fcm.enabled) continue;
        // #4902, п. 1: «Только важное» — в группах push лишь при упоминании; личные — всегда
        if (!isDm && !mentioned.has(userId) && (await this.inbox.notifyPrefs(m.tenantId, userId)).mode === 'important') continue;
        if (!(await this.allowChatPush(userId, m.chatId))) continue;
        // глубокая работа или «упоминания — только во Входящие»: сообщение лежит в ящике, телефон молчит
        if (await this.inbox.silent(m.tenantId, userId, mentioned.has(userId) ? 'chat.mention' : 'chat.message')) continue;

        /*
          Куда слать.

          Раньше здесь стояла проверка «человек в сети» — и открытая на компьютере
          вкладка глушила телефон весь день: уведомления не приходили вообще. Теперь
          молчит только то устройство, в которое человек смотрит прямо сейчас.
        */
        const targets = (await this.inbox.pushTargets(userId)).filter((t) => !t.active);
        if (!targets.length) continue;
        const badge = await this.inbox.unreadCount(userId);
        const title = privacy === 'hide' ? 'QEVO' : where;
        const body = privacy === 'full' ? item.body : privacy === 'sender_only' ? 'Новое сообщение' : 'Есть новое';
        for (const t of targets) {
          const outcome = await this.fcm.send(t.push_token, {
            title, body, badge, // path — ключ записи в шторке, open — куда ведёт нажатие
            data: { path, open: m.messageId ? `${path}?m=${m.messageId}` : path, inboxId: String(item.id), eventKey: item.event_key, chatId: m.chatId },
          });
          if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
        }
      }
    } catch (e) {
      this.log.warn(`push по чату ${m.chatId}: ${(e as Error).message}`);
    }
  }

  /**
   * Входящий звонок (ТЗ-9, волна 7): push с высоким приоритетом всем устройствам человека.
   *
   * В ящик не пишем — звонок не новость, а событие на минуту: пропущенный виден в
   * митах. Один push на звонок на человека (дедуп в Redis на минуту): звонящий может
   * дёргать приглашение несколько раз, телефон должен зазвонить один раз.
   * Что видно на экране блокировки — по политике организации: имя звонящего или
   * просто «Входящий звонок».
   */
  async callInvite(m: { tenantId: string; userId: string; meetingId: string; callerName: string }): Promise<void> {
    if (!this.fcm.enabled) return;
    try {
      const targets = await this.inbox.pushTargets(m.userId);
      if (!targets.length) return;
      try {
        const r = await this.redis.client.set(`push:call:${m.userId}:${m.meetingId}`, '1', 'EX', 60, 'NX');
        if (r !== 'OK') return;
      } catch { /* без Redis — шлём */ }
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const title = privacy === 'hide' ? 'QEVO' : `Входящий звонок · ${m.callerName}`;
      const body = privacy === 'hide' ? 'Входящий звонок' : 'Откройте, чтобы ответить';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title, body, data: { type: 'call', meetingId: m.meetingId, path: '/chat', eventKey: 'meet.incoming-call' },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
    } catch (e) {
      this.log.warn(`push о звонке ${m.meetingId}: ${(e as Error).message}`);
    }
  }

  /**
   * Глубокая работа (ТЗ-16, волна 8): стук «срочно» и «фокус завершён».
   *
   * Стук — критичный: идёт на все устройства, кроме того, в которое человек смотрит
   * (там он и так появится на экране), и сквозь тишину фокуса — ради этого он и есть.
   * «Фокус завершён» — тому, кто свернул приложение: таймер считает сервер, а без
   * сигнала человек с телефоном не узнает, что время вышло.
   */
  async focusEvent(m: { tenantId: string; userId: string; kind: 'knock' | 'ended'; title: string; body: string }): Promise<void> {
    if (!this.fcm.enabled) return;
    try {
      const targets = (await this.inbox.pushTargets(m.userId)).filter((t) => !t.active);
      if (!targets.length) return;
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const hide = privacy === 'hide';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title: hide ? 'QEVO' : m.title,
          body: hide ? (m.kind === 'knock' ? 'Вас просят отвлечься — срочно' : 'Фокус завершён') : m.body,
          data: { type: `focus.${m.kind}`, path: '/focus', eventKey: `focus.${m.kind}` },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
    } catch (e) {
      this.log.warn(`push фокуса (${m.kind}): ${(e as Error).message}`);
    }
  }

  /**
   * Служба заботы (ТЗ-9, волна 10): человеку, который написал в поддержку и ушёл.
   *
   * Разговор с поддержкой не чат: ответ приходит через минуты или часы, и человек
   * к этому моменту закрыл приложение. Без push он узнаёт об ответе, когда сам
   * вспомнит. Шлём то, что требует его внимания: ответ, «подключился специалист»,
   * предложение созвона, «проверьте, всё работает?» и «мы выпустили исправление».
   * Кто сейчас в приложении — видит панель сам. Ответы подряд — один push на минуту
   * по разговору (дедуп в Redis); звонок и починка идут всегда. В ящик — всегда.
   */
  async supportEvent(m: {
    tenantId: string; userId: string; conversationId: string;
    kind: 'reply' | 'agent_joined' | 'call' | 'resolved' | 'fix' | 'done';
    title: string; body: string;
  }): Promise<void> {
    try {
      const path = `/support/${m.conversationId}`;
      const item = await this.inbox.record({
        tenantId: m.tenantId, userId: m.userId, mailId: null, eventKey: `support.${m.kind}`,
        title: m.title, body: m.body, path,
      });
      if (!item || !this.fcm.enabled) return;
      if (m.kind === 'reply' || m.kind === 'agent_joined') {
        try {
          const r = await this.redis.client.set(`push:support:${m.userId}:${m.conversationId}`, '1', 'EX', 60, 'NX');
          if (r !== 'OK') return;
        } catch { /* без Redis — шлём */ }
      }
      // Молчит только то устройство, в которое человек смотрит прямо сейчас.
      const targets = (await this.inbox.pushTargets(m.userId)).filter((t) => !t.active);
      if (!targets.length) return;
      const badge = await this.inbox.unreadCount(m.userId);
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const title = privacy === 'hide' ? 'QEVO' : m.title;
      const body = privacy === 'full' ? m.body : 'Служба заботы: есть новое';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title, body, badge,
          // «Готово» по прогрессу инженера — тихо: человек сам просил не дёргать его (ТЗ-34, 4.3)
          silent: m.kind === 'done',
          data: { type: 'support', path, inboxId: String(item.id), eventKey: item.event_key, conversationId: m.conversationId },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
    } catch (e) {
      this.log.warn(`push по обращению ${m.conversationId}: ${(e as Error).message}`);
    }
  }

  /**
   * Гостевая встреча: «гость ждёт в созвоне» и «скоро встреча — откройте комнату».
   *
   * Push уходит ВСЕМ устройствам, даже тому, что сейчас открыто: гость стоит за дверью,
   * и пропустить это хуже, чем получить лишний сигнал. Повторы гасит вызывающий.
   */
  async meetHost(m: { tenantId: string; userId: string; eventKey: string; title: string; body: string }): Promise<void> {
    try {
      const path = '/chat';
      const item = await this.inbox.record({
        tenantId: m.tenantId, userId: m.userId, mailId: null, eventKey: m.eventKey, title: m.title, body: m.body, path,
      });
      if (!item || !this.fcm.enabled) return;
      const targets = await this.inbox.pushTargets(m.userId);
      if (!targets.length) return;
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const title = privacy === 'hide' ? 'QEVO' : m.title;
      const body = privacy === 'full' ? m.body : 'Встреча с гостем: откройте приложение';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title, body, data: { path, inboxId: String(item.id), eventKey: m.eventKey },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
    } catch (e) {
      this.log.warn(`push о гостевой встрече: ${(e as Error).message}`);
    }
  }

  /**
   * Личное уведомление от секретаря (ТЗ-18): напоминание, отчёт регулярной задачи,
   * сводка. В ящик — всегда; в открытое приложение — сигналом через сокет; push —
   * на свёрнутые устройства и не в тишине фокуса: напоминание, пришедшее посреди
   * глубокой работы, ломает ровно то, ради чего фокус включали. Telegram шлёт
   * вызывающий (TelegramMirror.push) — у него свой выключатель.
   */
  async personal(m: {
    tenantId: string; userId: string; eventKey: string; title: string; body: string; path: string; push?: boolean;
    /** #4665: всплывашка в открытом браузере (без неё запись видна только +1 на колокольчике). */
    toast?: boolean;
    /** Задача записи и подробности для строки центра уведомлений. */
    taskId?: string | null;
    details?: Record<string, unknown> | null;
  }): Promise<boolean> {
    try {
      const item = await this.inbox.record({
        tenantId: m.tenantId, userId: m.userId, mailId: null, eventKey: m.eventKey, title: m.title, body: m.body, path: m.path,
        taskId: m.taskId ?? null, details: m.details ?? null,
      });
      if (!item) return false;
      this.realtime.emitToUsers(m.tenantId, [m.userId], 'inbox.item', m.toast
        ? { id: String(item.id), eventKey: item.event_key, title: item.title, body: item.body, path: item.path, toast: true }
        : { id: String(item.id), eventKey: item.event_key });
      if (!this.fcm.enabled || m.push === false) return true;
      if (await this.inbox.silent(m.tenantId, m.userId, m.eventKey).catch(() => false)) return true;
      const targets = (await this.inbox.pushTargets(m.userId)).filter((t) => !t.active);
      if (!targets.length) return true;
      const privacy = await this.inbox.pushPrivacyOf(m.tenantId);
      const badge = await this.inbox.unreadCount(m.userId);
      const title = privacy === 'hide' ? 'QEVO' : m.title;
      const body = privacy === 'full' ? m.body : privacy === 'sender_only' ? 'Откройте, чтобы прочитать' : 'Есть новое';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title, body, badge, data: { path: m.path, inboxId: String(item.id), eventKey: m.eventKey },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
      return true;
    } catch (e) {
      this.log.warn(`личное уведомление ${m.eventKey}: ${(e as Error).message}`);
      return false;
    }
  }

  private async allowChatPush(userId: string, chatId: string): Promise<boolean> {
    try {
      const r = await this.redis.client.set(`push:chat:${userId}:${chatId}`, '1', 'EX', CHAT_PUSH_THROTTLE_S, 'NX');
      return r === 'OK';
    } catch { return true; }
  }

  /** Путь внутри приложения из первой ссылки на наш домен в письме. */
  static pathOf(text: string): string | null {
    const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
    // письма, поставленные в очередь до переезда на app.qevo.one (26.10), ещё со старым адресом
    const bases = [...new Set([base, 'https://app.qevo.one', 'https://qevo.one'])]
      .map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const m = new RegExp(`(?:${bases})(/[^\\s)>"']*)`).exec(text ?? '');
    if (!m) return null;
    // ссылки на API (отписка) — не маршрут приложения
    return m[1].startsWith('/api/') ? null : m[1];
  }

  /** Первый абзац письма без ссылок — то, что уместно показать на экране блокировки. */
  static previewOf(text: string, subject?: string): string {
    // #5195: письмо начинается с заголовка — во «Входящих» выходило «+1 месяц начислен» дважды, без новой даты
    const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
    const parts = String(text ?? '').split(/\n\s*\n/);
    const first = parts.find((x) => norm(x) && (!subject || norm(x) !== norm(subject))) ?? parts[0] ?? '';
    return first
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
  }

  async deliver(row: MailRow): Promise<void> {
    if (!row.user_id) return;
    /*
      #5197 п. 1: события спринтов строку в ящике и push уже отдали сами (personal() с
      текстом и кнопками); письмо — только письмо. Раньше рядом вставала вторая строка с
      заголовком вместо текста: «Спринт 50 начался» дважды, «Через 30 минут» дважды.
    */
    if (PERSONAL_MAIL_KEYS.has(row.event_key)) return;
    let item: InboxRow | null = null;
    /*
      Письма о задачах (#4655): строку в ящик уже положил центр уведомлений — с автором,
      задачей и подробностями. Письмо к ней только пристёгивается; второй строки и
      второго сигнала «есть новое» не будет. Строки нет — центр это событие человеку
      не адресовал (о его же действии), push тоже не нужен.
    */
    const fromCenter = TASK_MAIL_KEYS.has(row.event_key);
    try {
      item = fromCenter
        ? await this.inbox.attachMail(row.user_id, row.dedup_key, String(row.id))
        : await this.inbox.record({
          tenantId: row.tenant_id, userId: row.user_id, mailId: String(row.id), eventKey: row.event_key,
          title: row.subject, body: PushService.previewOf(row.body_text, row.subject), path: PushService.pathOf(row.body_text),
        });
    } catch (e) {
      this.log.warn(`ящик для письма #${row.id}: ${(e as Error).message}`);
      return;
    }
    // Живому приложению (сокет открыт, пусть и в фоне) — сигнал без push: оно само догонит ящик (волна 12).
    if (item && !fromCenter) this.realtime.emitToUsers(row.tenant_id, [row.user_id], 'inbox.item', { id: String(item.id), eventKey: item.event_key });
    if (!item || row.push_sent_at || !this.fcm.enabled) return;
    if (await this.inbox.silent(row.tenant_id, row.user_id, row.event_key).catch(() => false)) return;

    try {
      const targets = (await this.inbox.pushTargets(row.user_id)).filter((t) => !t.active);
      if (!targets.length) return;
      const privacy = await this.inbox.pushPrivacyOf(row.tenant_id);
      const badge = await this.inbox.unreadCount(row.user_id);
      /*
        Что видно на экране блокировки — по политике организации (D-07).
        sender_only: заголовок письма (в нём «кто и что»), без текста; hide — только
        факт; full — как есть.
      */
      const title = privacy === 'hide' ? 'QEVO' : item.title;
      const body = privacy === 'full' ? item.body : privacy === 'sender_only' ? 'Откройте, чтобы прочитать' : 'Есть новое';
      for (const t of targets) {
        const outcome = await this.fcm.send(t.push_token, {
          title, body, badge,
          data: { path: item.path ?? '', inboxId: String(item.id), eventKey: item.event_key },
        });
        if (outcome === 'invalid_token') await this.inbox.dropPushToken(t.id);
      }
      await this.inbox.markPushSent(String(row.id));
    } catch (e) {
      this.log.warn(`push для письма #${row.id}: ${(e as Error).message}`);
    }
  }
}