import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbService } from '../../database/db.service';
import { CalendarService } from '../calendar/calendar.service';
import { zonedParts } from '../calendar/find-time';
import { ChatsService } from '../chats/chats.service';
import { matchUserInText } from '../nl/nl.match';
import { looksLikeSticker } from '../stickers/sticker-rules';
import { StickersService } from '../stickers/stickers.service';
import { TelegramSender } from '../telegram/telegram.sender';
import * as T from './bot-texts';
import { Person } from './draft-rules';
import { clockReply, onlyWhen, yesNo } from './reply-rules';
import { cap, eventFrom, instantOf, isPast, messageFrom, QuickData, QuickKind, quickNext, QuickStep, quickView, stickerFrom, whenOf } from './quick-rules';
import { TelegramBotRepository } from './telegram-bot.repository';
import { TelegramBotWorkRepository, WINDOW_LIVE as LIVE } from './telegram-bot-work.repository';

interface Own { tenantId: string; userId: string }
interface Row { id: string; tg: string; data: QuickData; status: 'open' | 'creating' | 'created' | 'cancelled'; message_id: string | null }
const COLS = `id::text, telegram_user_id::text AS tg, data, status, message_id::text`;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Стикер, событие и сообщение из Telegram (#5600) — как задача: чего не сказали, спрашиваем
 * кнопками, потом итог и «Создать», «Изменить», «Отмена». До «Создать» ничего не создаётся.
 * Черновики — в той же таблице, что у задач; отличает их `kind`.
 */
@Injectable()
export class TelegramBotQuickService {
  private readonly log = new Logger('TelegramBotQuick');
  private readonly base: string;

  constructor(
    config: ConfigService,
    private readonly db: DbService,
    private readonly work: TelegramBotWorkRepository,
    private readonly bot: TelegramBotRepository,
    private readonly sender: TelegramSender,
    private readonly stickers: StickersService,
    private readonly calendar: CalendarService,
    private readonly chats: ChatsService,
  ) {
    this.base = (config.get<string>('APP_BASE_URL') || 'https://app.qevo.one').replace(/\/+$/, '');
  }

  async start(own: Own, tgId: string, chatId: string, kind: QuickKind, text: string, messageId: string | null = null): Promise<void> {
    const tz = await this.work.tzOf(own.tenantId, own.userId);
    const now = new Date();
    const d = kind === 'sticker' ? stickerFrom(text, now, tz, /напомин|напомн|напоминалк|не\s+забы/i.test(text))
      : kind === 'event' ? eventFrom(text, now, tz, await this.people(own)) : messageFrom(text, await this.people(own));
    const row = await this.db.one<Row>(
      `INSERT INTO telegram_task_drafts (telegram_user_id, tenant_id, user_id, data) VALUES ($1, $2, $3, $4::jsonb) RETURNING ${COLS}`,
      [tgId, own.tenantId, own.userId, JSON.stringify(d)]);
    if (messageId) { row!.message_id = messageId; await this.work.setWindow(row!.id, messageId); }
    await this.show(row!, own, chatId, quickNext(d));
  }

  async button(own: Own, tgId: string, chatId: string, arg: string, messageId: number | null): Promise<void> {
    const [id, op = '', val = ''] = arg.split('.');
    const row = /^\d{1,18}$/.test(id) ? await this.byId(id, tgId, own) : null;
    if (!row || row.status === 'cancelled') { await this.clear(chatId, messageId ? String(messageId) : null); return this.say(chatId, GONE); }
    if (messageId) row.message_id = String(messageId);
    const d = row.data;
    if (row.status === 'created') return op === 'u' ? this.undo(row, own, chatId) : this.show(row, own, chatId, 'done');
    await this.work.take(tgId, 'draft');
    const editing = quickNext(d) === 'sum';
    switch (op) {
      case 'w': {
        const who = val === '0' ? null : (await this.people(own)).find((p) => p.id === val);
        if (val !== '0' && !who) return this.show(row, own, chatId, 'who');
        return this.change(row, own, chatId, { people: who ? [who] : [] });
      }
      case 'wp': return this.show(row, own, chatId, 'who', { page: Math.max(0, Number(val) || 0), editing });
      case 'd': {
        if (val === 'n') return this.change(row, own, chatId, { date: null, time: null, noDate: true });
        const p = zonedParts(Date.now(), await this.work.tzOf(own.tenantId, own.userId));
        const date = new Date(Date.UTC(p.y, p.m - 1, p.d + (val === '1' ? 1 : 0))).toISOString().slice(0, 10);
        // время названо раньше — остаётся, если на этот день оно ещё впереди
        const keep = d.time && !isPast(date, d.time, new Date(), await this.work.tzOf(own.tenantId, own.userId));
        return this.change(row, own, chatId, { date, time: keep ? d.time : null, noDate: false, noTime: false }, !keep);
      }
      case 'dx': return this.prompt(row, own, chatId, 'pick', { editing });
      case 't': {
        const time = /^\d{4}$/.test(val) ? `${val.slice(0, 2)}:${val.slice(2)}` : null;
        return this.change(row, own, chatId, { time, noTime: !time });
      }
      case 'e': return this.show(row, own, chatId, 'edit');
      case 'et': return this.prompt(row, own, chatId, 'text', { editing: true });
      case 'ew': return this.show(row, own, chatId, 'who', { editing: true });
      case 'ed': return this.show(row, own, chatId, 'when', { editing: true });
      // время без дня напоминанием не станет — сначала день
      case 'ez': return this.show(row, own, chatId, d.date ? 'time' : 'when', { editing: true });
      case 'to': return this.prompt(row, own, chatId, 'own', { editing });
      case 'k': return this.show(row, own, chatId, quickNext(d));
      case 'x': return this.drop(row, own, chatId);
      case 'c': return this.create(row, own, chatId);
    }
  }

  /** Ответ текстом или голосом вместо кнопки. false — это новое сообщение, а не ответ. */
  async reply(own: Own, tgId: string, chatId: string, text: string): Promise<boolean> {
    if (looksLikeSticker(text)) return false;
    const p = await this.work.take(tgId, 'draft');
    const row = p?.id ? await this.byId(String(p.id), tgId, own) : null;
    if (!row || row.status !== 'open') return false;
    const said = text.replace(/\s+/g, ' ').trim();
    const short = said.split(' ').length <= 8;
    const word = yesNo(said);
    const below = async () => { await this.clear(chatId, row.message_id); row.message_id = null; };
    if (word === 'no' && p.step !== 'text') { await below(); await this.drop(row, own, chatId); return true; }
    switch (p.step as QuickStep) {
      case 'text':
        await below();
        await this.change(row, own, chatId, { text: row.data.kind === 'message' ? text.trim().slice(0, 4000) : cap(said).slice(0, row.data.kind === 'event' ? 255 : 4000) });
        return true;
      case 'who': {
        const who = short ? matchUserInText(said, await this.people(own)) : null;
        const person = who ? (await this.people(own)).find((x) => x.id === who) : null;
        if (!person || said.split(' ').length > 3) return false;
        await below();
        await this.change(row, own, chatId, { people: [person] });
        return true;
      }
      case 'sum':
        // итог на экране, а человек пишет «да» или другое время — это про него, а не новое сообщение
        if (word === 'yes') { await below(); await this.create(row, own, chatId); return true; }
        if (row.data.kind === 'message' || !onlyWhen(said)) return false;
      // дальше — как ответ на вопрос о времени
      // eslint-disable-next-line no-fallthrough
      case 'when':
      case 'pick':
      case 'own':
      case 'time': {
        // «Своё время» и «Своя дата и время» — бот сам попросил написать: это ответ, даже если не понял
        const asked = p.step === 'own' || p.step === 'pick';
        if (!short && !asked) return false;
        const tz = await this.work.tzOf(own.tenantId, own.userId);
        const now = new Date();
        let w = whenOf(said, now, tz);
        if (!w.date && !w.unclear) w = whenOf(`в ${said}`, now, tz);
        // день уже выбран, а в ответе только время — день не меняем
        const time = clockReply(said, p.step === 'time' || p.step === 'own');
        if (time) {
          w = row.data.date && !isPast(row.data.date, time, now, tz) ? { date: row.data.date, time, unclear: false }
            // прошедшее время выбранного дня не переносим молча на завтра
            : row.data.date ? { date: null, time: null, unclear: true } : whenOf(`в ${time}`, now, tz);
        }
        if (!asked && !w.date && !w.unclear) return false;
        if (w.date) { await below(); await this.change(row, own, chatId, { date: w.date, time: w.time, noDate: false, noTime: false }, !w.time); return true; }
        row.data.note = w.unclear ? 'Это время уже прошло или я его не понял.' : 'Не понял, когда.';
        const editing = quickNext(row.data) === 'sum';
        if (asked) await this.prompt(row, own, chatId, p.step as QuickStep, { editing });
        else { await below(); await this.show(row, own, chatId, p.step === 'sum' ? 'time' : p.step as QuickStep, { editing }); }
        row.data.note = null;
        return true;
      }
    }
    return false;
  }

  // ───────────── внутри ─────────────

  private byId(id: string, tgId: string, own: Own): Promise<Row | null> {
    return this.db.one<Row>(
      `SELECT ${COLS} FROM telegram_task_drafts
        WHERE id = $1 AND telegram_user_id = $2 AND tenant_id = $3 AND user_id = $4 AND data->>'kind' IS NOT NULL AND ${LIVE}`,
      [id, tgId, own.tenantId, own.userId]);
  }

  /** Коллеги, кроме самого человека. */
  private people(own: Own): Promise<Person[]> {
    return this.db.many<Person>(
      `SELECT id::text, full_name AS name FROM users WHERE tenant_id = $1 AND is_active = TRUE AND id <> $2 ORDER BY full_name`, [own.tenantId, own.userId]);
  }

  /** askTime — день только что выбран без времени: спросить время, даже если это правка стикера. */
  private async change(row: Row, own: Own, chatId: string, patch: Partial<QuickData>, askTime = false): Promise<void> {
    row.data = { ...row.data, note: null, ...patch };
    await this.db.query(`UPDATE telegram_task_drafts SET data = $2::jsonb, updated_at = now() WHERE id = $1`, [row.id, JSON.stringify(row.data)]);
    const step = quickNext(row.data);
    await this.show(row, own, chatId, askTime && step === 'sum' ? 'time' : step);
  }

  private async create(row: Row, own: Own, chatId: string): Promise<void> {
    const d = row.data;
    const step = quickNext(d);
    if (step !== 'sum') return this.show(row, own, chatId, step);
    const tz = await this.work.tzOf(own.tenantId, own.userId);
    // пока думали, время прошло: напоминание в прошлое не придёт никогда
    if (d.date && d.time && isPast(d.date, d.time, new Date(), tz)) {
      d.note = 'Это время уже прошло — выберите другое.';
      await this.show(row, own, chatId, 'when', { editing: false });
      return;
    }
    // два нажатия подряд — одно создание
    const got = await this.db.one(`UPDATE telegram_task_drafts SET status = 'creating', updated_at = now() WHERE id = $1 AND status = 'open' RETURNING id`, [row.id]);
    if (!got) return;
    try {
      d.result = await this.make(d, own, tz);
    } catch (e) {
      await this.db.query(`UPDATE telegram_task_drafts SET status = 'open' WHERE id = $1 AND status = 'creating'`, [row.id]);
      return this.say(chatId, this.why(e));
    }
    row.status = 'created';
    await this.db.query(`UPDATE telegram_task_drafts SET status = 'created', data = $2::jsonb, updated_at = now() WHERE id = $1`, [row.id, JSON.stringify(d)]);
    await this.show(row, own, chatId, 'done');
  }

  private async make(d: QuickData, own: Own, tz: string): Promise<{ id: string; chatId?: string }> {
    if (d.kind === 'sticker') {
      const s = await this.stickers.create(own.tenantId, own.userId, { text: d.text, date: d.date, time: d.time, source: 'telegram' });
      return { id: String(s.id) };
    }
    const user = await this.user(own);
    if (d.kind === 'event') {
      const startsAt = instantOf(d.date!, d.time!, tz);
      const e: any = await this.calendar.create(own.tenantId, user, {
        title: d.text, startsAt, endsAt: new Date(Date.parse(startsAt) + (d.minutes ?? 60) * 60_000).toISOString(),
        participantIds: d.people.map((p) => p.id), scope: 'personal',
      } as never);
      return { id: String(e?.id ?? e?.event?.id ?? '') };
    }
    const dm: any = await this.chats.openDm(own.tenantId, own.userId, d.people[0].id);
    const m: any = await this.chats.send(own.tenantId, String(dm.id), user, d.text, null);
    return { id: String(m?.id ?? ''), chatId: String(dm.id) };
  }

  private async undo(row: Row, own: Own, chatId: string): Promise<void> {
    const r = row.data.result;
    if (!r?.id) return this.say(chatId, GONE);
    try {
      if (row.data.kind === 'sticker') await this.stickers.mark(own.tenantId, own.userId, [r.id], 'delete');
      else if (row.data.kind === 'event') await this.calendar.remove(own.tenantId, await this.user(own), r.id);
      else await this.chats.remove(own.tenantId, String(r.chatId), r.id, await this.user(own));
    } catch (e) {
      return this.say(chatId, this.why(e));
    }
    await this.db.query(`UPDATE telegram_task_drafts SET status = 'cancelled', updated_at = now() WHERE id = $1`, [row.id]);
    const text = { sticker: 'Стикер убран', event: 'Событие отменено', message: 'Сообщение удалено' }[row.data.kind];
    await this.put(row, chatId, { text: `${text}: «${row.data.text.slice(0, 300)}».`, markup: { inline_keyboard: [] } });
  }

  private async user(own: Own): Promise<{ userId: string; role: string }> {
    return { userId: own.userId, role: (await this.bot.roleOf(own.tenantId, own.userId))?.role_code ?? 'member' };
  }

  private async drop(row: Row, own: Own, chatId: string): Promise<void> {
    await this.db.query(`UPDATE telegram_task_drafts SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status <> 'created'`, [row.id]);
    await this.put(row, chatId, { text: 'Хорошо, не создаю.', markup: { inline_keyboard: [] } });
  }

  private async show(row: Row, own: Own, chatId: string, step: QuickStep, o: { page?: number; editing?: boolean } = {}): Promise<void> {
    const p = zonedParts(Date.now(), await this.work.tzOf(own.tenantId, own.userId));
    const v = quickView(step, row.data, {
      id: row.id, base: this.base, today: `${p.y}-${pad(p.m)}-${pad(p.d)}`, now: `${pad(p.hh)}:${pad(p.mm)}`,
      people: step === 'who' ? await this.people(own) : [], page: o.page, editing: o.editing,
    });
    if (step !== 'done') await this.work.setDraft(row.tg, row.id, step === 'edit' ? 'sum' : step, 'quick');
    await this.put(row, chatId, v);
  }

  /**
   * #5752: просим написать ответ — отдельным сообщением с открытой строкой ответа, а не правкой окна:
   * на телефоне правка выглядела так, будто окно пропало и бот молчит. Окно с кнопками остаётся.
   */
  private async prompt(row: Row, own: Own, chatId: string, step: QuickStep, o: { editing?: boolean } = {}): Promise<void> {
    const p = zonedParts(Date.now(), await this.work.tzOf(own.tenantId, own.userId));
    const v = quickView(step, row.data, { id: row.id, base: this.base, today: `${p.y}-${pad(p.m)}-${pad(p.d)}`, now: `${pad(p.hh)}:${pad(p.mm)}`, editing: o.editing });
    const sent = await this.sender.call<{ message_id?: number }>('sendMessage', {
      chat_id: chatId, text: v.text.slice(0, 4096), reply_markup: { force_reply: true, input_field_placeholder: PLACEHOLDER[step] ?? 'Ответ' },
    });
    // не ушло — прежним путём, правкой окна: молчать нельзя
    if (!sent?.message_id) return this.show(row, own, chatId, step, o);
    await this.work.setDraft(row.tg, row.id, step, 'quick');
    await this.work.setPrompt(row.id, String(sent.message_id), step);
  }

  /** Весь разговор — в одном сообщении: переписываем его, а не шлём новое. */
  private async put(row: Row, chatId: string, v: { text: string; markup: T.Keyboard }): Promise<void> {
    const body = { chat_id: chatId, text: v.text.slice(0, 4096), reply_markup: v.markup, link_preview_options: { is_disabled: true } };
    if (row.message_id) {
      const r = await this.sender.callFull('editMessageText', { ...body, message_id: Number(row.message_id) });
      if (r.ok || /not modified/i.test(r.description ?? '')) return;
    }
    const m = await this.sender.call<{ message_id?: number }>('sendMessage', body);
    row.message_id = m?.message_id ? String(m.message_id) : null;
    await this.db.query(`UPDATE telegram_task_drafts SET message_id = $2 WHERE id = $1`, [row.id, row.message_id]);
  }

  private async clear(chatId: string, messageId: string | null): Promise<void> {
    if (messageId) await this.sender.call('editMessageReplyMarkup', { chat_id: chatId, message_id: Number(messageId), reply_markup: { inline_keyboard: [] } });
  }

  private async say(chatId: string, text: string): Promise<void> {
    await this.sender.call('sendMessage', { chat_id: chatId, text });
  }

  private why(e: unknown): string {
    if (e instanceof HttpException && e.getStatus() < 500) return e.message;
    this.log.warn(`черновик из Telegram: ${(e as Error).message}`);
    return T.SOMETHING_WRONG;
  }
}

const PLACEHOLDER: Partial<Record<QuickStep, string>> = { own: 'Например, 14:30', pick: 'Например, 25.12 15:00', text: 'Новый текст' };
const GONE = 'Это уже закрыто. Пришлите сообщение ещё раз — соберу заново.';
