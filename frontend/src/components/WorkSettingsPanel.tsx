import { tzHuman } from '../lib/timezones';
import { useAuth } from '../state/auth';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icon';
import { DatePicker } from './DatePicker';
import { api, ApiError } from '../lib/api';
import { useEscape } from '../hooks/useEscape';
import { humanDate, mergeHolidays, ruHolidays, usHolidays, WEEK_DAYS } from '../lib/holidays';
import { isRuBuild } from '../lib/region';

const RU = isRuBuild();
import { overlayProps } from '../lib/overlay';
import { DateInput } from './DateInput';

/**
 * Рабочее время компании: часы, выходные и праздники.
 *
 * До этого экрана настройки правились только через API, а зависит от них уже многое:
 * приглушённые часы в сетке календаря, подсказка занятости и — главное — тихие часы
 * ассистента. Пока их нельзя было изменить, «не писать людям вне рабочего дня»
 * означало «не писать вне 9:00–18:00», кто бы и как ни работал.
 *
 * Правит владелец, видят все: по этим часам людям приходят напоминания, и знать их
 * человек вправе.
 */

interface Work {
  workStart: string;
  workEnd: string;
  weekendDays: number[];
  holidays: string[];
  /** ТЗ-30: сколько часов на доработку после возврата с проверки, если срок уже прошёл */
  fixWindowHours?: number;
}

const DEFAULT_WORK: Work = { workStart: '09:00', workEnd: '18:00', weekendDays: [0, 6], holidays: [], fixWindowHours: 24 };

