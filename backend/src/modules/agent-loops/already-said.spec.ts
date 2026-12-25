import { alreadySaid, dailyRef, prefilter } from './agent-loops-rules';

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
