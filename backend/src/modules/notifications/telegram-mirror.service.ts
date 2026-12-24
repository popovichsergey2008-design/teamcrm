import { Injectable, Logger } from '@nestjs/common';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import { MailRow, NotificationsRepository } from './notifications.repository';
import { InboxRepository } from './inbox.repository';
import { CHAT_DIRECT_KEY, MIRROR_EVENT_KEY } from './mail.templates';
import { isImportant } from './inbox-rules';
import { mirrorText } from './telegram-mirror.text';
import { RealtimeService } from '../realtime/realtime.service';
import { DbService } from '../../database/db.service';

/**
 * Дубль почтового уведомления в личный чат сотрудника с ботом.
 *
 * Почему в чат вообще: письмо доходит когда доходит — внешний сервис, спам-фильтр,
 * почта на телефоне, которую открывают вечером. О новой задаче или встрече через час
 * узнавать поздно. Сообщение боту приходит сразу и туда, куда человек смотрит.
 *
 * Почему здесь, а не в доменных сервисах: через очередь писем проходит ВСЁ, что мы
 * вообще шлём наружу. Дублируя тут, мы покрываем и задачи, и календарь, и любые
 * будущие письма — их авторам не придётся помнить про второй канал.
 *
 * Приватность: пишем только в личный чат человека, найденный по его собственной
 * привязке. Ни групп, ни общих каналов — уведомление видит адресат и никто больше.
 */
