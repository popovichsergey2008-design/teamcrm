import { AsyncLocalStorage } from 'async_hooks';

/**
 * #5618: проверки из «Обучения агента» идут теми же путями, что и ответы людям. Метка едет
 * вместе с запросом: по ней расход пишется отдельно и действует дневной предел.
 */
const store = new AsyncLocalStorage<true>();
export const asCheck = <T>(fn: () => Promise<T>): Promise<T> => store.run(true, fn);
export const inCheck = (): boolean => store.getStore() === true;
