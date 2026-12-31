import { platform } from '../platform';
import type { MobileConfig } from './mobile-config';

/** Приложение из магазина обновляет только магазин (#5663): файл с сайта ему не предлагаем. */
export const STORES: Record<string, { title: string; url: string }> = {
  rustore: { title: 'RuStore', url: 'https://www.rustore.ru/catalog/app/one.qevo.app' },
  google: { title: 'Google Play', url: 'https://play.google.com/store/apps/details?id=one.qevo.app' },
};

export async function withStore(c: MobileConfig): Promise<MobileConfig> {
  const store = await platform.appUpdate.store();
  return store && c.android ? { ...c, android: { ...c.android, store } } : c;
}
