import { latinName } from './latin-name';

describe('имя латиницей (#5495, п. 10)', () => {
  it('в зарубежной версии — латиницей, в русской — как есть', () => {
    expect(latinName('Сергей Попович', true)).toBe('Sergey Popovich');
    expect(latinName('Евгения Щукина', true)).toBe('Evgeniya Shchukina');
    expect(latinName('Alex Rivera', true)).toBe('Alex Rivera');
    expect(latinName('Сергей', false)).toBe('Сергей');
    expect(latinName(null, true)).toBeNull();
  });
});
