import { useEffect } from 'react';
import './voice-orb.css';

/** #1233: голосовой поиск — волна по центру экрана и «Слушаю вас…». Замолчали, Enter или «Готово» — ищем. */
export function VoiceOrb({ transcribing, quiet, onDone, onCancel }: { transcribing: boolean; quiet?: boolean; onDone: () => void; onCancel: () => void }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); return; }
      if ((e.target as HTMLElement | null)?.closest?.('.vorb button')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onDone(); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [onDone, onCancel]);
  return (
    <div className="vorb" role="dialog" aria-modal="true" aria-label="Поиск голосом" onMouseDown={(e) => e.stopPropagation()}>
      <div className={`vorb-wave${transcribing || quiet ? ' still' : ''}`} aria-hidden="true"><i /><i /><i /><i /><i /></div>
      <div className="vorb-text" role="status">{transcribing ? 'Распознаю…' : quiet ? 'Не слышу вас — проверьте микрофон' : 'Слушаю вас…'}</div>
      <div className="vorb-hint">Скажите, что найти: «найди задачу про сайт»</div>
      <div className="vorb-actions">
        <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={transcribing} onClick={onDone}>Готово</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}
