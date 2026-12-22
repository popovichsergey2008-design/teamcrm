import { doneText, thanksLetter } from './welcome-letters';

describe('#5462 письмо «Спасибо, что выбрали Qevo»', () => {
  it('первая строка — что человек сделал, по правде', () => {
    expect(doneText({ workspace: 'Ромашка', firstTask: false, invited: false })).toBe('создали пространство «Ромашка»');
    expect(doneText({ workspace: 'Ромашка', firstTask: true, invited: false })).toBe('создали пространство «Ромашка» и поставили первую задачу');
    expect(doneText({ workspace: 'Ромашка', firstTask: false, invited: true })).toBe('пригласили коллег в пространство «Ромашка»');
  });
  it('тема и обращение; без имени — «Здравствуйте!»; «Как вам Qevo» нигде нет', () => {
    const l = thanksLetter(null, { workspace: 'Ромашка', firstTask: false, invited: false });
    expect(l.subject).toBe('Спасибо, что выбрали Qevo');
    expect(l.text.startsWith('Здравствуйте! Меня зовут Евгения')).toBe(true);
    expect(l.text).not.toMatch(/Как вам/);
    expect(thanksLetter('Анна Петрова', { workspace: null, firstTask: true, invited: false }).text.startsWith('Здравствуйте, Анна!')).toBe(true);
  });
});
