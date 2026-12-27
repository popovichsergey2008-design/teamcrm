import './stickers.css';

/** За сколько минут до срока напомнить; 0 — в срок (#5661). */
export const LEADS: { v: number; label: string }[] = [
  { v: 30, label: 'за 30 мин' }, { v: 15, label: 'за 15 мин' }, { v: 5, label: 'за 5 мин' }, { v: 0, label: 'в срок' },
];
export const LEADS_ALL = LEADS.map((l) => l.v);

/** Время стикера и за сколько напомнить — одинаково в новом стикере и при изменении готового. */
export function RemindPick({ time, onTime, remind, onRemind }: {
  time: string | null; onTime: (t: string | null) => void; remind: number[]; onRemind: (v: number[]) => void;
}) {
  return (
    <div className="qs-remind">
      <label className="qs-timepick">
        <span>Время</span>
        <input type="time" value={time ?? ''} onChange={(e) => onTime(e.target.value || null)} aria-label="Время стикера" />
        {time && <button type="button" className="st-link" onClick={() => onTime(null)}>убрать</button>}
      </label>
      {time ? (
        <div className="qs-row" role="group" aria-label="За сколько напомнить">
          <span className="qs-lbl">Напомнить</span>
          {LEADS.map((l) => {
            const on = remind.includes(l.v);
            return (
              <button key={l.v} type="button" className={`qs-chip${on ? ' is-on' : ''}`} aria-pressed={on}
                onClick={() => onRemind(LEADS_ALL.filter((x) => (x === l.v ? !on : remind.includes(x))))}>{l.label}</button>
            );
          })}
          {!remind.length && <span className="qs-lbl">напоминаний не будет</span>}
        </div>
      ) : <span className="qs-lbl">Без времени напомню в 9:00 и в 12:00</span>}
    </div>
  );
}
