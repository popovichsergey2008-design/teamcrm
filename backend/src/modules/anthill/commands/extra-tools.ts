import { AppException } from '../../../common/http/app-exception';
import { AccountService } from '../../account/account.service';
import { BillingService } from '../../billing/billing.service';
import { BookingService } from '../../booking/booking.service';
import { DecisionQueueService } from '../../decision-queue/decision-queue.service';
import { GuestLinksService } from '../../media/guest-links.service';
import { InvitesService } from '../../team/invites.service';
import { Source } from '../anthill.repository';
import { ToolDef } from '../tools';

export interface ExtraDeps {
  decisions: DecisionQueueService;
  billing?: BillingService;
  account?: AccountService;
  invites?: InvitesService;
  booking?: BookingService;
  guests?: GuestLinksService;
}

const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
const dateRu = (d: Date | string | null | undefined, tz: string) => (d ? new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: 'numeric', month: 'long' }).format(new Date(d)) : '');
const days = (since: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000));

/**
 * #5118, волна 1, п. 2: инструменты для разделов, у которых их не было, — «Входящие»
 * (ждут решения), «Тариф», «Рефералка», запись по ссылке, приглашение, тихие часы,
 * гостевая ссылка. Считают теми же сервисами, что и страницы: цифры совпадают.
 */
