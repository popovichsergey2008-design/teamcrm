import { realAnswer, realQuestion } from '../../common/text/question';
import { decisionText, digestFromModel, ruleDigest } from './chat-digest';
import { dedupeFiles, meetingProjects, namedIn } from './hub-rules';

describe('#5489: Инфоцентр', () => {
  it('п. 1: созвон без проекта — проекты его задач, названные и основной автора; с проектом — только туда', () => {
    expect(meetingProjects({ project_id: null, task_projects: ['130', '128'], draft_projects: ['128', '130'] }, [], '130')).toEqual(['130', '128']);
    expect(meetingProjects({ project_id: null, task_projects: ['153'], draft_projects: ['153'] }, [], '130')).toEqual(['153', '130']);
    expect(meetingProjects({ project_id: '7', task_projects: ['130'] }, ['130'], '130')).toEqual(['7']);
    expect(meetingProjects({ project_id: null }, [], null)).toEqual([]);
    expect(namedIn([{ id: '1', name: 'QEVO' }, { id: '2', name: 'C++ (новый)' }], 'Обсудили qevo, запуск')).toEqual(['1']);
  });

  it('п. 3 и 7: вопрос — это вопрос, а не отчёт, ссылка или «@Имя ?»', () => {
    expect(realQuestion('@Глеб на сайте или в приложение?')).toBe('на сайте или в приложение?');
    expect(realQuestion('@Константин ?')).toBeNull();
    expect(realQuestion('Сделано: на входе убрана ссылка «Forgot password?»')).toBeNull();
    expect(realQuestion('https://docs.google.com/document/d/1/edit?usp=sharing тз по задаче')).toBeNull();
    expect(realQuestion('Готово: ссылки вида zoom …?pwd=… целиком. Проверить можно в чате?')).toBeNull();
    expect(realAnswer('в приложении')).toBe(true);
    expect(realAnswer('Да')).toBe(true);
    expect(realAnswer('Сделано, на проде. Причина: …')).toBe(false);
    expect(realAnswer('а он по апишке работает?')).toBe(false);
  });

  it('п. 4: решение из задачи и чата', () => {
    expect(decisionText('@Глеб согласовано, делаем чтобы метрика видела все\n_____________\n1. cookie')).toBe('делаем чтобы метрика видела все');
    expect(decisionText('1. Не выводить блок отзывов: п. 4 ТЗ 11 отменяется\nГде: после формы')).toBe('Не выводить блок отзывов: п. 4 ТЗ 11 отменяется');
    expect(decisionText('Сделано: решили всё по пунктам, проверьте')).toBeNull();
    expect(decisionText('@Boris Chest подтвердите, что это условие оставляем.')).toBeNull();
    expect(decisionText('делаем так? И какие сводки')).toBeNull();
    expect(decisionText('если решили, то нужно внедрить')).toBeNull();
  });

  it('п. 5: один файл задачи — одна запись, закреплённая или самая новая', () => {
    const f = (id: string, file: string, name: string, o: object = {}) => ({ id, kind: 'file', source: 'ai', pinned: false, file_id: file, file_name: name, origin: { taskId: '5' }, ...o });
    expect(dedupeFiles([f('1', '10', '24 тз.docx'), f('2', '11', '24 ТЗ.docx'), f('3', '12', '23 тз.docx')]).map((x) => x.id)).toEqual(['2', '3']);
    expect(dedupeFiles([f('1', '10', 'а.docx', { pinned: true }), f('2', '11', 'а.docx')]).map((x) => x.id)).toEqual(['1']);
    expect(dedupeFiles([f('1', '10', 'а.docx'), f('2', '11', 'а.docx', { origin: { taskId: '6' } })])).toHaveLength(2);
  });

  it('п. 2: итог чата — правилами и из ответа модели, чужие номера отбрасываются', () => {
    const at = new Date();
    const msgs = [
      { id: '1', author_id: 'a', author: 'Анна', body: 'а сколько стоит подписка на кодекс?', at },
      { id: '2', author_id: 'b', author: 'Борис', body: 'бизнес общая за 35 долларов', at },
      { id: '3', author_id: 'a', author: 'Анна', body: 'Решили: берём бизнес на месяц', at },
    ];
    const r = ruleDigest(msgs);
    expect(r.qa).toHaveLength(1);
    expect(r.decisions).toEqual([{ id: '3', text: 'берём бизнес на месяц' }]);
    const m = digestFromModel({ topics: ['Обсудили подписку'], qa: [{ q: 1, a: 2, question: 'Сколько стоит подписка?', answer: '35 долларов' }, { q: 1, a: 99, question: 'Выдуманный вопрос?', answer: 'нет' }], decisions: [{ id: 77, text: 'выдуманное решение' }] }, msgs)!;
    expect(m.qa).toHaveLength(1);
    expect(m.decisions).toHaveLength(0);
    expect(digestFromModel(null, msgs)).toBeNull();
  });
});
