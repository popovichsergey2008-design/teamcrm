import { buildProtocolDocx } from './docx.util';

describe('#5080 п. 2a: протокол совещания в Word', () => {
  it('собирается .docx с таблицей поручений', async () => {
    const buf = await buildProtocolDocx({
      title: 'Планёрка', when: '14 декабря 2026 г., 10:00, 30 мин', people: ['Глеб', 'Алина'], agenda: ['Сайт', 'Реклама'],
      summary: 'Обсудили запуск.', decisions: ['Запускаем Директ 15.12'],
      items: [{ n: 1, title: 'Скинуть макет', assignee: 'Глеб', due: '18.12.2026, 18:00', link: { text: '12:15', url: 'https://app.qevo.one/meetings/1?t=735' }, task: '#5241' }],
    });
    expect(buf.length).toBeGreaterThan(3000);
    expect(buf.subarray(0, 2).toString()).toBe('PK');
  });
});
