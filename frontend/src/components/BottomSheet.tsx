import { ReactNode, SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../hooks/useEscape';
import { overlayProps } from '../lib/overlay';

/** События листа остаются в листе: React поднимает их к карточке и через портал. */
const stay = (e: SyntheticEvent) => e.stopPropagation();

/**
 * Нижний лист (ТЗ-9, волна 5): быстрые действия на телефоне.
 *
 * Меню на компьютере выпадает у курсора; на телефоне курсора нет, а большой палец
 * внизу. Лист выезжает снизу, действия — крупными строками, закрывается щелчком мимо,
 * свайпом не заморачиваемся: Esc и подложка покрывают всё. На широком экране тот же
 * лист стоит по центру как обычное окно — одна разметка на обе раскладки.
 */
export function BottomSheet({ title, onClose, children }: { title?: string; onClose: () => void; children: ReactNode }) {
  useEscape(onClose);
  const overlay = overlayProps(onClose);
  /*
    #5597: лист — в самом конце страницы, а не внутри карточки доски. Внутри он лежал в слое
    колонки: нажатие на «Готово» доставалось задаче под ним, а нижнее меню закрывало последние строки.
  */
  return createPortal(
    // Щелчки листа не всплывают к карточке, из которой он открыт: иначе закрытие листа открывало бы задачу.
    <div
      className="sheet-overlay"
      onPointerDown={stay} onPointerUp={stay} onTouchStart={stay} onTouchMove={stay} onTouchEnd={stay} onDragStart={stay}
      onMouseDown={(e) => { overlay.onMouseDown(e); e.stopPropagation(); }}
      onClick={(e) => { overlay.onClick(e); e.stopPropagation(); }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title ?? 'Действия'} onClick={(e) => e.stopPropagation()}>
        <span className="sheet-grip" aria-hidden="true" />
        {title && <div className="sheet-title">{title}</div>}
        {/* строк больше, чем помещается, — список листается, заголовок на месте */}
        <div style={{ overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0 }}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Строка действия в листе: значок, подпись, крупная цель под палец. */
export function SheetAction({ icon, label, hint, danger, onClick }: {
  icon?: ReactNode; label: string; hint?: string; danger?: boolean; onClick: () => void;
}) {
  return (
    <button className={`sheet-action${danger ? ' sheet-danger' : ''}`} onClick={onClick}>
      {icon && <span className="sheet-action-icon">{icon}</span>}
      <span className="sheet-action-text">
        <span>{label}</span>
        {hint && <span className="dim sheet-action-hint">{hint}</span>}
      </span>
    </button>
  );
}