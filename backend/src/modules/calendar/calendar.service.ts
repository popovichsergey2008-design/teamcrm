import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { CalendarBlocksRepository } from './calendar-blocks.repository';
import { blockView } from './calendar-blocks.view';
import { CalendarMailService } from './calendar-mail.service';
import { CalendarRepository, EventRow, MeetingSettings } from './calendar.repository';
import { CalendarSyncService } from './calendar-sync.service';
import { buildIcs, icsUid } from './ics';
import { emitCalendarChange } from './calendar-hooks';
import { IntegrationCryptoService } from '../integrations/crypto.service';

const DEFAULT_WORK = { workStart: '09:00', workEnd: '18:00', weekendDays: [0, 6], holidays: [] as string[], fixWindowHours: 24 };
const MAX_RANGE_DAYS = 62; // два месяца: больше одного экрана календаря не показывает

export interface EventDto {
  /** встреча с клиентом (ТЗ-17) */
  clientId?: string;
  title: string;
  description?: string | null;
  location?: string | null;
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
  color?: string | null;
  isPrivate?: boolean;
  scope?: 'personal' | 'company';
  participantIds?: string[];
  meetRoomId?: string | null;
  /** Напоминания в минутах до начала: 15 — «за пятнадцать минут». */
  reminders?: number[];
  /**
   * Созвон у встречи (ТЗ-14). Не указано: у новой встречи с участниками — включён
   * (решение заказчика 05.10), у личного напоминания без участников — выключен.
   */
  isCall?: boolean;
  /** Кто входит сразу: trusted — участники; waiting_room — все через зал; host_required — ждут организатора. */
  accessPolicy?: MeetingSettings['accessPolicy'];
  /** За сколько минут до начала можно войти в зал ожидания. */
  earlyJoinMin?: number;
  /** Гости по общей ссылке (без приглашения). */
  guestsAllowed?: boolean;
  /** Соорганизаторы: впускают, начинают раньше, завершают. */
  coOrganizerIds?: string[];
}

/** Что предлагаем по умолчанию: одно напоминание за 15 минут — привычная норма. */
/**
 * Напоминания у события, для которого их не указали.
 *
 * Три, а не одно: за час — успеть подготовиться, за 10 минут — закончить текущее дело,
 * за 5 — ещё раз, чтобы дойти (#4749: заказчик просил «за 10 и повторно за 5»).
 * Пустой список означает осознанное «не напоминать» и сюда не попадает.
 */
const DEFAULT_REMINDERS = [5, 10, 60];
/** Шесть — потолок: три по умолчанию плюс то, что человек добавил сам. */
const MAX_REMINDERS = 6;

@Injectable()
export class CalendarService {
  constructor(
    private readonly repo: CalendarRepository,
    private readonly mail: CalendarMailService,
    private readonly sync: CalendarSyncService,
    private readonly crypto: IntegrationCryptoService,
    private readonly blocksRepo: CalendarBlocksRepository,
  ) {}

  /**
   * Письма гостям встречи по email: перенос или отмена (ТЗ-14, §49–53).
   * Ссылка в письме о переносе — та же, по которой гостя пригласили.
   */
  private async notifyGuests(event: EventRow, kind: 'update' | 'cancel'): Promise<void> {
    try {
      const invites = await this.repo.guestInvites(String(event.tenant_id), String(event.id));
      if (!invites.length) return;
      const organizer = (await this.repo.participantContacts(event.tenant_id, event.id)).find((p) => p.is_organizer);
      const base = this.mail.meetUrl('x')?.replace(/\/meet\/x$/, '') ?? '';
      for (const inv of invites) {
        let url: string | null = null;
        try { url = inv.token_enc ? `${base}/meet/${this.crypto.decrypt(inv.token_enc)}` : null; } catch { url = null; }
        await this.mail.sendGuest(kind, event, { inviteId: inv.id, email: inv.invite_email, name: inv.invite_name, url }, organizer?.full_name ?? null);
      }
    } catch { /* письмо гостю — не повод ронять правку встречи */ }
  }

