// i18n: keep
import { KB_FIXES_5608 } from './platform-kb-fixes-5608';

/**
 * Правки фактов в «Базе знаний для всех», которые выходят вместе с версией приложения.
 *
 * #5538: в «QEVO-бот: вопросы и ответы» бот обещал клиентам запись в реестре российского ПО и
 * сертификаты — ни то ни другое не подтверждено. Меняем только эти фразы слово в слово: если
 * текст с тех пор переписали в «Обучении агента», правка его не касается.
 */
export interface KbFix { slug: string; note: string; replace: [string, string][]; addAfter?: { line: RegExp; rows: string[]; unless: string } }

export const KB_FIXES: KbFix[] = [{
  slug: 'qevobot_qa',
  note: '#5538: убраны реестр российского ПО и сертификаты, добавлен честный ответ на эти вопросы',
  replace: [
    [' QEVO внесён в реестр российского ПО и имеет сертификаты, данные шифруются', ' Данные шифруются'],
    [' Реестр российского ПО и сертификаты;', ''],
  ],
  addAfter: {
    line: /^\| *23\b.*$/m,
    unless: 'QEVO есть в реестре российского ПО?',
    rows: [
      '| 23а | QEVO есть в реестре российского ПО? Вы в реестре отечественного софта? | Подтверждённых данных о записи QEVO в реестре российского ПО у меня нет. Уточните у службы заботы. | Написать специалисту → t.me/qevo_care_ru |',
      '| 23б | Какие у вас сертификаты? | Подтверждённых данных о сертификатах QEVO у меня нет. Уточните у службы заботы. | Написать специалисту → t.me/qevo_care_ru |',
    ],
  },
}, ...KB_FIXES_5608];

/** Исправленный текст; null — нужной фразы в файле нет, править нечего. */
export function applyKbFix(body: string, fix: KbFix): string | null {
  let out = body;
  for (const [from, to] of fix.replace) out = out.split(from).join(to);
  if (out === body) return null;
  const add = fix.addAfter;
  if (add && !out.includes(add.unless)) out = out.replace(add.line, (row) => [row, ...add.rows].join('\n'));
  return out;
}
