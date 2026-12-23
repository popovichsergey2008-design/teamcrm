import { plainName } from '../anthill.repository';
import { hubNewsText } from './hub-news';

describe('#5487 п. 3: новое в ТЗ списком', () => {
  const base = 'https://app.qevo.one';
  const it0 = { project_id: '130', project: 'QEVO', url: null, kind: 'file', category: 'spec' };
  it('у каждой строки ссылка, один файл — одна строка', () => {
    const t = hubNewsText({ base, label: 'со вчерашнего дня', onlySpec: true, tasks: [], items: [
      { ...it0, title: '24 тз.docx — ТЗ к задаче «Шаблоны [2]»', file_name: '24 тз.docx', task_id: '5403' },
      { ...it0, title: '24 тз.docx — ТЗ к задаче «Шаблоны [2]»', file_name: '24 тз.docx', task_id: '5403' },
      { ...it0, title: 'ТЗ в Google', url: 'https://docs.google.com/document/d/1', kind: 'link' },
    ] });
    expect(t).toBe('Новые ТЗ со вчерашнего дня: 2.\n\n**«QEVO»**\n- [24 тз.docx — ТЗ к задаче «Шаблоны (2)»](https://app.qevo.one/projects/130/task/5403)\n- [ТЗ в Google](https://docs.google.com/document/d/1)');
  });
  it('название проекта сравнивается без кавычек и тире', () => {
    expect(plainName('«Демо Qevo — ролики»')).toBe('демо qevo ролики');
  });
});
