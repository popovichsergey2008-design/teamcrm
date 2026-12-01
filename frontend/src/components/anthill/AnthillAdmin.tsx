import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { api, ApiError } from '../../lib/api';
import type { AnthillAdmin as Settings, AnthillGroup, AnthillMode, AnthillUsage } from '../../lib/api';
import { Select } from '../ui/select';
import { useAuth } from '../../state/auth';
import { stampLabel } from '../../lib/chat-text';

const ROLES: { code: string; label: string }[] = [
  { code: 'owner', label: 'владелец' },
  { code: 'manager', label: 'руководитель' },
  { code: 'member', label: 'сотрудник' },
];

const LIMITS: { key: keyof Settings['limits']; label: string; hint: string }[] = [
  { key: 'requestsPerDay', label: 'Вопросов в сутки на человека', hint: 'дальше агент честно скажет, что лимит исчерпан' },
  { key: 'deepPerDay', label: 'Глубоких разборов в сутки', hint: 'разбор идёт дольше обычного ответа; 0 — выключить' },
  { key: 'maxScheduled', label: 'Регулярных задач на человека', hint: 'их выполняет сервер по расписанию' },
  { key: 'maxSkills', label: 'Навыков на человека', hint: 'свои сценарии работы' },
  { key: 'contextMessages', label: 'Сообщений разговора в подсказке', hint: 'сколько прошлых сообщений бот учитывает в ответе' },
];

