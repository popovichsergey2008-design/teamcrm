import { CallLogService } from './call-log.service';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TRIAL_CALL_SEC, TRIAL_TEXT, TrialLimitsService } from '../billing/trial-limits.service';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost, ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IncomingMessage } from 'http';
import { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AccessTokenPayload } from '../../common/auth/jwt.types';
import { DbService } from '../../database/db.service';
import { MeetingsService } from '../meetings/meetings.service';
import { MediaService, optimalLayers } from './media.service';
import { RecordingService } from './recording.service';
import { DiagService } from '../diagnostics/diag.service';
import { AI_PARTICIPANT, MeetingRoom } from './media.types';
import { GuestLinksService, GuestTokenPayload, OperatorPassPayload } from './guest-links.service';
import { Ringing } from './ringing';
import { PushService } from '../notifications/push.service';
import { TelegramMirror } from '../notifications/telegram-mirror.service';

import { runsBackground } from '../../common/process-role';
import { MeetingMemoryService } from '../meeting-memory/meeting-memory.service';
const PATH = '/ws/meet';

/**
 * Что гостю МОЖНО. Именно белый список, а не запреты: при добавлении нового сообщения
 * в протокол забыть внести его в запреты — значит молча выдать гостю новое право.
 */
/** Оператору поддержки — то же, что гостю, плюс права хозяина своей комнаты: впустить, закрыть вход, завершить. */
const OPERATOR_ALLOWED = new Set([
  'meet.join', 'meet.create-transport', 'meet.connect-transport', 'meet.produce',
  'meet.consume', 'meet.resume-consumer', 'meet.producer-pause', 'meet.producer-resume',
  'meet.producer-close', 'meet.hand-raise', 'meet.hand-lower', 'meet.reaction', 'meet.pointer',
  'meet.restart-ice', 'meet.set-consumer-layers', 'meet.get-participants', 'meet.leave',
  'meet.guest-admit', 'meet.guest-reject', 'meet.lock', 'meet.end-all',
]);

const GUEST_ALLOWED = new Set([
  'meet.join', 'meet.create-transport', 'meet.connect-transport', 'meet.produce',
  'meet.consume', 'meet.resume-consumer', 'meet.producer-pause', 'meet.producer-resume',
  'meet.producer-close', 'meet.hand-raise', 'meet.hand-lower', 'meet.reaction',
  'meet.restart-ice', 'meet.set-consumer-layers', 'meet.get-participants', 'meet.leave',
  // из зала ожидания: «Сообщить организатору, что я жду» (ТЗ-14, §35)
  'meet.notify-host',
  // подсветка на показанном экране (ТЗ-29, п. 18): только картинка, не клик
  'meet.pointer',
]);

// tap — «нажать за показывающего» (ТЗ-34): нажимает только его браузер и только с его разрешения
const POINTER_KINDS = new Set(['circle', 'arrow', 'pulse', 'tap']);

/** Как часто пересматриваем зал ожидания: наступило время встречи — участники входят сами. */
const LOBBY_TICK_MS = 15_000;
/** Опоздавшему организатору напоминаем не больше стольких раз (ТЗ-14, §57: «без бесконечного спама»). */
const LATE_CALLS_MAX = 3;
/** Сколько пустая комната ждёт вернувшегося после обрыва (перезагрузка, сеть). */
const ROOM_GRACE_MS = 90_000;

interface Client {
  ws: WebSocket;
  userId: string;
  tenantId: string;
  displayName: string;
  meetingId: string | null;
  /** Гость по ссылке: не сотрудник, комната зашита в токене, права урезаны. */
  isGuest: boolean;
  /** Для гостя — единственная комната, куда он вправе войти. */
  guestRoomId?: string;
  /** Для гостя — ссылка, по которой он пришёл (у старых токенов нет). */
  guestLinkId?: string;
  /** Сотрудник стоит за дверью чужого созвона — в этой комнате. */
  knockRoomId?: string;
  /** Оператор консоли поддержки: входит по пропуску только в эту комнату, хозяином. */
  opRoomId?: string;
  /** Последняя подсветка (ТЗ-29) — предохранитель от потока отметок. */
  lastPointerAt?: number;
  /** Владелец или руководитель компании: «Выйти и завершить для всех» в любом своём созвоне (#4883). */
  admin?: boolean;
}

/**
 * Сигналинг созвонов — перенос протокола TeamConnect (17 сообщений).
 *
 * Почему отдельный WebSocket, а не наш socket.io: протокол mediasoup обкатан именно
 * в таком виде, а ошибки в нём проявляются как «у половины не слышно» и ловятся неделями.
 * Переписывание транспорта ради единообразия — не та экономия. Оба сервера живут на одном
 * HTTP-порту: socket.io обслуживает свой путь, мы — только /ws/meet и ничей больше.
 */
@Injectable()
export class MeetGateway implements OnModuleInit {
  private readonly log = new Logger('Meet');
  private wss: WebSocketServer | null = null;
  private readonly clients = new Map<WebSocket, Client>();
  /** tenantId:userId → сокеты (человек может сидеть с двух устройств) */
  private readonly byUser = new Map<string, Set<WebSocket>>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly media: MediaService,
    private readonly db: DbService,
    private readonly recording: RecordingService,
    private readonly meetings: MeetingsService,
    private readonly diag: DiagService,
    private readonly guests: GuestLinksService,
    private readonly push: PushService,
    private readonly mirror: TelegramMirror,
    private readonly trialLimits: TrialLimitsService,
    private readonly callLog: CallLogService,
    // #4902 п. 12: «Кратко до сих пор»
    private readonly memory: MeetingMemoryService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * #5345: приглашение на мит — ещё и личным сообщением от пригласившего, со ссылкой,
   * которая сразу заводит в этот мит. Занятому другим митом — сразу (вызов поверх
   * разговора легко пропустить), не ответившему — через минуту, если мит ещё идёт.
   * Каждому — один раз на мит.
   */
  private async inviteToDm(room: MeetingRoom, fromId: string, toId: string, why: 'busy' | 'missed'): Promise<void> {
    const sent = (room.dmInvited ??= new Set<string>());
    if (sent.has(toId)) return;
    sent.add(toId);
    try {
      // require внутри: модуль чатов тянет полприложения, кольцевой импорт не нужен
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { ChatsService } = require('../chats/chats.service');
      const chats = this.moduleRef.get(ChatsService, { strict: false });
      const base = (this.config.get<string>('APP_BASE_URL') || 'https://app.qevo.one').replace(/\/+$/, '');
      const url = `${base}/call/${room.id}`;
      const text = why === 'busy'
        ? `Зову вас на мит — вы были на другом. Войти: ${url}`
        : `Звонил вам — зову на мит, он ещё идёт. Войти: ${url}`;
      const dm = await chats.openDm(room.tenantId, fromId, toId);
      await chats.send(room.tenantId, String(dm.id), { userId: fromId, role: 'member' }, text, null);
    } catch (e) {
      this.log.warn(`ссылка на мит ${room.id} в личку не ушла: ${(e as Error).message}`);
    }
  }

  /**
   * Гости, которые постучались, но их ещё не впустили: roomId → gid → соединение.
   *
   * Лобби живёт в шлюзе, а не в комнате SFU: пока человека не впустили, у него нет
   * ни транспортов, ни потоков — он не участник, а звонок в дверь.
   */
  private readonly lobby = new Map<string, Map<string, Client>>();

  /**
   * Идущие вызовы: кому звонят из какой комнаты.
   *
   * Без этого учёта отменить звонок невозможно — звонящий выходит, а у вызываемого
   * окно висит и звенит свою минуту в пустоту.
   */
  private readonly ringing = new Ringing();

  /** Короткая запись в диагностический журнал: без await, ошибки внутри проглатываются. */
  private trace(c: Client, event: string, data?: unknown): void {
    this.diag.write({
      tenantId: c.tenantId, scope: 'meet', refId: c.meetingId ?? null,
      userId: c.userId, side: 'server', event, data,
    });
  }

