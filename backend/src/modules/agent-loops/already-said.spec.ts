import { alreadySaid, dailyRef, prefilter, silentSince } from './agent-loops-rules';

describe('#5618: повторы и правки описания — без модели', () => {
  const text = '[срок прошёл] задача #7 «Смета», срок был 20.12.2026';
  const run = (delivered: string, reason: string | null = null, t = text) => ({ text: t, delivered, reason });

  it('поднимаются по дням только просрочка и приёмка', () => {
    expect(dailyRef('overdue:7:2026-12-25')).toBe('overdue:7:');
    expect(dailyRef('review:71:2026-12-25')).toBe('review:71:');
    expect(dailyRef('qc:5307')).toBeNull();
  });
  it('уже сказано, отложено, в сводке или тема закрыта — повтор', () => {
    for (const r of [run('sent'), run('queued'), run('digest', 'limit_day'), run('none', 'duplicate_loop'), run('none', 'loop_closed')]) expect(alreadySaid([r], text, 'team')).toBe(true);
  });
  it('промолчал, ошибка или нет ключа — не повтор', () => {
    expect(alreadySaid([run('none'), run('none', 'no_ai'), run('error', 'rejected_by_check:quote')], text, 'team')).toBe(false);
  });
  it('сменился срок или исполнитель — зовём модель', () => {
    expect(alreadySaid([run('sent', null, text.replace('20.12', '18.12'))], text, 'team')).toBe(false);
  });
  it('#5703: правка названия — не новость, новая сдача — новость', () => {
    const named = '[срок прошёл] задача #7 «Смета «Ромашка» (Связано: #5)», срок был 20.12.2026';
    expect(alreadySaid([run('sent')], named, 'team')).toBe(true);
    const review = (at: string) => `[сдано больше суток назад, приёмки нет] задача #7 «Смета», сдал Иван ${at}, постановщик не отреагировал`;
    expect(alreadySaid([run('sent', null, review('23.12.2026, 09:33:23'))], review('28.12.2026, 10:00:00'), 'team')).toBe(false);
  });
  it('#5703: промолчал дважды — дальше только если в задаче что-то случилось', () => {
    const at = (d: string, reason: string | null = null) => ({ ...run('none', reason), at: new Date(d) });
    expect(silentSince([at('2026-12-25T09:00:00Z')], text)).toBeNull();
    expect(silentSince([at('2026-12-25T09:00:00Z'), at('2026-12-28T09:00:00Z', 'no_ai')], text)).toBeNull();
    expect(silentSince([at('2026-12-28T09:00:00Z'), at('2026-12-25T09:00:00Z', 'rejected_by_check:quote')], text)).toEqual(new Date('2026-12-28T09:00:00Z'));
  });
  it('тень человек не видел: в команде не считается', () => {
    expect(alreadySaid([run('shadow')], text, 'team')).toBe(false);
    expect(alreadySaid([run('shadow')], text, 'shadow')).toBe(true);
  });
  it('только описание — мимо модели; вместе с исполнителем или названием — нет', () => {
    expect(prefilter('описание изменено', 'изменение задачи').skip).toBe(true);
    expect(prefilter('исполнитель → другой человек; описание изменено', 'изменение задачи').skip).toBe(false);
    expect(prefilter('описание изменено; название → «Смета»', 'изменение задачи').skip).toBe(false);
  });
});