export function WorkSettingsPanel({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  useEscape(onClose);
  const myTz = useAuth().user?.timezone ?? null;
  const [work, setWork] = useState<Work | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const [newHoliday, setNewHoliday] = useState('');

  useEffect(() => {
    api.calendarWork()
      .then((w) => setWork({ ...DEFAULT_WORK, ...w }))
      .catch(() => setErr('Не удалось загрузить рабочее время'));
  }, []);

  const year = useMemo(() => new Date().getFullYear(), []);

  const save = async (next: Work) => {
    setWork(next);
    if (!canManage) return;
    setSaving(true);
    setErr('');
    setOk(false);
    try {
      const saved = await api.saveCalendarWork(next);
      setWork({ ...DEFAULT_WORK, ...saved });
      setOk(true);
      // «Сохранено» гаснет само: постоянная зелёная плашка перестаёт что-либо значить
      setTimeout(() => setOk(false), 2000);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось сохранить');
      api.calendarWork().then((w) => setWork({ ...DEFAULT_WORK, ...w })).catch(() => undefined);
    } finally {
      setSaving(false);
    }
  };

  if (!work) {
    return (
      <div className="drawer-overlay" {...overlayProps(onClose)}>
        <aside className="drawer" onClick={(e) => e.stopPropagation()}>
          <div className="drawer-head">
            <h3><Icon name="clock" size={18} /> Рабочее время</h3>
            <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose} title="Закрыть"><Icon name="close" /></button>
          </div>
          {err ? <div className="error-text">{err}</div> : <div className="dim">Загружаю…</div>}
        </aside>
      </div>
    );
  }

  const toggleDay = (day: number) => {
    const weekendDays = work.weekendDays.includes(day)
      ? work.weekendDays.filter((d) => d !== day)
      : [...work.weekendDays, day].sort();
    save({ ...work, weekendDays });
  };

  const addHoliday = (date: string) => {
    if (!date) return;
    setNewHoliday('');
    if (work.holidays.includes(date)) return;
    save({ ...work, holidays: mergeHolidays(work.holidays, [date]) });
  };

  const addYear = (y: number) => {
    save({ ...work, holidays: mergeHolidays(work.holidays, (RU ? ruHolidays(y) : usHolidays(y)).map((h) => h.date)) });
  };

  return (
    <div className="drawer-overlay" {...overlayProps(onClose)}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3><Icon name="clock" size={18} /> Рабочее время</h3>
          <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose} title="Закрыть"><Icon name="close" /></button>
        </div>

        <div className="dim gate-panel-hint">
          По этим часам календарь приглушает нерабочее время, а ИИ-агент молчит: напоминания
          не приходят ночью, в выходной и в праздник. Часы считаются по поясу каждого человека из его профиля{myTz ? ` — у вас ${tzHuman(myTz)}` : ''}.
        </div>

        {err && <div className="error-text">{err}</div>}
        {ok && <div className="dim work-saved"><Icon name="check" size={13} /> Сохранено</div>}

        <div className="drawer-section-title">Рабочий день</div>
        {!canManage && <div className="dim" style={{ fontSize: 13, marginBottom: 6 }}>Меняет владелец пространства</div>}
        <div className="work-hours">
          <label>
            <span className="dim">с</span>
            <DateInput
              className="input"
              type="time"
              value={work.workStart}
              disabled={!canManage || saving}
              onChange={(e) => setWork({ ...work, workStart: e.target.value })}
              onBlur={() => work.workStart < work.workEnd
                ? save(work)
                : setErr('Начало рабочего дня должно быть раньше конца')}
            />
          </label>
          <label>
            <span className="dim">до</span>
            <DateInput
              className="input"
              type="time"
              value={work.workEnd}
              disabled={!canManage || saving}
              onChange={(e) => setWork({ ...work, workEnd: e.target.value })}
              onBlur={() => work.workStart < work.workEnd
                ? save(work)
                : setErr('Начало рабочего дня должно быть раньше конца')}
            />
          </label>
        </div>

        <div className="drawer-section-title">Доработка после проверки</div>
        <label className="work-hours">
          <input
            className="input"
            type="number"
            min={1}
            max={240}
            value={work.fixWindowHours ?? 24}
            disabled={!canManage || saving}
            onChange={(e) => setWork({ ...work, fixWindowHours: Number(e.target.value) })}
            onBlur={() => save(work)}
            aria-label="Часов на доработку"
          />
          <span className="dim">часов</span>
        </label>
        <div className="dim gate-panel-hint">
          Если задачу вернули с проверки, когда её срок уже прошёл, у исполнителя есть столько
          часов на доработку — старый срок не превращается сразу в многодневную просрочку.
          Время на проверке исполнителю не засчитывается.
        </div>

        <div className="drawer-section-title">Выходные дни</div>
        {/* #5431 п. 17: почему кнопки неактивны */}
        {!canManage && <div className="dim" style={{ fontSize: 13, marginBottom: 6 }}>Меняет владелец пространства</div>}
        <div className="chip-row">
          {WEEK_DAYS.map((d) => (
            <button
              key={d.value}
              className={`group-chip${work.weekendDays.includes(d.value) ? ' group-chip-on' : ''}`}
              disabled={!canManage || saving}
              onClick={() => toggleDay(d.value)}
              title={work.weekendDays.includes(d.value) ? 'Сделать рабочим' : 'Сделать выходным'}
            >
              {d.short}
            </button>
          ))}
        </div>
        <div className="dim gate-panel-hint">
          Выходной не запрещает ставить встречи — в сетке он приглушён, а ИИ-агент в такой
          день молчит. Люди работают и в субботу, когда горит.
        </div>

        <div className="drawer-section-title">Праздники</div>
        {canManage && (
          <div className="work-holiday-add">
            <DatePicker value={newHoliday} onChange={addHoliday} placeholder="добавить день" disabled={saving} />
            {/* #5259 п. 3: праздники РФ (ст. 112 ТК) — только в российской версии */}
            {RU && (
              <>
                <button className="ui-btn ui-btn-outline ui-btn-sm" disabled={saving} onClick={() => addYear(year)}>
                  Нерабочие дни {year}
                </button>
                <button className="ui-btn ui-btn-outline ui-btn-sm" disabled={saving} onClick={() => addYear(year + 1)}>
                  Нерабочие дни {year + 1}
                </button>
              </>
            )}
            {/* #5517 п. 9: праздники США — списком на год */}
            {!RU && [year, year + 1].map((y) => (
              <button key={y} className="ui-btn ui-btn-outline ui-btn-sm" disabled={saving} onClick={() => addYear(y)}>Add US holidays {y}</button>
            ))}
          </div>
        )}
        {RU && (
          <div className="dim gate-panel-hint">
            Кнопки подставляют даты из статьи 112 ТК. Переносы правительство утверждает каждый год
            отдельно — перенесённые дни добавьте вручную.
          </div>
        )}

        {work.holidays.length === 0 && <div className="dim">Праздники не заданы.</div>}
        <div className="chip-row">
          {work.holidays.map((date) => (
            <button
              key={date}
              className="member-chip"
              disabled={!canManage || saving}
              onClick={() => save({ ...work, holidays: work.holidays.filter((d) => d !== date) })}
              title={canManage ? 'Убрать из праздников' : undefined}
            >
              {humanDate(date)} {canManage && <Icon name="close" size={11} />}
            </button>
          ))}
        </div>

        {!canManage && (
          <div className="dim gate-panel-hint">Рабочее время задаёт владелец компании.</div>
        )}
      </aside>
    </div>
  );
}