@Injectable()
export class TelegramMirror {
  private readonly log = new Logger('TelegramMirror');

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly telegram: TelegramService,
    private readonly sender: TelegramSender,
    private readonly inbox: InboxRepository,
    private readonly realtime: RealtimeService,
    private readonly db: DbService,
  ) {}

  /** Один вызов — одно сообщение: звонящий может дёргать приглашение несколько раз. */
  private readonly callSent = new Map<string, number>();

  /**
   * Позвали в созвон, а человека нет у компьютера (#4682) — сообщение в Telegram, как о
   * личном сообщении. «Нет у компьютера» — нет в сети (приложение закрыто) или сам поставил
   * «отошёл». Кто сидит в QEVO, услышит звонок там: дубль в Telegram ему не нужен.
   * Настройка та же, что у личных сообщений; глубокая работа — молчим.
   */
  async callInvite(m: { tenantId: string; userId: string; meetingId: string; callerName: string }): Promise<boolean> {
    if (!this.sender.enabled || !m.userId) return false;
    const key = `${m.userId}:${m.meetingId}`;
    const now = Date.now();
    for (const [k, at] of this.callSent) if (now - at > 10 * 60_000) this.callSent.delete(k);
    if (this.callSent.has(key)) return false;
    try {
      const away = !this.realtime.isOnline(m.tenantId, m.userId)
        || (await this.db.one<{ s: string | null }>(`SELECT presence_status AS s FROM users WHERE tenant_id=$1 AND id=$2`, [m.tenantId, m.userId]))?.s === 'away';
      if (!away) return false;
      if (!(await this.repo.prefEnabled(m.tenantId, m.userId, CHAT_DIRECT_KEY))) return false;
      if (await this.inbox.isQuiet(m.tenantId, m.userId)) return false;
      const chatId = await this.telegram.chatIdOf(m.tenantId, m.userId);
      if (!chatId) return false;
      this.callSent.set(key, now);
      const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
      // по ссылке приложение откроется, и вызов придёт заново, пока звонящий ждёт
      await this.sender.sendMessage(chatId, `📞 ${m.callerName || 'Коллега'} зовёт вас в созвон. Ответить: ${base}/chat`);
      return true;
    } catch (e) {
      this.callSent.delete(key);
      this.log.warn(`о звонке в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Сообщение сотруднику в его личный чат, без письма.
   *
   * Тем же каналом и с той же настройкой, что и дубли почты: человек один раз решил,
   * писать ли ему в Telegram, и решение должно действовать для всего, что мы шлём.
   * Возвращает, дошло ли, — зовущему это нужно, чтобы не считать доставленным то,
   * чего не было.
   */
  async push(tenantId: string, userId: string, text: string): Promise<boolean> {
    if (!this.sender.enabled || !userId || !text.trim()) return false;
    try {
      if (!(await this.repo.prefEnabled(tenantId, userId, MIRROR_EVENT_KEY))) return false;
      const chatId = await this.telegram.chatIdOf(tenantId, userId);
      if (!chatId) return false;
      await this.sender.sendMessage(chatId, text);
      return true;
    } catch (e) {
      this.log.warn(`сообщение в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * #4920, п. 10: гостю встречи — не только письмо. Гость не пользователь CRM, но если он
   * контакт клиента и уже запускал бота (итоги встречи в Telegram, #1525), его чат известен:
   * напоминание уходит туда же. Нет связи — молчим, письмо всё равно ушло.
   */
  async guest(tenantId: string, email: string, text: string): Promise<boolean> {
    if (!this.sender.enabled || !email?.trim() || !text.trim()) return false;
    try {
      const rows = await this.db.many<{ telegram_chat_id: string }>(
        `SELECT DISTINCT l.telegram_chat_id
           FROM client_contacts c JOIN client_telegram_links l ON l.tenant_id = c.tenant_id AND l.contact_id = c.id AND l.revoked_at IS NULL
          WHERE c.tenant_id = $1 AND c.email_norm = lower(btrim($2)) LIMIT 3`,
        [tenantId, email]);
      for (const r of rows) await this.sender.sendMessage(r.telegram_chat_id, text);
      return rows.length > 0;
    } catch (e) {
      this.log.warn(`напоминание гостю в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /** Как push(), но с кнопками и номером сообщения — чтобы потом поправить или убрать его (#5537). */
  async pushTracked(tenantId: string, userId: string, text: string, keyboard: unknown[][]): Promise<{ chatId: string; messageId: string } | null> {
    if (!this.sender.enabled || !userId || !text.trim()) return null;
    try {
      if (!(await this.repo.prefEnabled(tenantId, userId, MIRROR_EVENT_KEY))) return null;
      const chatId = await this.telegram.chatIdOf(tenantId, userId);
      if (!chatId) return null;
      const m = await this.sender.call<{ message_id?: number }>('sendMessage', { chat_id: chatId, text: text.slice(0, 3900), reply_markup: { inline_keyboard: keyboard } });
      return m?.message_id ? { chatId: String(chatId), messageId: String(m.message_id) } : null;
    } catch (e) {
      this.log.warn(`напоминание в Telegram не ушло: ${(e as Error).message}`);
      return null;
    }
  }

  /** Переписать своё сообщение без кнопок. */
  async editMessage(chatId: string, messageId: string, text: string): Promise<void> {
    await this.sender.call('editMessageText', { chat_id: chatId, message_id: Number(messageId), text: text.slice(0, 3900) });
  }

  /** Убрать своё сообщение (его сменило новое). */
  async removeMessage(chatId: string, messageId: string): Promise<void> {
    await this.sender.call('deleteMessage', { chat_id: chatId, message_id: Number(messageId) });
  }

  /**
   * Сообщение с кнопками (#4891, п. 12: план дня «✓ Принять» / «Открыть в Qevo»). Та же
   * настройка дублей в Telegram; в тишине «Завершить день» — молчим.
   */
  async pushButtons(tenantId: string, userId: string, text: string, keyboard: unknown[][]): Promise<boolean> {
    if (!this.sender.enabled || !userId || !text.trim()) return false;
    try {
      if (!(await this.repo.prefEnabled(tenantId, userId, MIRROR_EVENT_KEY))) return false;
      if (await this.inbox.isQuiet(tenantId, userId)) return false;
      const chatId = await this.telegram.chatIdOf(tenantId, userId);
      if (!chatId) return false;
      await this.sender.sendMessage(chatId, text, { inline_keyboard: keyboard });
      return true;
    } catch (e) {
      this.log.warn(`сообщение с кнопками в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Голосовой бриф (ТЗ-21, решение 11.10): голосом — только если приватность push в
   * компании «полностью». Голос не замаскировать: в нём имена клиентов и проектов, а
   * Telegram — чужой сервер. Иначе — ничего (текстовый бриф уходит своим путём).
   */
  async voice(tenantId: string, userId: string, audio: Buffer, caption: string): Promise<boolean> {
    if (!this.sender.enabled || !userId) return false;
    try {
      if ((await this.inbox.pushPrivacyOf(tenantId)) !== 'full') return false;
      if (!(await this.repo.prefEnabled(tenantId, userId, MIRROR_EVENT_KEY))) return false;
      if (await this.inbox.isQuiet(tenantId, userId)) return false;
      const chatId = await this.telegram.chatIdOf(tenantId, userId);
      if (!chatId) return false;
      return await this.sender.sendVoice(chatId, audio, caption);
    } catch (e) {
      this.log.warn(`голосовое в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Личное сообщение или упоминание — сразу в Telegram (просьба заказчика).
   *
   * Писем о переписке мы не шлём: это был бы спам на каждое «ок». Но личное
   * обращение и «@имя» — не шум, их ждут. Поэтому отдельный повод и отдельный
   * переключатель в профиле; групповые чаты сюда не идут.
   *
   * Молча ничего не делает, если Telegram не привязан или повод выключен.
   */
  async chatMessage(m: {
    tenantId: string; userId: string; authorName: string | null;
    chatTitle: string | null; text: string; mention: boolean; path: string;
  }): Promise<boolean> {
    if (!this.sender.enabled || !m.userId) return false;
    try {
      if (!(await this.repo.prefEnabled(m.tenantId, m.userId, CHAT_DIRECT_KEY))) return false;
      // глубокая работа — без дубля в Telegram: сообщение ждёт в QEVO (ТЗ-16)
      if (await this.inbox.isQuiet(m.tenantId, m.userId)) return false;
      const chatId = await this.telegram.chatIdOf(m.tenantId, m.userId);
      if (!chatId) return false;
      const who = m.authorName ?? 'Коллега';
      const head = m.mention
        ? `${who} упомянул вас${m.chatTitle ? ` в «${m.chatTitle}»` : ''}`
        : `Личное сообщение от ${who}`;
      const body = String(m.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 400) || 'вложение';
      const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
      await this.sender.sendMessage(chatId, `${head}:\n${body}\n${base}${m.path}`);
      return true;
    } catch (e) {
      this.log.warn(`сообщение чата в Telegram не ушло: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Одно письмо — одно сообщение. Зовётся до попытки отправки почты намеренно:
   * если письмо не уйдёт (нет ключа, битый адрес, спам-фильтр), человек всё равно
   * узнает о событии. Ошибки глотаем — очередь писем из-за мессенджера стоять не должна.
   */
  async mirror(row: MailRow): Promise<void> {
    if (!this.sender.enabled || !row.user_id || row.tg_sent_at) return;
    // план дня и итоги недели Фокус шлёт в Telegram сам, с кнопками (#4891) — без дубля письма
    if (row.event_key?.startsWith('focus.')) return;
    try {
      if (!(await this.repo.prefEnabled(row.tenant_id, row.user_id, MIRROR_EVENT_KEY))) return;
      if (await this.inbox.silent(row.tenant_id, row.user_id, row.event_key)) return;
      // #4902, п. 1: в Telegram — только важное (упоминания, личное, решения, назначенное, звонки)
      if (!isImportant(row.event_key) && !(await this.inbox.notifyPrefs(row.tenant_id, row.user_id)).telegramAll) return;
      const chatId = await this.telegram.chatIdOf(row.tenant_id, row.user_id);
      if (!chatId) return; // Telegram не привязан — это норма, а не ошибка

      const text = mirrorText(row.subject, row.body_text);
      // Вложение (.ics встречи) в чат не тянем: файл лежит в письме, а в чате
      // человеку нужна сама новость и ссылка на карточку.
      const note = row.attachments?.length ? `${text}\n\nФайл встречи — в письме на почте.` : text;

      await this.sender.sendMessage(chatId, note);
      await this.repo.markTelegramSent(row.id);
    } catch (e) {
      this.log.warn(`дубль письма #${row.id} в Telegram не ушёл: ${(e as Error).message}`);
    }
  }
}
