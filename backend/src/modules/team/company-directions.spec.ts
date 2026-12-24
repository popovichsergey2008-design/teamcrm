import { companyDirections } from './direction-rules';
import { directionsOfSphere, isSkill, ownSkill, skillLabel } from './skills';

describe('#5594: направления по сфере компании', () => {
  it('стройке — сметы, закупки, монтаж, приёмка; свои — вписываются', () => {
    expect(directionsOfSphere('services')!.map(skillLabel)).toEqual(['Сметы', 'Закупки', 'Монтаж', 'Приёмка']);
    expect(directionsOfSphere('it')!.map(skillLabel)).toContain('Бэкенд');
    expect(ownSkill('  геодезия ')).toBe('own:Геодезия');
    expect(ownSkill('x')).toBeNull();
    expect(isSkill('own:Геодезия')).toBe(true);
    expect(isSkill('own:Работа с "кавычками"')).toBe(false);
    expect(isSkill('hack')).toBe(false);
  });

  it('по словам — только включённые у компании', () => {
    expect(companyDirections('Согласовать смету с заказчиком', ['estimates', 'installation'])).toEqual(['estimates']);
    expect(companyDirections('Согласовать смету с заказчиком', ['backend'])).toEqual([]);
    expect(companyDirections('Заказать геодезию на объект', ['own:Геодезия'])).toEqual(['own:Геодезия']);
  });
});
