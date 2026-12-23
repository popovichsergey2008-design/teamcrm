import { useState } from 'react';
import { en } from '../lib/locale';
import { Icon } from './Icon';
import { stampLabel } from '../lib/chat-text';
import type { SessionInfo } from '../lib/api';
import { describeUserAgent } from '../platform/browser';

/** «Pixel 7 · Android · оболочка 1.0 (1)» или «Chrome 141 · 10.0.0.1»: человек должен узнать своё устройство. */
export function sessionLabel(s: SessionInfo): string {
  if (s.device) {
    const os = s.device.platform === 'ios' ? 'iPhone' : s.device.platform === 'android' ? 'Android' : 'веб';
    return [s.device.model ?? os, s.device.nativeVersion ? `приложение ${s.device.nativeVersion}` : os].join(' · ');
  }
  return [s.userAgent ? describeUserAgent(s.userAgent) : 'устройство', s.ip ?? ''].filter(Boolean).join(' · ');
}

/**
 * Список сессий с кнопкой выхода — свой в профиле и сотрудника у руководства (ТЗ-9).
 * Один вид на оба места: «устройство» выглядит одинаково, где бы его ни отзывали.
 */
export function SessionsList({ sessions, onRevoke, busy }: {
  sessions: SessionInfo[];
  onRevoke: (id: string) => void;
  busy?: boolean;
}) {
  const [all, setAll] = useState(false);
  if (!sessions.length) return <p className="dim">Активных сессий нет.</p>;
  /*
    #5431 п. 13: одинаковые сессии (то же устройство и та же минута) — одной строкой; сначала
    пять последних, остальное — по «Показать все».
  */
  const seen = new Set<string>();
  const uniq = sessions.filter((s) => {
    if (s.current) return true;
    const key = `${sessionLabel(s)}|${String(s.lastUsedAt ?? s.createdAt).slice(0, 16)}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const shown = all ? uniq : uniq.slice(0, 5);
  return (
    <div className="sessions-list">
      {shown.map((s) => (
        <div key={s.id} className="team-row team-head sessions-row">
          <span className="sessions-main">
            <Icon name={s.device ? 'phone' : 'building'} size={14} />
            <span>
              {s.current && <span className="ui-badge ui-badge-neutral pnl-good">текущая</span>} {sessionLabel(s)}
              <span className="dim sessions-when"> · {stampLabel(s.lastUsedAt ?? s.createdAt)}</span>
            </span>
          </span>
          {!s.current && (
            <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy} onClick={() => onRevoke(s.id)} title="Завершить сессию — сразу, не через 15 минут">
              {en('Выйти', 'Log out')}
            </button>
          )}
        </div>
      ))}
      {uniq.length > 5 && (
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setAll((v) => !v)}>
          {all ? 'Свернуть' : `Показать все (${uniq.length})`}
        </button>
      )}
    </div>
  );
}