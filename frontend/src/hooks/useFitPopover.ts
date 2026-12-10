import { useLayoutEffect, useRef } from 'react';
import { shiftInside } from '../lib/popover';

const EDGE = 8;
const MIN_HEIGHT = 160;

/**
 * Окошко, прижатое к кнопке правым краем (`right: 0`), не уходит за край раздела (#5206).
 *
 * Со счётчиком «Фильтры 1» ряд кнопок доски шире, и «Фильтры» переносятся на вторую
 * строку, к левому краю. Окно раскрывалось влево — под боковое меню, и снять фильтр было
 * нельзя. Считаем после каждой отрисовки, а не только при открытии: ряд переносится и при
 * открытом окне, как только выбран первый фильтр.
 */
export function useFitPopover<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T | null>(null);

  const fit = () => {
    const el = ref.current;
    if (!el) return;
    const area = el.closest('.app-main')?.getBoundingClientRect();
    el.style.right = '0px';
    const box = el.getBoundingClientRect();
    const shift = shiftInside(box.left, box.right, (area?.left ?? 0) + EDGE, (area?.right ?? window.innerWidth) - EDGE);
    if (shift) el.style.right = `${-shift}px`;
    // Не помещается вниз — прокручивается само окно, а не прячет нижние кнопки.
    el.style.maxHeight = `${Math.max(MIN_HEIGHT, (area?.bottom ?? window.innerHeight) - box.top - EDGE)}px`;
    el.style.overflowY = 'auto';
  };

  useLayoutEffect(() => { if (open) fit(); });
  useLayoutEffect(() => {
    if (!open) return undefined;
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);

  return ref;
}