export function buildExtraTools(d: ExtraDeps): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: 'waiting_for_me', kind: 'read',
      description: 'Что ждёт моего решения: сданные на проверку задачи и согласования — тот же список, что во «Входящих» и «Фокусе дня». Для «что ждёт меня», «что на проверке».',
      params: {},
      async run(ctx) {
        const w = await d.decisions.waiting({ tenantId: ctx.tenantId, userId: ctx.user.userId }, ctx.now);
        if (!w.count) return { text: 'Вашего решения сейчас ничего не ждёт: проверок и согласований нет.', sources: [] };
        const tz = ctx.timezone || 'Europe/Moscow';
        const lines = w.items.slice(0, 12).map((i) => {
          const wait = days(i.since, ctx.now);
          return `${i.taskId ? `#${i.taskId} ` : ''}«${i.title}» — ${i.kind === 'approval' ? 'согласование' : 'на проверке'}${i.assigneeName ? `, ${i.assigneeName}` : ''}${i.projectName ? `, проект «${i.projectName}»` : ''}, ждёт ${wait} ${plural(wait, 'день', 'дня', 'дней')}${i.deadlineAt ? `, срок ${dateRu(i.deadlineAt, tz)}` : ''}`;
        });
        const head = `Ждут вашего решения: ${w.count} (${w.reviews} на проверке, ${w.approvals} ${plural(w.approvals, 'согласование', 'согласования', 'согласований')}${w.overdue ? `, ${w.overdue} с прошедшим сроком` : ''}). Самое старое ждёт ${w.oldestDays} ${plural(w.oldestDays, 'день', 'дня', 'дней')}.`;
        const sources: Source[] = w.items.slice(0, 12).filter((i) => i.taskId).map((i) => ({ kind: 'task' as const, id: String(i.taskId), title: i.title, url: `${ctx.base}/projects/${i.projectId ?? ''}/task/${i.taskId}` }));
        return { text: [head, ...lines, w.count > 12 ? `…и ещё ${w.count - 12}. Разбор по одной карточке — в «Фокусе дня».` : 'Разбор по одной карточке — в «Фокусе дня».'].join('\n'), sources };
      },
    },
    {
      name: 'my_plan', kind: 'read',
      description: 'Тариф и оплата пространства: какой тариф, до какого числа оплачено, сколько людей, пробный период. Для «мой тариф», «когда оплата».',
      params: {},
      async run(ctx) {
        if (!d.billing) return { text: 'Сведения о тарифе недоступны.', sources: [] };
        const v = await d.billing.view(ctx.tenantId) as any;
        const tz = ctx.timezone || 'Europe/Moscow';
        const lines: string[] = [];
        const trial = v.status === 'TRIAL';
        if (trial) {
          const left = v.until ? Math.max(0, Math.ceil((new Date(v.until).getTime() - ctx.now.getTime()) / 86_400_000)) : null;
          lines.push(`Пробный период${v.until ? ` до ${dateRu(v.until, tz)}` : ''}${left != null ? ` (осталось ${left} ${plural(left, 'день', 'дня', 'дней')})` : ''}.`);
        }
        if (v.plan) lines.push(`Тариф «${v.plan.title}»${v.period === 'year' ? ', оплата за год' : ', оплата помесячно'}${v.until && !trial ? `, оплачено до ${dateRu(v.until, tz)}` : ''}.`);
        else if (!trial) lines.push('Платный тариф не подключён.');
        if (v.complimentary) lines.push('Доступ предоставлен бесплатно.');
        lines.push(`Статус: ${v.status === 'ACTIVE' ? 'активен' : v.status === 'TRIAL' ? 'пробный' : v.writable === false ? 'только чтение — нужна оплата' : String(v.status).toLowerCase()}. В пространстве ${v.members} ${plural(v.members, 'человек', 'человека', 'человек')}${v.seats ? `, оплачено мест: ${v.seats}` : ''}.`);
        if (v.autopay) lines.push('Автопродление включено.');
        if (v.partnerDiscount) lines.push(`Скидка партнёра ${v.partnerDiscount.pct}% до ${dateRu(v.partnerDiscount.until, tz)}.`);
        if (v.teamBonus) lines.push(`«Пригласить команду»: приглашено ${v.teamBonus.invited} из ${v.teamBonus.need} — за полный состав +${v.teamBonus.months} мес. бесплатно${v.teamBonus.grantedAt ? ' (уже начислено)' : ''}.`);
        return { text: lines.join('\n'), sources: [{ kind: 'project' as const, id: 'billing', title: 'Тариф и оплата', url: `${ctx.base}/settings/billing` }] };
      },
    },
    {
      name: 'referral', kind: 'read',
      description: 'Реферальная ссылка пространства и что по ней начислено: сколько команд пришло, бонус «Пригласить команду». Для «моя реферальная ссылка», «сколько я заработал».',
      params: {},
      async run(ctx) {
        if (!d.account) return { text: 'Реферальная ссылка недоступна.', sources: [] };
        if (ctx.user.role === 'client') return { text: 'Приглашать команды могут сотрудники пространства.', sources: [] };
        const r = await d.account.referralLink(ctx.tenantId);
        const v = d.billing ? await d.billing.view(ctx.tenantId).catch(() => null) as any : null;
        const lines = [
          `Ваша реферальная ссылка: ${r.url}`,
          `По ней зарегистрировалось ${r.joined} ${plural(r.joined, 'команда', 'команды', 'команд')}.`,
        ];
        if (v?.teamBonus) lines.push(`Бонус «Пригласить команду»: приглашено ${v.teamBonus.invited} из ${v.teamBonus.need}; за полный состав — +${v.teamBonus.months} мес. бесплатно${v.teamBonus.grantedAt ? ' (начислено)' : ''}.`);
        lines.push('Денежных начислений за приглашения нет — вознаграждение идёт месяцами подписки.');
        return { text: lines.join('\n'), sources: [{ kind: 'project' as const, id: 'referral', title: 'Пригласить команду', url: `${ctx.base}/settings/billing` }] };
      },
    },
    {
      name: 'booking_link', kind: 'read',
      description: 'Моя ссылка для записи ко мне на встречу (страница /book). Для «дай ссылку для записи».',
      params: {},
      async run(ctx) {
        if (!d.booking) return { text: 'Запись по ссылке недоступна.', sources: [] };
        const types = await d.booking.types(ctx.tenantId, ctx.user.userId) as { url: string; title: string; durationMin: number }[];
        if (!types.length) return { text: 'Ссылок для записи пока нет — настроить можно в «Календаре».', sources: [] };
        return {
          text: ['Ссылки для записи ко мне:', ...types.slice(0, 5).map((t) => `— ${t.title} (${t.durationMin} мин): ${t.url}`)].join('\n'),
          sources: [{ kind: 'project' as const, id: 'booking', title: 'Запись по ссылке', url: `${ctx.base}/calendar` }],
        };
      },
    },
    {
      name: 'invite_link', kind: 'write',
      description: 'Создать ссылку-приглашение в команду (роль сотрудник или руководитель), действует 7 дней. Для «пригласи сотрудника», «дай ссылку приглашения».',
      params: { role: 'member | manager (по умолчанию member)' },
      async preview(ctx, p) {
        if (ctx.user.role !== 'owner' && ctx.user.role !== 'manager') throw AppException.forbidden('Ссылки-приглашения создают владелец и руководители.');
        const role = p.role === 'manager' ? 'manager' : 'member';
        return { text: `Создам ссылку-приглашение в команду на роль «${role === 'manager' ? 'руководитель' : 'сотрудник'}», действует 7 дней. По ней человек регистрируется и сразу попадает в ваше пространство.`, params: { role } };
      },
      async execute(ctx, p) {
        if (!d.invites) throw AppException.conflict('Приглашения недоступны.');
        const r = await d.invites.createLink(ctx.tenantId, ctx.user.userId, { role: p.role === 'manager' ? 'manager' : 'member', expiresInDays: 7 });
        const url = `${ctx.base}/?join=${r.token}`;
        return { text: `Ссылка-приглашение готова (действует 7 дней): ${url}`, output: { url, id: String(r.id) }, sources: [{ kind: 'project' as const, id: 'invite', title: 'Команда и пространство', url: `${ctx.base}/settings/team` }] };
      },
      async undo(ctx, output) {
        if (d.invites && output.id) await d.invites.deactivateLink(ctx.tenantId, String(output.id));
        return 'Ссылка-приглашение отключена.';
      },
    },
    {
      name: 'quiet_hours', kind: 'write',
      description: 'Тихие часы уведомлений ночью: on=true — не беспокоить с 22:00 до 08:00, on=false — снять. Для «выключи уведомления ночью».',
      params: { on: 'true | false', from: 'HH:MM (по умолчанию 22:00)', to: 'HH:MM (по умолчанию 08:00)' },
      async preview(_ctx, p) {
        const on = p.on !== false && p.on !== 'false';
        const from = /^\d{2}:\d{2}$/.test(String(p.from ?? '')) ? String(p.from) : '22:00';
        const to = /^\d{2}:\d{2}$/.test(String(p.to ?? '')) ? String(p.to) : '08:00';
        return { text: on ? `Включу тихие часы: уведомления не будут приходить с ${from} до ${to}.` : 'Выключу тихие часы: уведомления снова будут приходить ночью.', params: { on, from, to } };
      },
      async execute(ctx, p) {
        if (!d.account) throw AppException.conflict('Настройки уведомлений недоступны.');
        const on = p.on !== false && p.on !== 'false';
        const before = await d.account.notifyModes(ctx.tenantId, ctx.user.userId) as { quietFrom: string | null; quietTo: string | null };
        await d.account.setNotifyModes(ctx.tenantId, ctx.user.userId, on ? { quietFrom: String(p.from ?? '22:00'), quietTo: String(p.to ?? '08:00') } : { quietFrom: null, quietTo: null });
        return { text: on ? `Тихие часы включены: с ${p.from ?? '22:00'} до ${p.to ?? '08:00'} уведомления не придут.` : 'Тихие часы выключены.', output: { before }, sources: [{ kind: 'project' as const, id: 'notify', title: 'Профиль · уведомления', url: `${ctx.base}/profile/notify` }] };
      },
      async undo(ctx, output) {
        const b = (output.before ?? {}) as { quietFrom?: string | null; quietTo?: string | null };
        if (d.account) await d.account.setNotifyModes(ctx.tenantId, ctx.user.userId, { quietFrom: b.quietFrom ?? null, quietTo: b.quietTo ?? null });
        return 'Вернул прежние тихие часы.';
      },
    },
    {
      name: 'guest_link', kind: 'write',
      description: 'Гостевая ссылка на созвон для человека без аккаунта (клиент, подрядчик): действует сутки. Для «дай гостевую ссылку».',
      params: { label: 'для кого (необязательно)', hours: 'срок действия в часах (по умолчанию 24)' },
      async preview(_ctx, p) {
        const hours = Math.max(1, Math.min(168, Number(p.hours) || 24));
        return { text: `Создам гостевую ссылку на созвон${p.label ? ` для «${String(p.label).slice(0, 80)}»` : ''}, действует ${hours} ч. Гость войдёт без регистрации, встреча начнётся в вашей комнате.`, params: { label: p.label ? String(p.label).slice(0, 80) : null, hours } };
      },
      async execute(ctx, p) {
        if (!d.guests) throw AppException.conflict('Гостевые ссылки недоступны.');
        const r = await d.guests.create(ctx.tenantId, ctx.user.userId, { label: (p.label as string | null) ?? 'Гостевая ссылка от QEVO-бота', ttlHours: Number(p.hours) || 24 });
        return { text: `Гостевая ссылка на созвон: ${r.url}${r.expiresAt ? ` (до ${dateRu(r.expiresAt, ctx.timezone || 'Europe/Moscow')})` : ''}`, output: { url: r.url, id: String(r.id) }, sources: [] };
      },
    },
  ];
  return tools;
}
