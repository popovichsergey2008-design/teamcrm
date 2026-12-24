import { codeTextAction, NOTE_CODE, NOTE_DRAFT, NOTE_FIRST, noteUrgent, VersionLite } from './code-default';

const v = (version: number, body: string, status: string, note: string | null, chosen = false): VersionLite =>
  ({ version, body, status, note, created_by: null, chosen_at: chosen ? '2026-12-24' : null });

describe('#5602: текст из обновления не вытесняет выбор человека', () => {
  it('версий нет — заводим первую', () => expect(codeTextAction([], 'a')).toBe('first'));
  it('действует текст из кода, людей не было — обновляем', () => {
    expect(codeTextAction([v(1, 'a', 'active', NOTE_FIRST)], 'b')).toBe('activate');
    expect(codeTextAction([v(1, 'a', 'deprecated', NOTE_FIRST), v(2, 'b', 'active', NOTE_CODE)], 'c')).toBe('activate');
  });
  it('человек включил свою версию — новый текст только черновиком, и один раз', () => {
    const list = [v(1, 'a', 'deprecated', NOTE_FIRST), v(2, 'обучение', 'active', 'правила — Борис', true)];
    expect(codeTextAction(list, 'b')).toBe('draft');
    expect(codeTextAction([...list, v(3, 'b', 'draft', NOTE_DRAFT)], 'b')).toBe('keep');
    expect(codeTextAction(list, 'a')).toBe('keep'); // прежний текст из кода уже в истории
  });
  it('человек вернул версию из кода — это тоже его выбор', () =>
    expect(codeTextAction([v(1, 'a', 'active', NOTE_FIRST, true)], 'b')).toBe('draft'));
  it('своя версия без отметки (включали до журнала) — не трогаем', () =>
    expect(codeTextAction([v(1, 'a', 'deprecated', NOTE_FIRST), v(2, 'своё', 'active', 'заметка — Борис')], 'b')).toBe('draft'));
  it('срочная замена — один раз по одной причине', () => {
    const list = [v(1, 'своё', 'active', 'заметка', true)];
    expect(codeTextAction(list, 'b', 'реестр')).toBe('urgent');
    expect(codeTextAction([...list, v(2, 'b', 'deprecated', noteUrgent('реестр'))], 'b', 'реестр')).toBe('keep');
  });
  it('текст не менялся — ничего', () => expect(codeTextAction([v(1, 'a', 'active', 'x', true)], 'a', 'срочно')).toBe('keep'));
});
