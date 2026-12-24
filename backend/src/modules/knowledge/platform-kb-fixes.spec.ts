import qaBase from '../support/qa-base.data.json';
import { matchQa } from '../support/qa-match';
import { applyKbFix, KB_FIXES } from './platform-kb-fixes';

const CLAIM = /внесён в реестр|имеет сертификаты|Реестр российского ПО и сертификаты/i;

describe('#5538: бот не обещает реестр российского ПО и сертификаты', () => {
  const body = [
    '# QEVO-бот: вопросы и ответы',
    '| 22 ★ | Без VPN? | Да. | x |',
    '| 23 ✎ | Где хранятся данные? | Данные хранятся в Москве, 152-ФЗ. QEVO внесён в реестр российского ПО и имеет сертификаты, данные шифруются при передаче. | x |',
    '| 32 | Все функции | Шифрование при хранении; Реестр российского ПО и сертификаты; Установка на сервер компании. | x |',
    '| 230 | Другое | Нет. | x |',
  ].join('\n');
  it('фраза убрана, остальной ответ цел, честный ответ — сразу после вопроса 23, один раз', () => {
    const out = applyKbFix(body, KB_FIXES[0])!;
    expect(out).not.toMatch(CLAIM);
    expect(out).toContain('152-ФЗ. Данные шифруются при передаче.');
    expect(out).toContain('Шифрование при хранении; Установка на сервер компании.');
    const lines = out.split('\n');
    expect(lines[3]).toMatch(/^\| 23а \| QEVO есть в реестре/);
    expect(lines).toHaveLength(7);
    expect(applyKbFix(out, KB_FIXES[0])).toBeNull();
  });
  it('в готовых ответах такого утверждения нет', () => {
    expect((qaBase as { answer: string }[]).filter((e) => CLAIM.test(e.answer))).toEqual([]);
  });
  it.each(['QEVO есть в реестре российского ПО?', 'вы в реестре отечественного софта?', 'какие у вас сертификаты?'])('«%s» — «подтверждённых данных нет»', (q) => {
    expect(matchQa(q, qaBase as never)?.entry.answer).toMatch(/^Подтверждённых данных о .* у меня нет\. Уточните у службы заботы\.$/);
  });
});
