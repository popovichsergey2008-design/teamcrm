import { BorderStyle, Document, ExternalHyperlink, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Текст → .docx.
 *
 * Один сборщик на всех, кто отдаёт человеку готовый документ (ИИ-агент, QEVO Bot):
 * две копии разошлись бы на первой же правке оформления, а человек получал бы
 * из разных мест по-разному сверстанные файлы.
 *
 * Шрифт не задаём намеренно: Word подставит свой, и кириллица не превратится в
 * квадраты на машине, где нашего шрифта нет.
 */
export async function buildDocx(title: string, body: string): Promise<Buffer> {
  const paragraphs = [
    new Paragraph({ text: title, heading: HeadingLevel.HEADING_1 }),
    ...body.split('\n').map((line) => new Paragraph({ children: [new TextRun(line)] })),
  ];
  const doc = new Document({ creator: 'QEVO', sections: [{ children: paragraphs }] });
  return Packer.toBuffer(doc);
}

/** #5080 п. 2a: протокол совещания — обычная форма протокола и таблица поручений. */
export async function buildProtocolDocx(p: {
  title: string; when: string; people: string[]; agenda: string[]; summary: string | null; decisions: string[];
  items: { n: number; title: string; assignee: string; due: string; link: { text: string; url: string } | null; task: string }[];
}): Promise<Buffer> {
  const line = (label: string, value: string) => new Paragraph({ children: [new TextRun({ text: `${label}: `, bold: true }), new TextRun(value)] });
  const h = (text: string) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 240 } });
  const border = { style: BorderStyle.SINGLE, size: 4, color: '999999' };
  const cell = (children: Paragraph[], width: number, bold = false) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    borders: { top: border, bottom: border, left: border, right: border },
    children: bold ? children.map((c) => c) : children,
  });
  const txt = (t: string, bold = false) => new Paragraph({ children: [new TextRun({ text: t, bold })] });
  const head = new TableRow({ tableHeader: true, children: [
    cell([txt('№', true)], 6), cell([txt('Поручение', true)], 40), cell([txt('Исполнитель', true)], 18), cell([txt('Срок', true)], 16), cell([txt('Фрагмент записи', true)], 20),
  ] });
  const rows = p.items.map((i) => new TableRow({ children: [
    cell([txt(String(i.n))], 6),
    cell([txt(i.task ? `${i.title} (задача ${i.task})` : i.title)], 40),
    cell([txt(i.assignee)], 18),
    cell([txt(i.due)], 16),
    cell([i.link ? new Paragraph({ children: [new ExternalHyperlink({ link: i.link.url, children: [new TextRun({ text: `▶ ${i.link.text}`, style: 'Hyperlink' })] })] }) : txt('—')], 20),
  ] }));
  const children: (Paragraph | Table)[] = [
    new Paragraph({ text: `Протокол совещания: ${p.title}`, heading: HeadingLevel.HEADING_1 }),
    line('Дата и время', p.when),
    line('Участники', p.people.length ? p.people.join(', ') : '—'),
    h('Повестка'),
    ...(p.agenda.length ? p.agenda.map((a, i) => txt(`${i + 1}. ${a}`)) : [txt('Повестка не составлялась.')]),
    ...(p.summary ? [h('Кратко'), ...p.summary.split('\n').filter(Boolean).map((x) => txt(x))] : []),
    h('Решения'),
    ...(p.decisions.length ? p.decisions.map((d, i) => txt(`${i + 1}. ${d}`)) : [txt('Решений не зафиксировано.')]),
    h('Поручения'),
    p.items.length ? new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [head, ...rows] }) : txt('Поручений нет.'),
    new Paragraph({ spacing: { before: 240 }, children: [new TextRun({ text: 'Протокол собран QEVO по записи встречи.', italics: true, color: '777777' })] }),
  ];
  const doc = new Document({ creator: 'QEVO', sections: [{ children }] });
  return Packer.toBuffer(doc);
}
