import { useState } from 'react';
import { pc, PcError } from './api';

export interface RepeatMatch {
  tenantId: string; name: string; trialEndsAt: string;
  reasons: { code: string; strong: boolean; count?: number }[];
}
export type Repeats = Record<string, RepeatMatch[]>;

const LABEL: Record<string, (n?: number) => string> = {
  phone: () => 'тот же телефон или WhatsApp', telegram: () => 'тот же Telegram', browser: () => 'тот же браузер или устройство',
  email: () => 'та же почта, записана иначе или так же', name: () => 'похожее название',
  site: (n) => `тот же сайт в проектах: ${n}`, colleagues: (n) => `те же коллеги: ${n}`, tasks: (n) => `одинаковых названий задач: ${n}`,
};
const day = (d: string) => new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

/** #5687: отметка у пространства; по нажатию — с чем совпало и что именно. Решает владелец. */
export function RepeatMark({ list, onOpen, open }: { list?: RepeatMatch[]; open?: boolean; onOpen?: () => void }) {
  if (!list?.length) return null;
  return (
    <button type="button" className="pc-tag" style={{ cursor: onOpen ? 'pointer' : 'default', color: 'var(--bad)', border: 0, font: 'inherit', fontSize: 12 }}
      aria-expanded={open} onClick={onOpen}>Возможно, повторный пробный</button>
  );
}

export function RepeatDetails({ tenantId, list, canManage, reload }: { tenantId: string; list: RepeatMatch[]; canManage: boolean; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const other = async (m: RepeatMatch) => {
    setBusy(m.tenantId);
    try { await pc('POST', `/pc/owner/tenants/${tenantId}/repeat/${m.tenantId}/dismiss`); reload(); }
    catch (e) { alert(e instanceof PcError ? e.message : 'Не получилось'); } finally { setBusy(null); }
  };
  return (
    <div style={{ marginBottom: 12 }}>
      <b>Возможно, повторный пробный</b>
      <table className="pc-table">
        <thead><tr><th>Прежнее пространство</th><th>Пробный</th><th>Что совпало</th><th /></tr></thead>
        <tbody>{list.map((m) => (
          <tr key={m.tenantId}>
            <td>{m.name} <span className="dim">#{m.tenantId}</span></td>
            <td>{new Date(m.trialEndsAt) > new Date() ? 'до' : 'закончился'} {day(m.trialEndsAt)}</td>
            <td>{m.reasons.map((r) => (LABEL[r.code] ?? (() => r.code))(r.count)).join(', ')}</td>
            <td>{canManage && <button type="button" className="pc-btn pc-btn-ghost" disabled={busy === m.tenantId} onClick={() => void other(m)}>Это другой человек</button>}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}