/** Действия бота по-человечески — для метрик качества. */
const TOOL_LABEL: Record<string, string> = {
  create_task: 'Создать задачу', update_task: 'Изменить задачу', add_comment: 'Написать в задачу', send_message: 'Сообщение в чат',
  create_reminder: 'Напоминание', create_scheduled_task: 'Регулярная задача', create_skill: 'Навык', remember: 'Запомнить',
  create_document: 'Документ', create_event: 'Встреча', move_event: 'Перенос встречи', cancel_event: 'Отмена встречи',
  mail_draft: 'Черновик письма', mail_send: 'Отправка письма',
  // #5117 п. 5: техническое имя «create_sticker» видел заказчик
  create_sticker: 'Создать стикер', move_task: 'Перенести задачу', assign_task: 'Сменить исполнителя', set_deadline: 'Поставить срок',
  close_task: 'Закрыть задачу', create_meeting: 'Созвон', search: 'Поиск', open_page: 'Открыть раздел',
};
/** Инструмент без подписи — хотя бы без подчёркиваний. */
const toolLabel = (tool: string) => TOOL_LABEL[tool] ?? tool.replace(/_/g, ' ');
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** «2026-12-01» → «1 декабря» (#5117 п. 5). */
const dayLabel = (day: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : day;
};
const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
const COMPLAINT: Record<string, string> = {
  inaccurate: 'неточно', not_found: 'не нашёл', invented: 'придумал', wrong_context: 'не тот контекст', wording: 'формулировка',
  wrong_person: 'не тот человек', wrong_time: 'не то время', wrong_tone: 'не тот тон', wrong_document: 'не тот документ',
  should_not: 'не надо было выполнять', other: 'другое',
};

/** Группы действий для автономности (ТЗ-18, §4). */
const GROUPS: { key: AnthillGroup; label: string; hint: string; self?: boolean }[] = [
  { key: 'self', label: 'Для себя', hint: 'напоминание себе, память, регулярные задачи, навыки', self: true },
  { key: 'tasks', label: 'Задачи', hint: 'создать задачу, перенести срок, сменить исполнителя' },
  { key: 'messages', label: 'Сообщения', hint: 'написать в чат или в обсуждение задачи' },
  { key: 'calendar', label: 'Календарь', hint: 'поставить встречу' },
  { key: 'documents', label: 'Документы', hint: 'собрать файл и приложить его' },
  { key: 'mail', label: 'Почта', hint: 'черновик ответа — в «Черновики» вашего ящика; отправка — всегда с подтверждением' },
];

/**
 * «Сам» есть у каждой группы, но для того, что задевает других (сообщение коллеге,
 * задача на другого, встреча с участниками), сервер всё равно спросит: это правило,
 * а не настройка.
 */
const MODES: { value: AnthillMode; label: string }[] = [
  { value: 'auto', label: 'Сам, с отменой' },
  { value: 'confirm', label: 'С подтверждением' },
  { value: 'suggest', label: 'Только предлагает' },
  { value: 'off', label: 'Выключено' },
];

/**
 * Администрирование агента (ТЗ-6, разд. 52–53).
 *
 * Здесь решают не «как красивее», а «что агенту вообще позволено»: кому он
 * доступен, может ли он писать в CRM, читать файлы и ходить в интернет, и сколько
 * это стоит в сутки. Поэтому рядом с выключателями — расход и последние сбои: без
 * них лимиты назначаются наугад.
 *
 * Смотрит руководство, меняет владелец.
 */
export function AnthillAdmin() {
  const { user } = useAuth();
  const canEdit = user?.role === 'owner';
  const [s, setS] = useState<Settings | null>(null);
  const [usage, setUsage] = useState<AnthillUsage | null>(null);
  const [key, setKey] = useState('');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(() => {
    api.anthillAdmin().then(setS).catch((e) => setErr(e instanceof ApiError ? e.message : 'Не удалось прочитать настройки'));
    api.anthillUsage().then(setUsage).catch(() => undefined);
  }, []);
  useEffect(() => load(), [load]);

  const save = async (patch: Parameters<typeof api.anthillSaveAdmin>[0]) => {
    setErr(''); setSaved(false);
    try {
      setS(await api.anthillSaveAdmin(patch));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось сохранить'); }
  };

  if (!s) return <div className="anthill-pane"><div className="dim">{err || 'Читаю настройки…'}</div></div>;

  const toggle = (label: string, hint: string, value: boolean, onChange: (v: boolean) => void) => (
    <label className="anthill-adm-row">
      <input type="checkbox" checked={value} disabled={!canEdit} onChange={(e) => onChange(e.target.checked)} />
      <span className="anthill-adm-text">
        <span>{label}</span>
        <span className="dim">{hint}</span>
      </span>
    </label>
  );

  return (
    <div className="anthill-pane">
      {/* #5061: кто и где может поменять — по имени, а не «владелец» вообще */}
      {!canEdit && (
        <div className="dim">
          Только просмотр — у вас роль «{user?.role === 'manager' ? 'руководитель' : 'сотрудник'}». Меняет владелец организации
          {s.owners?.length ? <> — <b>{s.owners.join(', ')}</b></> : null}: здесь же, «⋯ → Настройки бота → Права и лимиты».
        </div>
      )}
      {err && <div className="error-text">{err}</div>}
      {saved && <div className="dim"><Icon name="check" size={12} /> Сохранено</div>}

      <div className="anthill-group">
        <div className="anthill-group-head">Что агенту позволено</div>
        <div className="anthill-card">
          {toggle('QEVO-бот включён', 'выключенный отвечает понятной фразой, а не молчанием', s.enabled, (v) => void save({ enabled: v }))}
          {toggle('Может менять задачи и данные', 'создавать задачи, переносить сроки, писать сообщения — всегда с подтверждением человека', s.actionsAllowed, (v) => void save({ actionsAllowed: v }))}
          {/* #5117 п. 6: чтение вложений ещё не сделано — обещания «читает PDF, docx…» в подписи нет */}
          {toggle('Может собирать документы', 'готовит файлы по вашей просьбе: отчёт, письмо, ТЗ. Чтение вложений задач и чатов — в работе', s.filesAllowed, (v) => void save({ filesAllowed: v }))}
          {toggle('Может ходить в интернет', 'поиск и чтение сайтов — только в тарифе «Расширенный» (Настройки → Тариф и ИИ); выключите, чтобы бот отвечал только по данным QEVO', s.webSearch, (v) => void save({ webSearch: v }))}
        </div>
      </div>

      {s.actionsAllowed && s.autonomy && (
        <div className="anthill-group">
          <div className="anthill-group-head">Как бот действует</div>
          <div className="anthill-card">
            <div className="dim">
              То, что задевает других — сообщение коллеге, задачу на другого, встречу с участниками, —
              бот выполняет только после подтверждения, даже если выбрано «Сам».
            </div>
            {GROUPS.map((g) => (
              <div key={g.key} className="anthill-adm-day">
                <span className="anthill-adm-text">
                  <span>{g.label}</span>
                  <span className="dim">{g.hint}</span>
                </span>
                <Select
                  ariaLabel={`Как бот действует: ${g.label}`}
                  size="sm"
                  disabled={!canEdit}
                  value={s.autonomy[g.key]}
                  onValueChange={(v) => { void save({ autonomy: { ...s.autonomy, [g.key]: v as AnthillMode } }); }}
                  options={MODES}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {s.webSearch && (
        <div className="anthill-group">
          <div className="anthill-group-head">Свой ключ поиска (необязательно)</div>
          <div className="anthill-card">
            <div className="dim">
              Без своего ключа поиск идёт по интернет-лимиту тарифа.
              {s.hasWebSearchKey ? ' Задан свой ключ: поиск идёт за ваш счёт и лимит тарифа не расходует.' : ' Свой ключ — поиск без лимита тарифа, за ваш счёт.'}
            </div>
            {canEdit && (
              <div className="anthill-form-acts">
                <input
                  className="input"
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={s.hasWebSearchKey ? 'новый ключ (оставьте пустым — не менять)' : 'ключ поиска'}
                  aria-label="Ключ поиска"
                />
                <button className="ui-btn ui-btn-primary ui-btn-sm" disabled={!key.trim()} onClick={() => { void save({ webSearchKey: key.trim() }).then(() => setKey('')); }}>Сохранить ключ</button>
                {s.hasWebSearchKey && (
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => { void save({ webSearchKey: '' }); }}>Убрать</button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="anthill-group">
        <div className="anthill-group-head">Кому доступен</div>
        <div className="anthill-card anthill-adm-roles">
          {ROLES.map((r) => (
            <label key={r.code} className="anthill-ctx">
              <input
                type="checkbox"
                checked={s.allowedRoles.includes(r.code)}
                disabled={!canEdit}
                onChange={(e) => {
                  const next = e.target.checked
                    ? [...s.allowedRoles, r.code]
                    : s.allowedRoles.filter((x) => x !== r.code);
                  void save({ allowedRoles: next });
                }}
              />
              {r.label}
            </label>
          ))}
        </div>
      </div>

      <div className="anthill-group">
        <div className="anthill-group-head">Лимиты</div>
        <div className="anthill-card">
          {LIMITS.map((l) => (
            <label key={l.key} className="anthill-adm-row">
              <input
                className="input anthill-adm-num"
                type="number"
                min={0}
                defaultValue={s.limits[l.key]}
                disabled={!canEdit}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v !== s.limits[l.key]) void save({ limits: { ...s.limits, [l.key]: v } });
                }}
              />
              <span className="anthill-adm-text">
                <span>{l.label}</span>
                <span className="dim">{l.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {usage && usage.quality.length > 0 && (
        <div className="anthill-group">
          <div className="anthill-group-head">Как бот действует — за две недели</div>
          <div className="anthill-card">
            {usage.quality.map((q) => {
              const decided = q.done + q.rejected;
              const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
              return (
                <div key={q.tool} className="anthill-adm-day">
                  <span>{toolLabel(q.tool)}</span>
                  <span className="dim">
                    {q.total} · подтверждено {pct(q.done, decided)} · правили {pct(q.edited, q.total)}
                    {q.auto ? ` · сам ${q.auto}` : ''}{q.failed ? ` · сбоев ${q.failed}` : ''}{q.undone ? ` · отменено ${q.undone}` : ''}
                    {q.thinkSec !== null ? ` · решали ~${q.thinkSec < 90 ? `${q.thinkSec} с` : `${Math.round(q.thinkSec / 60)} мин`}` : ''}
                  </span>
                </div>
              );
            })}
            {usage.complaints.length > 0 && (
              <div className="dim">
                Жалобы: {usage.complaints.map((c) => `${COMPLAINT[c.reason] ?? c.reason} — ${c.count}`).join(', ')}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="anthill-group">
        <div className="anthill-group-head">Обращения за две недели</div>
        <div className="anthill-card">
          {usage && usage.days.length === 0 && <div className="dim">Агентом пока не пользовались.</div>}
          {usage?.days.map((d) => (
            <div key={d.day} className="anthill-adm-day">
              <span>{dayLabel(d.day)}</span>
              <span className="dim">{d.requests} {plural(d.requests, 'обращение', 'обращения', 'обращений')}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="anthill-group">
        <div className="anthill-group-head">Последние сбои</div>
        <div className="anthill-card">
          {(!usage || usage.errors.length === 0) && <div className="dim">Сбоев нет.</div>}
          {usage?.errors.map((e) => (
            <div key={`${e.kind}-${e.id}`} className="anthill-adm-err">
              <span className="ui-badge ui-badge-neutral">{e.kind === 'task' ? 'регулярная задача' : 'действие'}</span>
              <span className="anthill-mem-title">{e.title}</span>
              <span className="dim">{e.who ?? '—'} · {e.at ? stampLabel(e.at) : ''}</span>
              <div className="error-text">{e.text}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