  /** Сколько раз уже звали опоздавшего организатора — по комнате. */
  private readonly lateCalls = new Map<string, number>();

  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    // зал ожидания пересматриваем по часам сервера, а не по чьему-то открытому браузеру
    const tick = setInterval(() => { void this.lobbyTick(); }, LOBBY_TICK_MS);
    tick.unref?.();
    const server = this.adapterHost.httpAdapter?.getHttpServer();
    if (!server) return;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      // Трогаем ТОЛЬКО свой путь: socket.io апгрейдит свои соединения сам,
      // и перехват чужого upgrade сломал бы realtime досок.
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== PATH) return;

      const raw = url.searchParams.get('token');
      const user = this.authenticate(raw);
      // гостевой токен подписан тем же ключом, но это НЕ пользователь: у него свой разбор
      const guest = user ? null : this.guests.verify(raw ?? '');
      const op = user || guest ? null : this.guests.verifyOperator(raw ?? '');
      // заказчику (роль client) командные созвоны недоступны — у него свой портал
      if ((!user && !guest && !op) || user?.role === 'client') {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) =>
        void (op ? this.onOperatorConnect(ws, op) : guest ? this.onGuestConnect(ws, guest) : this.onConnect(ws, user!)));
    });
    this.log.log(`сигналинг созвонов слушает ${PATH}`);
  }

  /** Токен приходит query-параметром: браузер не умеет слать заголовки при WS-рукопожатии. */
  private authenticate(token: string | null): AccessTokenPayload | null {
    if (!token) return null;
    try {
      const payload = this.jwt.verify<AccessTokenPayload & { kind?: string }>(token, {
        secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      });
      // токен гостя сюда попадать не должен: у него нет ни пользователя, ни роли
      return payload.kind === 'guest' || !payload.sub || !payload.role ? null : payload;
    } catch {
      return null;
    }
  }

  private async onConnect(ws: WebSocket, user: AccessTokenPayload): Promise<void> {
    const client: Client = {
      ws,
      userId: String(user.sub),
      tenantId: String(user.tenantId),
      displayName: user.email || 'Участник',
      meetingId: null,
      isGuest: false,
      admin: user.role === 'owner' || user.role === 'manager',
    };
    /*
      Слушаем сокет СРАЗУ, а имя из базы подставляем потом. Клиент шлёт «meet.join» в ту же
      секунду, как сокет открылся; пока ждали базу, обработчика сообщений ещё не было, и
      вход терялся — сокет открыт, а в комнату никто не вошёл: «Сервер созвонов не открыл
      исходящий канал» (11.11, база отвечала медленно).
    */
    this.wire(client);
    // имени в токене нет — берём из базы, оно показывается всем участникам созвона
    const row = await this.db
      .one<{ full_name: string }>(`SELECT full_name FROM users WHERE tenant_id=$1 AND id=$2`, [user.tenantId, user.sub])
      .catch(() => null);
    if (row?.full_name) client.displayName = row.full_name;
    /*
      Телефон открылся по push «входящий звонок» (ТЗ-9): сам вызов ушёл в сокет, которого
      тогда не было. Если звонок ещё идёт — показываем его заново в новое соединение.
    */
    for (const roomId of this.ringing.roomsFor(client.userId)) {
      const room = this.media.getRoom(roomId);
      if (!room || room.tenantId !== client.tenantId || !room.participants.size) continue;
      // звонящий — первый живой человек в комнате (ИИ-участник — не он)
      const caller = [...room.participants.values()].find((x) => x.userId !== 'ai');
      this.send(ws, 'meet.incoming-call', {
        meeting_id: room.id, project_id: room.projectId,
        caller_id: caller?.userId ?? null, caller_name: caller?.displayName ?? 'Коллега',
      });
    }
  }

  /**
   * Гость по ссылке. Имя он вводит сам — в базе его нет и не будет: заводить строку
   * в users ради человека из другой компании значит поселить его в списках сотрудников,
   * в подсказках исполнителей и в статистике.
   */
  private onGuestConnect(ws: WebSocket, guest: GuestTokenPayload): void {
    this.wire({
      ws,
      userId: `guest:${guest.gid}`,
      tenantId: String(guest.tenantId),
      displayName: guest.name,
      meetingId: null,
      isGuest: true,
      guestRoomId: guest.roomId,
      guestLinkId: guest.linkId,
    });
  }

  /** Оператор консоли поддержки — по пропуску в одну комнату (support.qevo.one, 02.11). */
  private onOperatorConnect(ws: WebSocket, op: OperatorPassPayload): void {
    this.wire({
      ws, userId: String(op.uid), tenantId: String(op.tenantId), displayName: op.name,
      meetingId: null, isGuest: false, opRoomId: op.roomId,
    });
  }

  /** Общая обвязка сокета: приём сообщений и уборка при обрыве — одна на всех. */
  private wire(client: Client): void {
    const ws = client.ws;
    this.clients.set(ws, client);
    this.track(client, ws);

    ws.on('message', (raw) => {
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      this.handle(client, msg).catch((e) =>
        this.log.warn(`${msg?.type}: ${(e as Error).message}`));
    });
    ws.on('close', () => {
      if (client.isGuest || client.knockRoomId) this.leaveLobby(client);
      if (client.meetingId) void this.leave(client, true);
      this.clients.delete(ws);
      this.untrack(client, ws);
    });
    ws.on('error', () => ws.close());
  }

  private key(tenantId: string, userId: string) { return `${tenantId}:${userId}`; }

  private track(c: Client, ws: WebSocket) {
    const k = this.key(c.tenantId, c.userId);
    const set = this.byUser.get(k) ?? new Set<WebSocket>();
    set.add(ws);
    this.byUser.set(k, set);
  }
  private untrack(c: Client, ws: WebSocket) {
    const k = this.key(c.tenantId, c.userId);
    const set = this.byUser.get(k);
    if (!set) return;
    set.delete(ws);
    if (!set.size) this.byUser.delete(k);
  }

  private send(ws: WebSocket, type: string, payload: Record<string, unknown>) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, payload }));
  }

  private toUser(tenantId: string, userId: string, type: string, payload: Record<string, unknown>) {
    for (const ws of this.byUser.get(this.key(tenantId, userId)) ?? []) this.send(ws, type, payload);
  }

  /** Рассылка всем в комнате, кроме отправителя. */
  private broadcast(room: MeetingRoom, type: string, payload: Record<string, unknown>, exceptUserId?: string) {
    for (const userId of room.participants.keys()) {
      if (userId === exceptUserId) continue;
      this.toUser(room.tenantId, userId, type, payload);
    }
  }

  /** Комната только своей организации: чужой созвон недоступен даже по угаданному id. */
  private roomFor(c: Client, meetingId: unknown): MeetingRoom | null {
    if (typeof meetingId !== 'string') return null;
    // гость заперт в своей комнате: её id зашит в токене, знание чужого id ничего не даёт
    if (c.isGuest && meetingId !== c.guestRoomId) return null;
    if (c.opRoomId && meetingId !== c.opRoomId) return null;
    const room = this.media.getRoom(meetingId);
    return room && room.tenantId === c.tenantId ? room : null;
  }

  private async handle(c: Client, msg: { type: string; payload?: Record<string, any> }): Promise<void> {
    const p = msg.payload ?? {};
    if (c.isGuest && !GUEST_ALLOWED.has(msg.type)) return;
    if (c.opRoomId && !OPERATOR_ALLOWED.has(msg.type)) return;
    let room = this.roomFor(c, p.meeting_id);

    switch (msg.type) {
      case 'meet.join': {
        if (c.isGuest) return this.knock(c);
        // оператор поддержки — хозяин своей комнаты: входит сразу и впускает клиента
        if (c.opRoomId) {
          room ??= await this.media.ensureRoom(c.tenantId, c.opRoomId, null).catch(() => null);
          if (!room) return this.send(c.ws, 'meet.error', { message: 'Созвон не найден' });
          room.allowed.add(c.userId);
          (room.hosts ??= new Set()).add(c.userId);
          await this.joinRoom(c, room);
          for (const g of this.lobby.get(room.id)?.values() ?? []) {
            this.send(c.ws, 'meet.guest-knocking', { meeting_id: room.id, guest_id: g.userId, name: g.displayName, employee: !g.isGuest });
          }
          this.send(c.ws, 'meet.role', { meeting_id: room.id, host: true, meeting: false, locked: !!room.locked });
          return;
        }
        /*
          Комнаты ещё нет, но у неё есть ссылка (встреча календаря или гостевая) — поднимаем.
          Раньше её поднимал только гость, и сотрудник, пришедший первым по «Войти в
          созвон», получал «Созвон не найден» (ТЗ-14, §6, §62).
        */
        if (!room && typeof p.meeting_id === 'string' && await this.guests.roomHasLink(c.tenantId, p.meeting_id)) {
          room = await this.media.ensureRoom(c.tenantId, p.meeting_id, null).catch(() => null);
        }
        if (!room) {
          this.diag.write({ tenantId: c.tenantId, scope: 'meet', refId: String(p.meeting_id ?? ''), userId: c.userId, side: 'server', event: 'join.rejected', data: { reason: 'room-not-found' } });
          return this.send(c.ws, 'meet.error', { message: 'Созвон не найден' });
        }
        // «Закрыть вход»: вернуться может тот, кто уже был внутри, новые — нет
        if (room.locked && !room.joined?.has(c.userId)) {
          return this.send(c.ws, 'meet.guest-rejected', { meeting_id: room.id, reason: 'locked' });
        }
        // Встреча календаря — по её правилам (ТЗ-14): организатор, участники, ранний вход, политика.
        const access = await this.guests.meetingAccess(c.tenantId, room.id, c.userId, this.hostInside(room)).catch(() => null);
        if (access) {
          if (access.verdict === 'closed') return this.send(c.ws, 'meet.guest-rejected', { meeting_id: room.id, reason: access.reason ?? 'ended' });
          if (access.verdict === 'early') return this.send(c.ws, 'meet.guest-too-early', { meeting_id: room.id, opens_at: access.opensAt ?? null });
          if (access.verdict === 'knock') return this.knockEmployee(c, room, true);
          room.allowed.add(c.userId);
          if (access.host) (room.hosts ??= new Set()).add(c.userId);
        } else if (!(await this.mayEnter(c, room))) {
          // не звали — стучится, как гость: в чужой разговор без спроса не входят
          return this.knockEmployee(c, room);
        }
        await this.joinRoom(c, room);
        // сотрудник вошёл — покажем ему тех, кто уже стоит за дверью
        for (const g of this.lobby.get(room.id)?.values() ?? []) {
          this.send(c.ws, 'meet.guest-knocking', { meeting_id: room.id, guest_id: g.userId, name: g.displayName, employee: !g.isGuest });
        }
        // кто здесь может «Завершить для всех» и «Закрыть вход»
        const isHost = !!c.admin || (access ? access.host : room.startedBy === c.userId);
        this.send(c.ws, 'meet.role', { meeting_id: room.id, host: isHost, meeting: !!access, locked: !!room.locked });
        // пришёл организатор — участники из зала ожидания проходят сами (trusted / host_required)
        if (access?.host) void this.reviewLobby(room);
        return;
      }

      /**
       * «Завершить для всех» (ТЗ-14, §74): не то же, что «Выйти». Может организатор
       * (соорганизатор) встречи, а у созвона без встречи — тот, кто его начал.
       */
      case 'meet.end-all': {
        if (!room || !room.participants.has(c.userId)) return;
        if (!(await this.canHost(c, room))) return this.send(c.ws, 'meet.error', { message: 'Завершить для всех может организатор или руководитель' });
        await this.guests.endMeeting(c.tenantId, room.id).catch(() => undefined);
        this.trace(c, 'meeting.ended', { people: room.participants.size });
        for (const w of [...(this.lobby.get(room.id)?.values() ?? [])]) {
          this.send(w.ws, 'meet.ended', { meeting_id: room.id, by: c.displayName });
          w.knockRoomId = undefined;
        }
        this.lobby.delete(room.id);
        const inside = [...this.clients.values()].filter((x) => x.meetingId === room!.id);
        for (const x of inside) this.send(x.ws, 'meet.ended', { meeting_id: room.id, by: c.displayName });
        for (const x of inside) await this.leave(x);
        return;
      }

      /** «Закрыть вход» / «Открыть вход» (ТЗ-14, §71). */
      case 'meet.lock': {
        if (!room || !room.participants.has(c.userId)) return;
        if (!(await this.canHost(c, room))) return this.send(c.ws, 'meet.error', { message: 'Закрыть вход может организатор' });
        room.locked = !!p.locked;
        this.trace(c, room.locked ? 'meeting.locked' : 'meeting.unlocked', {});
        this.broadcast(room, 'meet.locked', { meeting_id: room.id, locked: room.locked });
        return;
      }

      /** Из зала ожидания: «Сообщить организатору, что я жду». Повторы гасит callHost. */
      case 'meet.notify-host': {
        const roomId = c.knockRoomId ?? c.guestRoomId;
        if (!roomId || !this.lobby.get(roomId)?.has(c.userId)) return;
        const waiting = this.lobby.get(roomId)?.size ?? 1;
        const called = await this.guests.callHost(c.tenantId, roomId, c.displayName, c.guestLinkId, waiting).catch(() => false);
        this.send(c.ws, 'meet.host-notified', { meeting_id: roomId, ok: called });
        return;
      }

      /** Впустить или отказать. Решает любой сотрудник, уже находящийся в комнате. */
      case 'meet.guest-admit':
      case 'meet.guest-reject': {
        if (!room || !room.participants.has(c.userId) || typeof p.guest_id !== 'string') return;
        const guest = this.lobby.get(room.id)?.get(p.guest_id);
        if (!guest) return;
        this.lobby.get(room.id)?.delete(p.guest_id);
        guest.knockRoomId = undefined;
        if (msg.type === 'meet.guest-reject') {
          this.send(guest.ws, 'meet.guest-rejected', { meeting_id: room.id, reason: 'declined' });
          // сотрудника не отключаем: его окно само покажет отказ и закроется по кнопке
          if (guest.isGuest) guest.ws.close();
          this.trace(c, 'guest.rejected', { guest: guest.displayName });
          return;
        }
        // впустили сотрудника — дальше он свой: переподключение не заставит стучаться снова
        if (!guest.isGuest) room.allowed.add(guest.userId);
        this.send(guest.ws, 'meet.guest-admitted', { meeting_id: room.id });
        await this.joinRoom(guest, room);
        this.trace(c, 'guest.admitted', { guest: guest.displayName });
        return;
      }

      case 'meet.create-transport': {
        const participant = room?.participants.get(c.userId);
        if (!room || !participant) return;
        const direction = p.direction === 'send' ? 'send' : 'recv';
        const transport = await this.media.createTransport(room);
        if (direction === 'send') participant.sendTransport = transport;
        else participant.recvTransport = transport;
        this.trace(c, 'transport.created', { direction, transportId: transport.id });
        /*
          Каким путём подключился человек — главный вопрос при жалобе «звук с задержкой».
          Пришёл с адреса самого сервера — значит, через наш ретранслятор TURN (лишний
          круг); по TCP — любая потеря задерживает весь звук за ней. Адрес не храним.
        */
        transport.on('iceselectedtuplechange', (tuple: { protocol?: string; remoteIp?: string }) => {
          const announced = this.config.get<string>('MEDIASOUP_ANNOUNCED_IP');
          const ip = String(tuple?.remoteIp ?? '');
          // ретранслятор живёт на этом же сервере: его пакеты приходят с нашего адреса
          // или, через докер, с внутреннего — и то и другое значит «через TURN»
          const viaTurn = (!!announced && ip === announced) || /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
          this.trace(c, 'transport.path', { direction, protocol: tuple?.protocol ?? null, viaTurn });
        });

        return this.send(c.ws, 'meet.transport-created', {
          meeting_id: room.id, direction, transport_id: transport.id,
          ice_parameters: transport.iceParameters,
          ice_candidates: transport.iceCandidates,
          dtls_parameters: transport.dtlsParameters,
        });
      }

      case 'meet.connect-transport': {
        const transport = this.transportOf(room, c.userId, p.transport_id);
        if (!transport || !p.dtls_parameters) return;
        try {
          await transport.connect({ dtlsParameters: p.dtls_parameters });
          return this.send(c.ws, 'meet.transport-connected', { meeting_id: p.meeting_id, transport_id: p.transport_id });
        } catch (e) {
          this.log.warn(`connect-transport: ${(e as Error).message}`);
          return this.send(c.ws, 'meet.error', { message: 'Не удалось установить соединение' });
        }
      }

      case 'meet.produce': {
        const participant = room?.participants.get(c.userId);
        if (!room || !participant?.sendTransport || !p.kind || !p.rtp_parameters) return;
        /*
          Новый показ экрана закрывает прежний показ ТОГО ЖЕ человека — до создания нового.

          Остановить демонстрацию можно полосой самого браузера, минуя наши кнопки, и
          тогда клиент мог не сообщить об этом серверу: поток оставался жить с мёртвой
          дорожкой. Второй показ упирался в него, и собеседники видели чёрный экран
          вместо картинки. Двух экранов сразу человек не показывает, поэтому здесь
          безопасно и правильно закрыть предыдущий самим.
        */
        if ((p.app_data ?? {}).type === 'screen') {
          for (const [id, old] of participant.producers) {
            if ((old.appData as { type?: string } | undefined)?.type !== 'screen') continue;
            old.close();
            participant.producers.delete(id);
            this.trace(c, 'screen.replaced', { producerId: id });
            this.broadcast(room, 'meet.producer-closed', { meeting_id: room.id, user_id: c.userId, producer_id: id }, c.userId);
          }
        }
        try {
          const producer = await participant.sendTransport.produce({
            kind: p.kind, rtpParameters: p.rtp_parameters, appData: p.app_data ?? {},
          });
          participant.producers.set(producer.id, producer);
          this.trace(c, 'produce', { kind: producer.kind, type: (p.app_data ?? {}).type ?? producer.kind, producerId: producer.id, listeners: room.participants.size - 1 });
          // _req_id возвращаем обязательно: клиент по нему сопоставляет ответ со своим вызовом
          this.send(c.ws, 'meet.produced', { meeting_id: room.id, producer_id: producer.id, _req_id: p._req_id });
          this.broadcast(room, 'meet.new-producer', {
            meeting_id: room.id, user_id: c.userId, producer_id: producer.id,
            kind: producer.kind, app_data: producer.appData,
          }, c.userId);
          if (producer.kind === 'audio') {
            if (this.recording.isRecording(room.id)) {
              // включил микрофон при уже идущей записи — подхватываем дорожку на ходу
              void this.recording.attachLate(room, participant);
            } else if (room.aiEnabled) {
              // ИИ позвали при старте: запись стартует с первым же звуком, а не по кнопке.
              // Раньше делать нечего — записывать было бы нечего.
              void this.startRecording(room, c.userId);
            }
          }
        } catch (e) {
          this.trace(c, 'produce.failed', { kind: p.kind, error: (e as Error).message });
          this.log.warn(`produce: ${(e as Error).message}`);
          this.send(c.ws, 'meet.error', { message: 'Не удалось начать передачу', _req_id: p._req_id });
        }
        return;
      }

      case 'meet.consume': {
        const participant = room?.participants.get(c.userId);
        // Каждый отказ записываем. Именно молчание здесь скрывало ошибку, из-за которой
        // вошедший вторым не слышал никого: причину было не отличить от «не запрашивал».
        if (!room || !participant?.recvTransport || !p.producer_id || !p.rtp_capabilities) {
          this.trace(c, 'consume.refused', {
            producerId: p.producer_id ?? null,
            reason: !room ? 'no-room' : !participant ? 'not-in-room'
              : !participant.recvTransport ? 'no-recv-transport' : 'bad-request',
          });
          return;
        }
        if (!room.router.canConsume({ producerId: p.producer_id, rtpCapabilities: p.rtp_capabilities })) {
          this.trace(c, 'consume.refused', { producerId: p.producer_id, reason: 'cannot-consume' });
          return this.send(c.ws, 'meet.error', { message: 'Поток недоступен для приёма' });
        }
        const owner = this.producerOwner(room, p.producer_id);
        // свой же поток обратно не отдаём: иначе человек слышит себя из динамиков
        if (owner && String(owner.userId) === String(c.userId)) {
          this.trace(c, 'consume.refused', { producerId: p.producer_id, reason: 'own-producer' });
          return;
        }
        try {
          const consumer = await participant.recvTransport.consume({
            producerId: p.producer_id,
            rtpCapabilities: p.rtp_capabilities,
            // звук стартует сразу: лишний round-trip слышен как задержка голоса.
            // видео — на паузе, клиент включит его, когда подготовит элемент
            paused: owner?.kind === 'video',
          });
          participant.consumers.set(consumer.id, consumer);
          this.trace(c, 'consume.ok', { producerId: p.producer_id, kind: consumer.kind, from: owner?.userId ?? null });
          if (consumer.kind === 'video') {
            await consumer.setPreferredLayers(optimalLayers(room.participants.size)).catch(() => undefined);
          }
          return this.send(c.ws, 'meet.consumed', {
            meeting_id: room.id, consumer_id: consumer.id, producer_id: p.producer_id,
            producer_user_id: owner?.userId ?? '', kind: consumer.kind,
            rtp_parameters: consumer.rtpParameters,
            // именно appData ПРОДЮСЕРА: у консьюмера оно пустое, а клиенту нужно знать,
            // камера это или демонстрация экрана
            app_data: owner?.appData ?? {},
          });
        } catch (e) {
          this.log.warn(`consume: ${(e as Error).message}`);
          return this.send(c.ws, 'meet.error', { message: 'Не удалось принять поток' });
        }
      }

      case 'meet.resume-consumer': {
        const consumer = room?.participants.get(c.userId)?.consumers.get(p.consumer_id);
        await consumer?.resume().catch(() => undefined);
        return;
      }

      case 'meet.producer-pause':
      case 'meet.producer-resume': {
        const producer = room?.participants.get(c.userId)?.producers.get(p.producer_id);
        if (!room || !producer) return;
        const pausing = msg.type === 'meet.producer-pause';
        await (pausing ? producer.pause() : producer.resume()).catch(() => undefined);
        this.broadcast(room, pausing ? 'meet.producer-paused' : 'meet.producer-resumed', {
          meeting_id: room.id, user_id: c.userId, producer_id: producer.id, kind: producer.kind,
        }, c.userId);
        // микрофон сняли с паузы во время записи — дорожки у него могло не быть (была пауза
        // при старте записи) или она оборвалась: подхватываем; живую дорожку attach не дублирует
        if (!pausing && producer.kind === 'audio' && this.recording.isRecording(room.id)) {
          const participant = room.participants.get(c.userId);
          if (participant) void this.recording.attachLate(room, participant);
        }
        return;
      }

      case 'meet.producer-close': {
        const participant = room?.participants.get(c.userId);
        const producer = participant?.producers.get(p.producer_id);
        if (!room || !participant || !producer) return;
        producer.close();
        participant.producers.delete(producer.id);
        this.broadcast(room, 'meet.producer-closed', { meeting_id: room.id, user_id: c.userId, producer_id: producer.id }, c.userId);
        return;
      }

      case 'meet.hand-raise':
      case 'meet.hand-lower': {
        const participant = room?.participants.get(c.userId);
        if (!room || !participant) return;
        participant.handRaised = msg.type === 'meet.hand-raise';
        this.broadcast(room, participant.handRaised ? 'meet.hand-raised' : 'meet.hand-lowered',
          { meeting_id: room.id, user_id: c.userId }, c.userId);
        return;
      }

      /*
        Подсветка на чужом показанном экране (ТЗ-29, п. 18). Пересылаем только
        нормированные координаты и вид отметки — ни клика, ни ввода: у того, кто
        показывает, рисуется круг поверх страницы, и всё.
      */
      case 'meet.pointer': {
        if (!room || !room.participants.has(c.userId)) return;
        const x = Number(p.x), y = Number(p.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
        const now = Date.now();
        if (now - (c.lastPointerAt ?? 0) < 150) return; // не чаще ~7 раз в секунду
        c.lastPointerAt = now;
        this.broadcast(room, 'meet.pointer', {
          meeting_id: room.id, user_id: c.userId, name: c.displayName,
          x, y, kind: POINTER_KINDS.has(String(p.kind)) ? String(p.kind) : 'pulse',
          // чей показ подсвечиваем — номер участника, который показывает экран
          target: typeof p.target === 'string' ? p.target.slice(0, 80) : null,
        }, c.userId);
        return;
      }

      case 'meet.reaction': {
        if (!room || !room.participants.has(c.userId) || typeof p.emoji !== 'string') return;
        this.broadcast(room, 'meet.reaction', { meeting_id: room.id, user_id: c.userId, emoji: p.emoji.slice(0, 8) }, c.userId);
        return;
      }

      case 'meet.restart-ice': {
        const transport = this.transportOf(room, c.userId, p.transport_id);
        if (!transport) return;
        try {
          const iceParameters = await transport.restartIce();
          return this.send(c.ws, 'meet.ice-restarted', {
            meeting_id: p.meeting_id, transport_id: p.transport_id, ice_parameters: iceParameters,
          });
        } catch {
          return this.send(c.ws, 'meet.error', { message: 'Не удалось переустановить соединение' });
        }
      }

      case 'meet.set-consumer-layers': {
        const consumer = room?.participants.get(c.userId)?.consumers.get(p.consumer_id);
        if (!consumer || typeof p.spatial_layer !== 'number' || typeof p.temporal_layer !== 'number') return;
        await consumer.setPreferredLayers({ spatialLayer: p.spatial_layer, temporalLayer: p.temporal_layer }).catch(() => undefined);
        return;
      }

      case 'meet.get-participants': {
        if (!room) return;
        return this.send(c.ws, 'meet.participants', { meeting_id: room.id, participants: this.media.participantList(room) });
      }

      /** Приглашение: адресатам прилетает входящий звонок на все их устройства. */
      case 'meet.invite': {
        if (!room || !room.participants.has(c.userId) || !Array.isArray(p.user_ids)) return;
        for (const target of p.user_ids.slice(0, 50)) {
          if (String(target) === c.userId) continue;
          if (room.participants.has(String(target))) continue; // уже здесь
          // Уже на другом мите — вызов всё равно доходит, но тихой плашкой поверх созвона:
          // «Перейти» выводит из текущего и заводит сюда, «Отклонить» — звонящий увидит
          // «в другом созвоне». Раньше такого не дёргали вовсе, и приглашение терялось.
          const busy = this.media.isBusy(c.tenantId, String(target));
          if (busy) this.trace(c, 'invite.busy', { target: String(target) });
          /*
            #4782, п. 4: человек в глубоком фокусе — вызов не звонит и не открывает окно.
            Звонок попадает в его сообщение после фокуса, звонящий видит «В глубоком фокусе
            до 15:20» и может оставить сообщение. Срочное — через «Срочно связаться».
          */
          const focus = await this.db.one<{ id: string; until: Date }>(
            `SELECT id::text, planned_end_at AS until FROM focus_sessions
              WHERE tenant_id=$1 AND user_id=$2 AND status='running' AND planned_end_at > now()`, [c.tenantId, String(target)],
          ).catch(() => null);
          if (focus) {
            await this.db.query(`INSERT INTO focus_missed_calls (tenant_id, session_id, from_user_id) VALUES ($1,$2,$3)`,
              [c.tenantId, focus.id, c.userId]).catch(() => undefined);
            this.send(c.ws, 'meet.peer-focus', { meeting_id: room.id, user_id: String(target), until: focus.until });
            continue;
          }
          // позвали — значит, войдёт без стука, даже если примет вызов позже
          room.allowed.add(String(target));
          this.ringing.add(room.id, String(target));
          (room.rang ??= new Set()).add(String(target));
          this.toUser(c.tenantId, String(target), 'meet.incoming-call', {
            meeting_id: room.id, project_id: room.projectId,
            caller_id: c.userId, caller_name: c.displayName, busy,
          });
          // человек в созвоне сидит в приложении — push и Telegram ему ни к чему,
          // а вот ссылка в личке останется, даже если плашку он не заметил (#5345)
          if (busy) { void this.inviteToDm(room, c.userId, String(target), 'busy'); continue; }
          // не ответил за минуту, а мит ещё идёт — ссылка в личку (#5345)
          const inviter = c.userId, who = String(target), roomId = room.id;
          setTimeout(() => {
            const live = this.media.getRoom(roomId);
            if (!live || !live.participants.size || live.participants.has(who)) return;
            if (!this.ringing.waiting(roomId).includes(who)) return; // отклонил или ответил
            void this.inviteToDm(live, inviter, who, 'missed');
          }, 60_000).unref?.();
          // Телефон в кармане: push с высоким приоритетом, по нажатию приложение откроется и
          // получит вызов заново через сокет (см. onConnect). Не ждём и не роняем приглашение.
          void this.push.callInvite({
            tenantId: c.tenantId, userId: String(target), meetingId: room.id, callerName: c.displayName,
          });
          // не у компьютера — ещё и в Telegram, как личное сообщение (#4682)
          void this.mirror.callInvite({
            tenantId: c.tenantId, userId: String(target), meetingId: room.id, callerName: c.displayName,
          });
        }
        return;
      }

      case 'meet.decline': {
        if (!room || typeof p.caller_id !== 'string') return;
        this.ringing.stop(room.id, c.userId);
        (room.declined ??= new Set()).add(c.userId);
        this.toUser(c.tenantId, p.caller_id, 'meet.declined', { meeting_id: room.id, user_id: c.userId, busy: p.busy === true });
        return;
      }

      /** Запись включается по кнопке и видна всем — тихой записи в продукте нет. */
      case 'meet.record-start': {
        if (!room || !room.participants.has(c.userId)) return;
        await this.startRecording(room, c.userId);
        return;
      }

      case 'meet.record-stop': {
        if (!room || !room.participants.has(c.userId)) return;
        room.aiEnabled = false; // остановили вручную — не поднимаем запись заново на следующем звуке
        await this.finishRecording(room, c.userId);
        for (const userId of room.participants.keys()) {
          this.toUser(room.tenantId, userId, 'meet.recording', { meeting_id: room.id, active: false });
        }
        this.syncParticipants(room); // ИИ уходит из списка
        return;
      }

      /**
       * #4902 п. 12: «Кратко до сих пор» — пересказ для опоздавшего. Здесь, а не в API:
       * дорожки идущей записи есть только в памяти процесса, где идёт звонок. Ответ —
       * только спросившему, остальным он не нужен.
       */
      case 'meet.recap-so-far': {
        if (!room || !room.participants.has(c.userId)) return;
        const rec = this.recording.recordingInfo(room.id);
        const tracks = this.recording.liveTracks(room.id);
        const result = await this.memory.soFar({
          tenantId: room.tenantId, roomId: room.id, userId: c.userId, chatId: room.chatId ?? null, callStartedAt: room.startedAt,
          recording: rec.active && tracks ? { startedAt: (rec as { startedAt: number }).startedAt, tracks } : null,
        }).catch((e) => {
          this.log.warn(`кратко до сих пор ${room!.id}: ${(e as Error).message}`);
          return null;
        });
        this.send(c.ws, 'meet.recap-so-far', { meeting_id: room.id, ...(result ?? { status: 'error', points: [], note: 'Не получилось пересказать — попробуйте ещё раз.' }) });
        return;
      }

      case 'meet.leave':
        // передумал ждать за дверью — снимаем стук у тех, кто внутри
        if (c.knockRoomId) this.leaveLobby(c);
        return this.leave(c);
    }
  }

  /**
   * Вход в комнату — общий и для сотрудника, и для впущенного гостя.
   *
   * Порядок сообщений здесь имеет значение и выстрадан: возможности роутера, потом
   * состав, потом остальным «вошёл», и только затем состояние записи. Обратный порядок
   * приводил к тому, что вошедший не слышал уже говорящих.
   */
  private async joinRoom(c: Client, room: MeetingRoom): Promise<void> {
    /*
      Вход со второй вкладки или устройства вытесняет первое — иначе в списке два
      одинаковых человека. Вытесненному соединению об этом ГОВОРИМ и отвязываем его от
      комнаты: раньше оно об этом не знало, и когда закрывалось или переподключалось,
      выкидывало из созвона уже новое — две вкладки выбивали друг друга по кругу
      («постоянно выкидывает с созвона», 07.10).
    */
    for (const x of this.clients.values()) {
      if (x !== c && x.meetingId === room.id && x.userId === c.userId && x.tenantId === c.tenantId) {
        this.send(x.ws, 'meet.replaced', { meeting_id: room.id });
        x.meetingId = null;
      }
    }
    /*
      #5446: один человек — один мит. Вошёл в новый, а в другой вкладке или на другом
      устройстве ещё сидит в прежнем — прежний отключаем и говорим об этом. Раньше можно
      было быть в двух митах сразу: тебя слышали в обоих.
    */
    if (!c.isGuest) {
      if (c.meetingId && c.meetingId !== room.id) await this.leave(c);
      for (const x of [...this.clients.values()]) {
        if (x !== c && x.meetingId && x.meetingId !== room.id && x.userId === c.userId && x.tenantId === c.tenantId && !x.isGuest) {
          this.send(x.ws, 'meet.replaced', { meeting_id: x.meetingId, moved_to: room.id });
          await this.leave(x);
        }
      }
    }
    if (room.participants.has(c.userId)) {
      this.media.removeParticipant(room, c.userId);
      this.broadcast(room, 'meet.peer-left', { meeting_id: room.id, user_id: c.userId });
    }
    this.ringing.stop(room.id, c.userId); // вошёл — звонить ему больше не о чем
    // вернулся после обрыва — комната больше не ждёт закрытия
    if (room.graceTimer) { clearTimeout(room.graceTimer); room.graceTimer = undefined; room.graceUntil = undefined; }
    this.media.addParticipant(room, c.userId, c.displayName, c.ws);
    (room.joined ??= new Set()).add(c.userId);
    // #4892, п. 0: созвон — в календарь участников, даже начатый сразу из чата
    if (!c.isGuest) void this.callLog.joined(room.tenantId, room.id, room.chatId ?? null, c.userId);
    // комнату по гостевой ссылке поднимает тот, кто вошёл первым; хозяином становится
    // первый сотрудник — гость на эту роль не годится, у него нет учётной записи
    if (!room.startedBy && !c.isGuest) room.startedBy = c.userId;
    c.meetingId = room.id;

    this.send(c.ws, 'meet.router-capabilities', { meeting_id: room.id, rtp_capabilities: room.router.rtpCapabilities });
    this.send(c.ws, 'meet.participants', { meeting_id: room.id, participants: this.participants(room) });
    this.broadcast(room, 'meet.peer-joined', {
      meeting_id: room.id, user_id: c.userId, display_name: c.displayName, is_guest: c.isGuest,
    }, c.userId);
    // ИИ позвали при создании — вошедший должен видеть это сразу, ещё до первой реплики
    if (room.aiEnabled && !this.recording.isRecording(room.id)) {
      this.send(c.ws, 'meet.ai-invited', { meeting_id: room.id });
    }

    // другие устройства этого же человека гасят входящий звонок
    for (const ws of this.byUser.get(this.key(c.tenantId, c.userId)) ?? []) {
      if (ws !== c.ws) this.send(ws, 'meet.call-answered-elsewhere', { meeting_id: room.id });
    }
    // вошедший обязан сразу узнать, что идёт запись, — это не мелочь интерфейса
    this.send(c.ws, 'meet.recording', { meeting_id: room.id, ...this.recording.recordingInfo(room.id) });
    await this.media.recalcQuality(room);
    this.trace(c, 'join', {
      guest: c.isGuest, people: room.participants.size,
      producers: this.media.participantList(room).reduce((n: number, x: any) => n + x.producers.length, 0),
    });
  }

  /**
   * Стук гостя в дверь.
   *
   * Ссылка может утечь — её перешлют, она осядет в переписке и в истории браузера.
   * Поэтому переход по ссылке не пускает в разговор: гость ждёт, пока его впустит
   * живой сотрудник. Если сотрудников в комнате нет, впускать некому — ждёт дальше.
   */
  private async knock(c: Client): Promise<void> {
    const roomId = c.guestRoomId;
    if (!roomId) return;
    // ссылку могли отозвать уже после выдачи токена — проверяем в момент входа
    if (!(await this.guests.roomStillOpen(c.tenantId, roomId).catch(() => false))) {
      this.send(c.ws, 'meet.guest-rejected', { meeting_id: roomId, reason: 'revoked' });
      c.ws.close();
      return;
    }
    const closed = await this.guests.meetingClosed(c.tenantId, roomId).catch(() => null);
    if (closed) {
      this.send(c.ws, 'meet.guest-rejected', { meeting_id: roomId, reason: closed });
      return;
    }
    if (this.media.getRoom(roomId)?.locked) {
      this.send(c.ws, 'meet.guest-rejected', { meeting_id: roomId, reason: 'locked' });
      return;
    }
    // встреча назначена на потом: комнату не поднимаем и никого не будим — гостю время и отсчёт
    const opensAt = await this.guests.opensLater(c.tenantId, roomId, c.guestLinkId).catch(() => null);
    if (opensAt) {
      this.send(c.ws, 'meet.guest-too-early', { meeting_id: roomId, opens_at: opensAt });
      return;
    }
    let room: MeetingRoom;
    try {
      room = await this.media.ensureRoom(c.tenantId, roomId, null);
      // #4902 п. 15: созвон по ссылке чата (с клиентом) — запись и протокол вернутся в этот чат
      if (!room.chatId && c.guestLinkId) room.chatId = await this.guests.linkChat(c.tenantId, c.guestLinkId).catch(() => null);
    } catch (e) {
      this.log.warn(`гость не смог открыть комнату ${roomId}: ${(e as Error).message}`);
      return this.send(c.ws, 'meet.error', { message: 'Созвон недоступен' });
    }

    const waiting = this.lobby.get(room.id) ?? new Map<string, Client>();
    waiting.set(c.userId, c);
    this.lobby.set(room.id, waiting);

    const hosts = [...room.participants.keys()].filter((id) => !id.startsWith('guest:'));
    for (const host of hosts) {
      this.toUser(c.tenantId, host, 'meet.guest-knocking', {
        meeting_id: room.id, guest_id: c.userId, name: c.displayName,
      });
    }
    /*
      Впускать некому — зовём автора ссылки и сотрудников события. Без этого гость ждал,
      пока кто-нибудь сам вспомнит о встрече: стук слышат только те, кто уже внутри.
    */
    const hostCalled = hosts.length === 0
      && await this.guests.callHost(c.tenantId, room.id, c.displayName, c.guestLinkId).catch(() => false);
    this.send(c.ws, 'meet.guest-waiting', {
      meeting_id: room.id, host_present: hosts.length > 0, host_called: hostCalled,
    });
    this.diag.write({
      tenantId: c.tenantId, scope: 'meet', refId: room.id, userId: c.userId,
      side: 'server', event: 'guest.knock', data: { name: c.displayName, hosts: hosts.length, hostCalled },
    });
  }

  /**
   * Может ли сотрудник войти без стука.
   *
   * Свои — начавший созвон, позванные и впущенные; у комнаты ссылки или события ещё
   * автор ссылки и участники события (это знает база). Ответ базы запоминаем в
   * комнате: переподключение не должно снова ходить в неё.
   */
  private async mayEnter(c: Client, room: MeetingRoom): Promise<boolean> {
    if (room.allowed.has(c.userId)) return true;
    if (room.linked && await this.guests.isRoomMember(c.tenantId, room.id, c.userId).catch(() => false)) {
      room.allowed.add(c.userId);
      return true;
    }
    return false;
  }

  /**
   * Сотрудник просится в чужой созвон.
   *
   * Тот же порядок, что у гостя: стоит за дверью, пока его не впустит кто-то из тех,
   * кто внутри. Если внутри никого из команды — впускать некому, так и говорим, а не
   * держим человека у пустой двери.
   */
  private knockEmployee(c: Client, room: MeetingRoom, hold = false): void {
    const hosts = [...room.participants.keys()].filter((id) => !id.startsWith('guest:'));
    // в обычный созвон без людей стучаться некуда; во встречу — ждём в зале, организатора позовут
    if (!hosts.length && !hold) {
      this.send(c.ws, 'meet.guest-rejected', { meeting_id: room.id, reason: 'empty' });
      return;
    }
    if (!hosts.length) {
      void this.guests.callHost(c.tenantId, room.id, c.displayName, undefined, (this.lobby.get(room.id)?.size ?? 0) + 1).catch(() => false);
    }
    const waiting = this.lobby.get(room.id) ?? new Map<string, Client>();
    waiting.set(c.userId, c);
    this.lobby.set(room.id, waiting);
    c.knockRoomId = room.id;
    for (const host of hosts) {
      this.toUser(c.tenantId, host, 'meet.guest-knocking', {
        meeting_id: room.id, guest_id: c.userId, name: c.displayName, employee: true,
      });
    }
    this.send(c.ws, 'meet.guest-waiting', { meeting_id: room.id, host_present: hosts.length > 0, host_called: !hosts.length, employee: true });
    this.trace(c, 'employee.knock', { hosts: hosts.length });
  }

  /** Есть ли в комнате организатор или соорганизатор встречи. */
  private hostInside(room: MeetingRoom): boolean {
    return [...room.participants.keys()].some((id) => room.hosts?.has(id));
  }

  /** Может ли человек «Завершить для всех» / «Закрыть вход». */
  private async canHost(c: Client, room: MeetingRoom): Promise<boolean> {
    if (c.isGuest) return false;
    if (c.admin) return true;
    const meetingHost = await this.guests.isMeetingHost(c.tenantId, room.id, c.userId).catch(() => null);
    return meetingHost === null ? room.startedBy === c.userId : meetingHost;
  }

  /**
   * Пересмотреть зал ожидания встречи: кому теперь можно войти самому.
   *
   * Участник пришёл раньше времени и ждёт; наступило время встречи или вошёл организатор —
   * он проходит сам, без кнопки «Впустить». Гостей так не пропускаем: их впускает человек.
   */
  private async reviewLobby(room: MeetingRoom): Promise<void> {
    const waiting = this.lobby.get(room.id);
    if (!waiting?.size) return;
    for (const w of [...waiting.values()]) {
      if (w.isGuest) continue;
      const access = await this.guests.meetingAccess(w.tenantId, room.id, w.userId, this.hostInside(room)).catch(() => null);
      if (access?.verdict !== 'direct') continue;
      waiting.delete(w.userId);
      w.knockRoomId = undefined;
      room.allowed.add(w.userId);
      if (access.host) (room.hosts ??= new Set()).add(w.userId);
      for (const host of room.participants.keys()) {
        if (!host.startsWith('guest:')) this.toUser(room.tenantId, host, 'meet.guest-gone', { meeting_id: room.id, guest_id: w.userId });
      }
      this.send(w.ws, 'meet.guest-admitted', { meeting_id: room.id });
      await this.joinRoom(w, room);
      this.send(w.ws, 'meet.role', { meeting_id: room.id, host: access.host || !!w.admin, meeting: true, locked: !!room.locked });
    }
    if (!waiting.size) this.lobby.delete(room.id);
  }

  /** Раз в LOBBY_TICK_MS: время встречи наступило — ждущие проходят; организатор опаздывает — зовём. */
  private async lobbyTick(): Promise<void> {
    for (const [roomId, waiting] of [...this.lobby.entries()]) {
      if (!waiting.size) continue;
      const room = this.media.getRoom(roomId);
      if (!room) continue;
      try {
        await this.reviewLobby(room);
        const still = this.lobby.get(roomId);
        if (!still?.size) { this.lateCalls.delete(roomId); continue; }
        // внутри никого из команды, а время встречи прошло — организатор опаздывает
        const staffInside = [...room.participants.keys()].some((id) => !id.startsWith('guest:'));
        const sample = [...still.values()][0];
        if (staffInside || this.lateCalls.get(roomId)! >= LATE_CALLS_MAX) continue;
        const closed = await this.guests.meetingClosed(room.tenantId, roomId).catch(() => null);
        if (closed) continue;
        const called = await this.guests.callHost(room.tenantId, roomId, sample.displayName, undefined, still.size, true).catch(() => false);
        if (called) this.lateCalls.set(roomId, (this.lateCalls.get(roomId) ?? 0) + 1);
      } catch (e) {
        this.log.warn(`зал ожидания ${roomId}: ${(e as Error).message}`);
      }
    }
  }

  /** Гость ушёл, не дождавшись: убираем из лобби и снимаем стук у сотрудников. */
  private leaveLobby(c: Client): void {
    const roomId = c.knockRoomId ?? c.guestRoomId;
    c.knockRoomId = undefined;
    if (!roomId) return;
    const waiting = this.lobby.get(roomId);
    if (!waiting?.delete(c.userId)) return;
    if (!waiting.size) this.lobby.delete(roomId);
    const room = this.media.getRoom(roomId);
    if (!room) return;
    for (const host of room.participants.keys()) {
      if (host.startsWith('guest:')) continue;
      this.toUser(c.tenantId, host, 'meet.guest-gone', { meeting_id: roomId, guest_id: c.userId });
    }
  }

  /**
   * Отозвали ссылку — выставляем всех, кто по ней пришёл: и стоящих за дверью,
   * и уже сидящих в комнате. Отзыв, который действует «когда-нибудь потом»,
   * бесполезен: отзывают именно тогда, когда человек уже не должен слышать разговор.
   */
  kickRoomGuests(tenantId: string, roomId: string, reason = 'revoked'): number {
    let kicked = 0;
    const waiting = this.lobby.get(roomId);
    for (const guest of [...(waiting?.values() ?? [])]) {
      // сотрудники за дверью ссылкой не приходили — отзыв ссылки их не касается
      if (!guest.isGuest) continue;
      this.send(guest.ws, 'meet.guest-rejected', { meeting_id: roomId, reason });
      guest.ws.close();
      waiting?.delete(guest.userId);
      kicked++;
    }
    if (!waiting?.size) this.lobby.delete(roomId);

    const room = this.media.getRoom(roomId);
    if (!room || room.tenantId !== tenantId) return kicked;
    for (const userId of [...room.participants.keys()]) {
      if (!userId.startsWith('guest:')) continue;
      for (const ws of this.byUser.get(this.key(tenantId, userId)) ?? []) {
        this.send(ws, 'meet.guest-rejected', { meeting_id: roomId, reason });
        ws.close();
      }
      this.media.removeParticipant(room, userId);
      this.broadcast(room, 'meet.peer-left', { meeting_id: roomId, user_id: userId });
      kicked++;
    }
    return kicked;
  }

  /** Отозвали приглашение одного гостя — выставляем только его (ТЗ-14, §52). */
  kickLinkGuests(tenantId: string, roomId: string, linkId: string): number {
    let kicked = 0;
    const waiting = this.lobby.get(roomId);
    for (const c of [...this.clients.values()]) {
      if (!c.isGuest || c.tenantId !== tenantId || c.guestRoomId !== roomId || String(c.guestLinkId) !== String(linkId)) continue;
      this.send(c.ws, 'meet.guest-rejected', { meeting_id: roomId, reason: 'invite-revoked' });
      waiting?.delete(c.userId);
      c.ws.close();
      kicked++;
    }
    return kicked;
  }

  /** Запуск записи + оповещение: плашка у всех и ИИ в списке участников. */
  private async startRecording(room: MeetingRoom, actorId: string): Promise<void> {
    if (this.recording.isRecording(room.id)) return;
    /*
      Звонок поддержки пишем только с согласия обратившегося (ТЗ-29, п. 29): по
      умолчанию записи нет, ни кнопкой, ни автозапуском ИИ.
    */
    const support = await this.db.one<{ consent: boolean | null }>(
      `SELECT c.recording_consent AS consent FROM support_huddles h JOIN support_conversations c ON c.id = h.conversation_id
        WHERE h.room_id = $1 AND h.ended_at IS NULL ORDER BY h.id DESC LIMIT 1`,
      [room.id],
    ).catch(() => null);
    if (support && support.consent !== true) {
      this.toUser(room.tenantId, actorId, 'meet.error', { message: 'Звонок поддержки записывается только с разрешения пользователя' });
      return;
    }
    // #4779, п. 4: в пробный период — один ИИ-разбор созвона на пространство, до 15 минут записи
    const trialLeft = support ? null : await this.trialLimits.left(room.tenantId, 'call_ai').catch(() => null);
    if (trialLeft === 0) {
      room.aiEnabled = false;
      this.toUser(room.tenantId, actorId, 'meet.error', { message: TRIAL_TEXT.callUsed, code: 'trial_call_used' });
      return;
    }
    try {
      await this.recording.start(room, actorId);
    } catch (e) {
      this.log.warn(`не удалось начать запись ${room.id}: ${(e as Error).message}`);
      this.toUser(room.tenantId, actorId, 'meet.error', { message: 'Не удалось начать запись' });
      return;
    }
    room.recordLimitSec = trialLeft === null ? null : TRIAL_CALL_SEC;
    if (trialLeft !== null) {
      await this.trialLimits.add(room.tenantId, 'call_ai').catch(() => undefined);
      this.armTrialStop(room);
    }
    const info = this.recording.recordingInfo(room.id);
    for (const userId of room.participants.keys()) {
      this.toUser(room.tenantId, userId, 'meet.recording', { meeting_id: room.id, ...info, limit_sec: room.recordLimitSec ?? null });
    }
    this.syncParticipants(room); // ИИ появляется в списке
  }

  /**
   * Пробный период (#4779, п. 4.2): за 2 минуты до конца — предупреждение всем, на 15-й
   * минуте запись останавливается, созвон идёт дальше без ИИ, разбор — по записанному.
   */
  private armTrialStop(room: MeetingRoom): void {
    this.clearTrialStop(room);
    const say = (message: string) => {
      for (const userId of room.participants.keys()) this.toUser(room.tenantId, userId, 'meet.notice', { meeting_id: room.id, message });
    };
    const warn = setTimeout(() => { if (this.recording.isRecording(room.id)) say(TRIAL_TEXT.callSoon); }, (TRIAL_CALL_SEC - 120) * 1000);
    const stop = setTimeout(() => {
      if (!this.recording.isRecording(room.id)) return;
      room.aiEnabled = false;
      void this.finishRecording(room, null, true).then(() => {
        for (const userId of room.participants.keys()) {
          this.toUser(room.tenantId, userId, 'meet.recording', { meeting_id: room.id, active: false });
        }
        say(TRIAL_TEXT.callStopped);
        this.syncParticipants(room);
      });
    }, TRIAL_CALL_SEC * 1000);
    warn.unref?.(); stop.unref?.();
    room.trialTimers = [warn, stop];
  }

  private clearTrialStop(room: MeetingRoom): void {
    for (const t of room.trialTimers ?? []) clearTimeout(t);
    room.trialTimers = [];
  }

  /**
   * Останавливает запись и отдаёт дорожки в конвейер встреч: стенограмма с именами,
   * сводка, черновики задач. Ошибка обработки не должна ронять созвон.
   */
  private async finishRecording(room: MeetingRoom, actorId: string | null, trialCut = false): Promise<void> {
    this.clearTrialStop(room);
    if (!this.recording.isRecording(room.id)) return;
    // автор записи — всегда сотрудник: created_by и uploaded_by ссылаются на users(id)
    const author = room.startedBy ?? (actorId && !actorId.startsWith('guest:') ? actorId : null);
    try {
      const tracks = await this.recording.stop(room.id);
      this.memory.forget(room.id); // #4902 п. 12: разобранные хвосты записи больше не нужны
      if (!tracks.length) return;
      const when = new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      await this.meetings.ingestCallRecording({
        tenantId: room.tenantId, actorId: author, projectId: room.projectId,
        // чат, из которого начали созвон: туда вернётся карточка с итогом
        chatId: room.chatId ?? null,
        // задача, из которой звонили: итог ляжет в её обсуждение
        taskId: room.taskId ?? null,
        // комната = событие календаря, если созвон начали из встречи
        roomId: room.id, title: `Созвон ${when}`, tracks,
        // для итогов встречи (ТЗ-22): кто был, включая молчавших, и сколько шёл созвон
        attendees: [...(room.attendees ?? new Map<string, string>()).entries()].map(([userId, name]) => ({ userId, name })),
        durationSec: Math.round((Date.now() - room.startedAt) / 1000),
        trialCut,
      });
    } catch (e) {
      this.log.warn(`обработка записи ${room.id}: ${(e as Error).message}`);
    }
  }

  /**
   * Список участников: пока идёт запись, ИИ показывается наравне с людьми.
   * Он именно в списке, а не только плашкой — так его невозможно не заметить.
   */
  private participants(room: MeetingRoom) {
    const list: unknown[] = this.media.participantList(room);
    if (this.recording.isRecording(room.id)) list.unshift(AI_PARTICIPANT);
    return list;
  }

  /** Разослать всем актуальный состав — после входа, выхода и смены состояния записи. */
  private syncParticipants(room: MeetingRoom) {
    const participants = this.participants(room);
    for (const userId of room.participants.keys()) {
      this.toUser(room.tenantId, userId, 'meet.participants', { meeting_id: room.id, participants });
    }
  }

  private transportOf(room: MeetingRoom | null, userId: string, transportId: unknown) {
    const participant = room?.participants.get(userId);
    if (!participant || typeof transportId !== 'string') return null;
    if (participant.sendTransport?.id === transportId) return participant.sendTransport;
    if (participant.recvTransport?.id === transportId) return participant.recvTransport;
    return null;
  }

  private producerOwner(room: MeetingRoom, producerId: string) {
    for (const [userId, participant] of room.participants) {
      const producer = participant.producers.get(producerId);
      if (producer) return { userId, kind: producer.kind, appData: producer.appData };
    }
    return null;
  }

  /**
   * Выход: последний участник закрывает комнату, иначе роутеры копились бы вечно.
   *
   * `dropped` — ушёл не кнопкой, а обрывом (перезагрузил страницу, пропала сеть). Тогда
   * пустая комната ждёт его ROOM_GRACE_MS: раньше перезагрузка у того, кто был в созвоне
   * один (ждал остальных), убивала созвон, и вернуться было некуда.
   */
  private async leave(c: Client, dropped = false): Promise<void> {
    const room = c.meetingId ? this.media.getRoom(c.meetingId) : null;
    const wasIn = c.meetingId;
    c.meetingId = null;
    if (!room) return;
    // место в комнате уже у другого соединения этого же человека — его не трогаем
    const seat = room.participants.get(c.userId);
    if (seat?.conn && seat.conn !== c.ws) return;
    if (!this.media.removeParticipant(room, c.userId)) return;
    this.diag.write({
      tenantId: c.tenantId, scope: 'meet', refId: wasIn, userId: c.userId,
      side: 'server', event: 'leave', data: { left: room.participants.size },
    });

    this.broadcast(room, 'meet.peer-left', { meeting_id: room.id, user_id: c.userId });
    if (room.participants.size === 0 && dropped) {
      room.graceUntil = Date.now() + ROOM_GRACE_MS;
      if (room.graceTimer) clearTimeout(room.graceTimer);
      room.graceTimer = setTimeout(() => {
        room.graceTimer = undefined;
        if (room.participants.size || this.media.getRoom(room.id) !== room) return;
        void this.closeEmpty(room, c);
      }, ROOM_GRACE_MS);
      return;
    }
    if (room.participants.size === 0) {
      await this.closeEmpty(room, c);
    } else {
      await this.media.recalcQuality(room);
    }
  }

  /** Комната опустела насовсем: гасим вызовы, дописываем запись, закрываем. */
  private async closeEmpty(room: MeetingRoom, c: Client): Promise<void> {
    room.graceUntil = undefined;
    {
      // Звонящий передумал и вышел — у вызываемого окно вызова должно погаснуть само.
      // Гасим именно на ПУСТОЙ комнате: если позвавший вышел, а разговор продолжается,
      // приглашение остаётся в силе — человека ждут на живой встрече.
      for (const userId of this.ringing.clear(room.id)) {
        this.toUser(room.tenantId, userId, 'meet.call-cancelled', { meeting_id: room.id });
      }
      // все разошлись, кнопку «стоп» никто не нажал — дописываем сами,
      // иначе ffmpeg остался бы висеть, а запись пропала
      await this.finishRecording(room, c.isGuest ? null : c.userId);
      void this.callLog.ended(room.tenantId, room.id, {
        chatId: room.chatId ?? null, startedBy: room.startedBy, rang: !!room.rang?.size, declined: !!room.declined?.size,
      });
      this.media.closeRoom(room.id);
    }
  }
}
