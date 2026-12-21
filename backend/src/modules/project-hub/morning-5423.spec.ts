import { summaryLines, wholeThought } from './hub-librarian.service';

describe('#5423: утренняя сводка Инфоцентра', () => {
  it('мысль целиком, длинная — по слову с «…»', () => {
    expect(wholeThought('Коротко.')).toBe('Коротко.');
    const long = 'Всё время в app.qevo.one должно считаться по поясу профиля, а пояс устройства используется только как подсказка при первом входе. '.repeat(3);
    const r = wholeThought(long);
    expect(r.length).toBeLessThanOrEqual(221);
    expect(r.endsWith('…') || r.endsWith('.')).toBe(true);
  });

  it('все разделы есть, пустые — «нет», у задач номер и название', () => {
    const text = summaryLines('QEVO', '130',
      [{ title: 'Пояс', body: 'Время считается по поясу профиля', url: null }],
      [{ id: '5409', title: 'Найти клики', no_assignee: false, no_deadline: true }],
      [], { files: 0, meetings: 1, messages: 12, chats: 3 }).join('\n');
    expect(text).toContain('• Файлы: нового нет');
    expect(text).toContain('• Созвоны: 1 созвон');
    expect(text).toContain('• Чаты: 12 сообщений в 3 чатах');
    expect(text).toContain('Время считается по поясу профиля');
    expect(text).toContain('Противоречия: нет');
    expect(text).toContain('Вопросы без ответа: нет');
    expect(text).toContain('#5409 Найти клики — нет срока');
  });
});
