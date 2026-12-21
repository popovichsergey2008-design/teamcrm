import { useMemo, useState } from 'react';
import { Icon } from './Icon';
import { browserTimezone, listTimezones, RU_POPULAR } from '../lib/timezones';
import { isRuBuild } from '../lib/region';

/**
 * #5431 п. 2: выбор часового пояса — с поиском по городу, «Определить автоматически» сверху и
 * популярными поясами России и СНГ; строки по 44 px, удобно пальцем. Значение — IANA-пояс.
 */
export function TimezonePicker({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  // #5431 п. 2: в RU сверху популярные пояса России и СНГ, дальше — все по смещению
  const zones = useMemo(() => {
    const all = listTimezones();
    if (!isRuBuild()) return all;
    const top = RU_POPULAR.map((id) => all.find((z) => z.id === id)).filter((z): z is NonNullable<typeof z> => !!z);
    return [...top, ...all.filter((z) => !RU_POPULAR.includes(z.id))];
  }, []);
  const current = zones.find((z) => z.id === value);
  const device = browserTimezone();
  const deviceLabel = zones.find((z) => z.id === device)?.label ?? device;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase().replace(/ё/g, 'е');
    if (!s) return zones;
    return zones.filter((z) => `${z.label} ${z.id}`.toLowerCase().replace(/ё/g, 'е').replace(/_/g, ' ').includes(s));
  }, [q, zones]);
  const popularCount = isRuBuild() ? zones.filter((z) => RU_POPULAR.includes(z.id)).length : 8;
  const pick = (tz: string) => { onChange(tz); setOpen(false); setQ(''); };
  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '0 12px', width: '100%', textAlign: 'left', background: 'none', border: 0, borderBottom: '1px solid var(--border)', color: 'var(--text)', font: 'inherit', cursor: 'pointer' };
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" className="input" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 44, width: '100%', textAlign: 'left', cursor: 'pointer' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{current?.label ?? (value || 'Не выбран')}</span>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={15} />
      </button>
      {open && (
        <div role="listbox" aria-label="Часовой пояс" style={{ marginTop: 6, border: '1px solid var(--border-2)', borderRadius: 10, background: 'var(--bg-elev)', overflow: 'hidden' }}>
          <div style={{ padding: 8, borderBottom: '1px solid var(--border)' }}>
            <input className="input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по городу" aria-label="Поиск по городу" style={{ width: '100%', minHeight: 40 }} />
          </div>
          {!q && (
            <button type="button" style={{ ...row, color: 'var(--accent)', fontWeight: 600 }} onClick={() => pick(device)}>
              <Icon name="refresh" size={14} /> Определить автоматически — {deviceLabel}
            </button>
          )}
          <div style={{ maxHeight: 320, overflowY: 'auto' }}>
            {shown.map((z, i) => (
              <button key={z.id} type="button" role="option" aria-selected={z.id === value} onClick={() => pick(z.id)}
                style={{ ...row, fontWeight: z.id === value ? 600 : 400, ...(!q && i === popularCount - 1 ? { borderBottom: '2px solid var(--border-2)' } : {}) }}>
                {z.id === value && <Icon name="check" size={14} />}{z.label}
              </button>
            ))}
            {!shown.length && <div className="dim" style={{ padding: 12 }}>Ничего не нашлось — попробуйте другой город</div>}
          </div>
        </div>
      )}
    </div>
  );
}