  /**
   * Всё, что нужно экрану за один запрос: события, задачи со сроком и рабочее время.
   *
   * Одним ответом, а не тремя запросами с фронта: при перелистывании недель три похода
   * в сеть на каждый щелчок — это заметная задержка там, где её быть не должно.
   */
  async range(tenantId: string, user: { userId: string; role: string }, from: string, to: string, withTasks: boolean) {
    const start = new Date(from);
    const end = new Date(to);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      throw AppException.validation('Неверный промежуток дат');
    }
    if ((end.getTime() - start.getTime()) / 86_400_000 > MAX_RANGE_DAYS) {
      throw AppException.validation('Слишком большой промежуток');
    }

    const rows = await this.repo.eventsInRange(tenantId, user.userId, from, to);
    const participants = await this.repo.participantsFor(tenantId, rows.map((r) => r.id));
    const byEvent = new Map<string, typeof participants>();
    for (const p of participants) {
      const list = byEvent.get(String(p.event_id)) ?? [];
      list.push(p);
      byEvent.set(String(p.event_id), list);
    }

    const reminders = await this.repo.remindersOf(rows.map((r) => r.id));
    const events = rows.map((r) => ({
      ...this.view(r, user.userId, byEvent.get(String(r.id)) ?? []),
      reminders: reminders.get(String(r.id)) ?? [],
    }));
    const tasks = withTasks ? await this.repo.tasksInRange(tenantId, user.userId, from, to) : [];
    /*
      Встречи из чужого календаря (Google и прочие) приезжают тем же ответом.

      Отдельным запросом их тянуть нельзя: человек листает недели, и второй поход в
      сеть на каждый щелчок заметен. Помечаем их `external` — календарь показывает их
      бледнее и не даёт править: чужая встреча нам не принадлежит.
    */
    const external = (await this.sync.externalInRange(tenantId, user.userId, from, to)).map((x) => ({
      id: `x${x.id}`,
      scope: 'external' as const,
      title: x.title,
      description: null,
      location: x.location,
      meetRoomId: null,
      startsAt: x.starts_at.toISOString(),
      endsAt: x.ends_at.toISOString(),
      allDay: x.all_day,
      color: null,
      isPrivate: false,
      ownerId: user.userId,
      canEdit: false,
      myStatus: null,
      source: x.link_title ?? 'Внешний календарь',
      participants: [],
    }));
    // #4787: свои блоки — время на задачи и запланированный фокус (сроки задач — отдельно)
    const blocks = (await this.blocksRepo.inRange(tenantId, user.userId, from, to)).map((b) => blockView(b));
    const overdue = withTasks ? await this.repo.overdueTasks(tenantId, user.userId) : [];
    return { events, external, tasks, overdue, blocks, work: await this.work(tenantId) };
  }

  async work(tenantId: string) {
    const s = await this.repo.workSettings(tenantId);
    if (!s) return DEFAULT_WORK;
    return {
      workStart: s.work_start.slice(0, 5),
      workEnd: s.work_end.slice(0, 5),
      weekendDays: s.weekend_days ?? [0, 6],
      holidays: (s.holidays ?? []).map((d) => (typeof d === 'string' ? d : d.toISOString().slice(0, 10))),
      fixWindowHours: s.fix_window_hours ?? 24,
    };
  }

  /** Рабочее время задаёт владелец (их может быть несколько — это и есть «помощник владельца»). */
  async saveWork(tenantId: string, user: { userId: string; role: string }, dto: {
    workStart: string; workEnd: string; weekendDays: number[]; holidays: string[]; fixWindowHours?: number;
  }) {
    if (user.role !== 'owner') throw AppException.forbidden('Рабочее время задаёт владелец');
    if (dto.workStart >= dto.workEnd) throw AppException.validation('Начало рабочего дня должно быть раньше конца');
    await this.repo.saveWorkSettings(tenantId, user.userId, {
      workStart: dto.workStart,
      workEnd: dto.workEnd,
      weekendDays: [...new Set(dto.weekendDays.filter((d) => d >= 0 && d <= 6))],
      holidays: [...new Set(dto.holidays)].slice(0, 200),
      // ТЗ-30: сколько часов на доработку после возврата, если старый срок уже прошёл
      fixWindowHours: dto.fixWindowHours && dto.fixWindowHours >= 1 && dto.fixWindowHours <= 240 ? Math.round(dto.fixWindowHours) : ((await this.repo.workSettings(tenantId))?.fix_window_hours ?? 24),
    });
    return this.work(tenantId);
  }

  /**
   * Занятость людей в промежутке — для подсказки при выборе участников.
   *
   * Отдаём только интервалы и вид занятости, без названий встреч: организатору нужно
   * знать, что человек занят, а чем именно — его дело. Иначе через эту ручку читался
   * бы чужой календарь целиком.
   */
  async busy(tenantId: string, userIds: string[], from: string, to: string, exceptEventId?: string) {
    const ids = [...new Set(userIds.map(String))].slice(0, 100);
    // при правке события его самого в занятости быть не должно: иначе участники
    // собственной встречи показываются занятыми на ней же
    const rows = await this.repo.busyOf(tenantId, ids, from, to, exceptEventId);
    const byUser: Record<string, { startsAt: Date; endsAt: Date; kind: string }[]> = {};
    for (const id of ids) byUser[id] = [];
    for (const r of rows) {
      (byUser[String(r.user_id)] ??= []).push({ startsAt: r.starts_at, endsAt: r.ends_at, kind: r.kind });
    }
    return { busy: byUser };
  }

  pending(tenantId: string, userId: string) {
    return this.repo.pendingCount(tenantId, userId).then((count) => ({ count }));
  }

  async create(tenantId: string, user: { userId: string; role: string }, dto: EventDto) {
    const scope = dto.scope === 'company' ? 'company' : 'personal';
    // Общее событие компании касается всех — заводит его тот, кто отвечает за общее
    if (scope === 'company' && user.role !== 'owner' && user.role !== 'manager') {
      throw AppException.forbidden('Событие компании создаёт владелец или руководитель');
    }
    this.checkTime(dto);
    await this.assertFree(tenantId, dto.participantIds ?? [], dto.startsAt, dto.endsAt, undefined, !!dto.allDay);
    const row = await this.repo.create({
      tenantId,
      scope,
      ownerId: user.userId,
      title: dto.title.trim().slice(0, 255),
      description: dto.description?.trim() || null,
      location: dto.location?.trim()?.slice(0, 255) || null,
      meetRoomId: dto.meetRoomId?.trim() || null,
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      allDay: !!dto.allDay,
      color: dto.color?.slice(0, 16) || null,
      isPrivate: !!dto.isPrivate,
      createdBy: user.userId,
      participantIds: dto.participantIds ?? [],
      // по умолчанию созвон есть у встречи с людьми; у личного напоминания и «весь день» — нет
      isCall: dto.isCall ?? (!dto.allDay && (dto.participantIds ?? []).filter((x) => String(x) !== String(user.userId)).length > 0),
      meeting: this.meetingSettings(dto),
      coOrganizerIds: dto.coOrganizerIds,
      clientId: dto.clientId ?? null,
    });
    await this.repo.setReminders(row.id, this.cleanReminders(dto.reminders));
    // письма не ждём: встреча уже создана и видна на экране, почта догонит
    // строка вставки не знает постоянной ссылки встречи (она в meet_guest_links) — перечитываем,
    // иначе в письме и в чате не будет ссылки на созвон
    const full = (await this.repo.byId(tenantId, row.id).catch(() => null)) ?? row;
    void this.mail.sendInvites(full);
    // и ссылку на созвон — в личный чат каждому участнику
    void this.mail.sendChat(full, 'invite');
    // копия в Google Календарь участников, кто его подключил (#1565) — тоже не ждём
    void emitCalendarChange(tenantId, String(row.id), 'saved');
    return this.details(tenantId, user, row.id);
  }

  async update(tenantId: string, user: { userId: string; role: string }, id: string, dto: Partial<EventDto>) {
    const event = await this.mine(tenantId, user, id);
    // Правило то же, что при создании: общее событие касается всех, и распоряжается им
    // тот, кто отвечает за общее. Раньше правка область видимости не принимала вовсе —
    // форма её присылала, и сохранение падало с ошибкой про лишнее поле.
    if (dto.scope && dto.scope !== event.scope
      && dto.scope === 'company' && user.role !== 'owner' && user.role !== 'manager') {
      throw AppException.forbidden('Событие компании создаёт владелец или руководитель');
    }
    if (dto.startsAt && dto.endsAt) this.checkTime({ startsAt: dto.startsAt, endsAt: dto.endsAt } as EventDto);
    // переносим время или зовём новых людей — проверяем занятость заново, себя исключая
    const startsAt = dto.startsAt ?? event.starts_at.toISOString();
    const endsAt = dto.endsAt ?? event.ends_at.toISOString();
    const checkIds = dto.participantIds ?? [];
    if (dto.startsAt || dto.endsAt || dto.participantIds) {
      await this.assertFree(tenantId, checkIds, startsAt, endsAt, id, dto.allDay ?? event.all_day);
    }
    // кто был позван до правки: новым — приглашение со ссылкой, прежним — только о переносе
    const before = new Set((await this.repo.participantContacts(tenantId, id)).map((p) => String(p.user_id)));
    await this.repo.update(tenantId, id, {
      title: dto.title?.trim()?.slice(0, 255),
      description: dto.description === undefined ? undefined : (dto.description?.trim() || null),
      location: dto.location === undefined ? undefined : (dto.location?.trim()?.slice(0, 255) || null),
      meet_room_id: dto.meetRoomId === undefined ? undefined : (dto.meetRoomId || null),
      starts_at: dto.startsAt,
      ends_at: dto.endsAt,
      all_day: dto.allDay,
      color: dto.color === undefined ? undefined : (dto.color || null),
      is_private: dto.isPrivate,
      scope: dto.scope,
      is_call: dto.isCall,
    }, dto.participantIds, event.owner_id, this.meetingSettings(dto), dto.coOrganizerIds);
    if (dto.reminders !== undefined) await this.repo.setReminders(id, this.cleanReminders(dto.reminders));

    const updated = await this.repo.byId(tenantId, id);
    // Время сдвинули — участники обязаны узнать. Письмо с тем же UID заменит встречу
    // в их календаре, а не заведёт вторую.
    const timeChanged = !!updated && (
      new Date(updated.starts_at).getTime() !== new Date(event.starts_at).getTime()
      || new Date(updated.ends_at).getTime() !== new Date(event.ends_at).getTime()
    );
    if (updated && (timeChanged || dto.participantIds)) void this.mail.sendInvites(updated);
    // гостям со стороны — «время изменено» с их же ссылкой
    if (updated && timeChanged) void this.notifyGuests(updated, 'update');
    if (updated) void this.chatAfterUpdate(tenantId, event, updated, before, timeChanged);
    void emitCalendarChange(tenantId, String(id), 'saved');
    return this.details(tenantId, user, id);
  }

  /** Личные чаты после правки встречи: новым участникам — ссылка, прежним — «перенесена». */
  private async chatAfterUpdate(tenantId: string, event: EventRow, updated: EventRow, before: Set<string>, timeChanged: boolean) {
    const now = (await this.repo.participantContacts(tenantId, String(updated.id))).map((p) => String(p.user_id));
    // созвон у встречи появился только сейчас — ссылку ещё никто не получал
    const callAdded = !!updated.is_call && !event.is_call;
    const added = callAdded ? now : now.filter((u) => !before.has(u));
    const stayed = callAdded ? [] : now.filter((u) => before.has(u));
    if (added.length) await this.mail.sendChat(updated, 'invite', added);
    if (timeChanged && stayed.length) await this.mail.sendChat(updated, 'update', stayed);
  }

  async remove(tenantId: string, user: { userId: string; role: string }, id: string) {
    const event = await this.mine(tenantId, user, id);
    // письмо об отмене собираем ДО удаления: после него список участников уже не прочитать
    await this.mail.sendCancel(event);
    await this.mail.sendChat(event, 'cancel');
    await this.notifyGuests(event, 'cancel');
    // из Google убираем ДО удаления: после него связи «встреча → событие Google» уже нет
    await emitCalendarChange(tenantId, String(id), 'removed');
    await this.repo.remove(tenantId, id);
    return { deleted: true };
  }

  /**
   * Файл встречи для внешнего календаря.
   *
   * Отдаём по кнопке «Добавить в свой календарь» — тому, кто и так видит событие.
   * Приватное чужое событие не отдаём вовсе: в файле пришлось бы раскрыть название.
   */
  async ics(tenantId: string, user: { userId: string; role: string }, id: string): Promise<string> {
    const event = await this.repo.byId(tenantId, id);
    if (!event) throw AppException.notFound('Событие не найдено');
    const people = await this.repo.participantContacts(tenantId, id);
    const mine = String(event.owner_id) === String(user.userId)
      || people.some((p) => String(p.user_id) === String(user.userId));
    if (!mine && (event.is_private || event.scope !== 'company')) {
      throw AppException.notFound('Событие не найдено');
    }
    const organizer = people.find((p) => p.is_organizer);
    return buildIcs({
      uid: icsUid(tenantId, id),
      title: event.title,
      description: event.description,
      location: event.location,
      startsAt: event.starts_at,
      endsAt: event.ends_at,
      allDay: event.all_day,
      organizer: organizer ? { name: organizer.full_name, email: organizer.email } : null,
      attendees: people.filter((p) => !p.is_organizer).map((p) => ({ name: p.full_name, email: p.email })),
      method: 'PUBLISH',
      reminders: (await this.repo.remindersOf([id])).get(String(id)) ?? [],
      url: event.is_call ? this.mail.meetUrl(event.public_id) : null,
    });
  }

  /**
   * Не ставим на занятое время тех, кто это запретил.
   *
   * Правило защищает ПРИГЛАШЁННОГО, а не организатора: тот создаёт событие осознанно и
   * видит занятость на экране до сохранения. Запрещать ему накладывать своё событие на
   * своё же значило бы ломать законный случай — личную встречу поверх общего события
   * компании, куда человек всё равно не идёт.
   *
   * Отказ должен быть объясним: кто именно занят и чем занято время. «Нельзя» без
   * причины заставляет человека тыкать наугад и в итоге заводить встречу мимо системы.
   */
  private async assertFree(tenantId: string, userIds: string[], startsAt: string, endsAt: string, exceptEventId?: string, allDay?: boolean) {
    // событие на весь день никого не блокирует — и само не проверяется на пересечения
    if (allDay) return;
    const ids = [...new Set(userIds.map(String))];
    const conflicts = await this.repo.conflictsFor(tenantId, ids, startsAt, endsAt, exceptEventId);
    if (!conflicts.length) return;

    const when = (d: Date) => new Date(d).toLocaleString('ru-RU', {
      day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
    });
    const byUser = new Map<string, { name: string; from: Date; to: Date }>();
    for (const c of conflicts) if (!byUser.has(String(c.user_id))) {
      byUser.set(String(c.user_id), { name: c.full_name, from: c.starts_at, to: c.ends_at });
    }
    const list = [...byUser.values()]
      .map((c) => `${c.name} — занят ${when(c.from)}`)
      .join('; ');
    throw AppException.conflict(`На это время уже назначено: ${list}. Выберите другое время или снимите этих участников.`);
  }

  /** Напоминания приводим к разумному: без отрицательных, дублей и десятка штук на встречу. */
  private cleanReminders(list: number[] | undefined): number[] {
    const source = list === undefined ? DEFAULT_REMINDERS : list;
    return [...new Set(source.map((m) => Math.round(Number(m))))]
      .filter((m) => Number.isFinite(m) && m >= 0 && m <= 20160)
      .sort((a, b) => a - b)
      .slice(0, MAX_REMINDERS);
  }

  /** Ответ на приглашение. Отвечать может только приглашённый — за других не решают. */
  async respond(tenantId: string, userId: string, id: string, status: 'accepted' | 'declined') {
    const ok = await this.repo.respond(tenantId, id, userId, status);
    if (!ok) throw AppException.notFound('Вас не приглашали на это событие');
    // отказался — встреча уходит и из его Google Календаря; передумал — возвращается
    void emitCalendarChange(tenantId, String(id), 'saved');
    return { status };
  }

  async details(tenantId: string, user: { userId: string; role: string }, id: string) {
    const row = await this.repo.byId(tenantId, id);
    if (!row) throw AppException.notFound('Событие не найдено');
    const participants = await this.repo.participantsFor(tenantId, [id]);
    const visible = row.scope === 'company'
      || String(row.owner_id) === String(user.userId)
      || participants.some((p) => String(p.user_id) === String(user.userId));
    if (!visible) throw AppException.notFound('Событие не найдено');
    return this.view(row, user.userId, participants);
  }

  /** Правит событие организатор. Владелец правит и общие события компании — за них отвечает он. */
  private async mine(tenantId: string, user: { userId: string; role: string }, id: string): Promise<EventRow> {
    const row = await this.repo.byId(tenantId, id);
    if (!row) throw AppException.notFound('Событие не найдено');
    const isOwner = String(row.owner_id) === String(user.userId);
    const managesCompany = row.scope === 'company' && (user.role === 'owner' || user.role === 'manager');
    if (!isOwner && !managesCompany) throw AppException.forbidden('Событие меняет тот, кто его создал');
    return row;
  }

  private checkTime(dto: EventDto): void {
    const start = new Date(dto.startsAt);
    const end = new Date(dto.endsAt);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw AppException.validation('Неверное время события');
    }
    if (end < start) throw AppException.validation('Событие не может закончиться раньше, чем начнётся');
  }

  /**
   * Что человек имеет право увидеть.
   *
   * Приватное чужое событие показывается как «Занято» без названия, описания и места:
   * коллеге нужно знать, что время занято, а не чем именно.
   */
  private meetingSettings(dto: Partial<EventDto>): MeetingSettings {
    const policy = ['trusted', 'waiting_room', 'host_required'].includes(String(dto.accessPolicy)) ? dto.accessPolicy : undefined;
    const early = dto.earlyJoinMin === undefined ? undefined : Math.max(0, Math.min(120, Math.round(Number(dto.earlyJoinMin) || 0)));
    return { accessPolicy: policy, earlyJoinMin: early, guestsAllowed: dto.guestsAllowed };
  }

  private view(row: EventRow & { my_status?: string | null }, userId: string, participants: { user_id: string; status: string; is_organizer: boolean; is_co_organizer?: boolean; full_name: string | null; avatar_file_id: string | null }[]) {
    const mine = String(row.owner_id) === String(userId)
      || participants.some((p) => String(p.user_id) === String(userId));
    const hidden = row.is_private && !mine;
    return {
      id: row.id,
      // #4787, п. 17: встреча из серии — при правке спросим «только эту / эту и последующие / всю серию»
      seriesId: (row as EventRow & { series_id?: string | null }).series_id ?? null,
      seriesRule: (row as EventRow & { series_rule?: string | null }).series_rule ?? null,
      scope: row.scope,
      title: hidden ? 'Занято' : row.title,
      description: hidden ? null : row.description,
      location: hidden ? null : row.location,
      meetRoomId: hidden ? null : row.meet_room_id,
      // Откуда встреча: из карточки события — в переписку, где о ней договорились.
      sourceChatId: hidden ? null : (row.source_chat_id != null ? String(row.source_chat_id) : null),
      sourceMessageId: hidden ? null : (row.source_chat_message_id != null ? String(row.source_chat_message_id) : null),
      // Созвон у встречи и его постоянная ссылка (ТЗ-14): одна на всех, не меняется при переносе.
      isCall: !!row.is_call,
      meeting: hidden || !row.is_call || !row.public_id ? null : {
        publicId: row.public_id,
        url: this.mail.meetUrl(row.public_id),
        accessPolicy: row.access_policy ?? 'trusted',
        earlyJoinMin: row.early_join_min ?? 15,
        guestsAllowed: row.guests_allowed !== false,
      },
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      allDay: row.all_day,
      color: row.color,
      isPrivate: row.is_private,
      ownerId: row.owner_id,
      canEdit: String(row.owner_id) === String(userId),
      myStatus: row.my_status ?? (String(row.owner_id) === String(userId) ? 'accepted' : null),
      participants: hidden ? [] : participants.map((p) => ({
        userId: p.user_id,
        fullName: p.full_name,
        status: p.status,
        isOrganizer: p.is_organizer,
        isCoOrganizer: !!p.is_co_organizer,
        avatarUrl: p.avatar_file_id ? `/api/files/${p.avatar_file_id}` : null,
      })),
    };
  }
}
