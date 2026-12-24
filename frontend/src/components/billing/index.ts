import { lazyComponent } from '../../lib/lazy';

/** Цена места (#5595) — отдельным куском: окно приглашения едет на первый экран, а цена нужна только в нём. */
export const SeatCost = lazyComponent(() => import('./SeatCost').then((m) => m.default));
