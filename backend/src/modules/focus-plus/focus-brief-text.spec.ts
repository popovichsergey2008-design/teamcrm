import { perTasksRu } from './focus-plus.service';

describe('#5265: сводка «Фокуса дня» без «≈ N мин»', () => {
  it('минуты и задачи — словами, с правильными окончаниями', () => {
    expect(perTasksRu(20, 10)).toBe('20 минут на 10 задач');
    expect(perTasksRu(21, 1)).toBe('21 минута на 1 задачу');
    expect(perTasksRu(4, 2)).toBe('4 минуты на 2 задачи');
    expect(perTasksRu(70, 12)).toBe('1 ч 10 минут на 12 задач');
    expect(perTasksRu(60, 5)).toBe('1 ч на 5 задач');
  });
});
