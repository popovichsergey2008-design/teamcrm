import JSZip from 'jszip';
import { detectKind, extractText, xmlToText, MAX_FILE_BYTES } from './file-text';

/**
 * Разбор вложений проверяем на настоящих файлах, а не на моках: смысл шага в том,
 * чтобы «найди по номеру договора» находило текст ВНУТРИ документа, и подделка
 * парсера доказывала бы только работу подделки.
 */
describe('текст из вложений', () => {
  it('узнаёт формат и по расширению, и по типу содержимого', () => {
    expect(detectKind('договор.pdf')).toBe('pdf');
    expect(detectKind('без-расширения', 'application/pdf')).toBe('pdf');
    expect(detectKind('акт.docx')).toBe('docx');
    expect(detectKind('смета.xlsx')).toBe('xlsx');
    expect(detectKind('заметка.md')).toBe('plain');
    expect(detectKind('данные', 'text/plain')).toBe('plain');
    // картинки и архивы не поддерживаем — и не притворяемся
    expect(detectKind('скан.png', 'image/png')).toBeNull();
    expect(detectKind('архив.zip')).toBeNull();
  });

  it('вынимает текст из XML, схлопывая теги и сущности', () => {
    const xml = '<w:p><w:r><w:t>Договор</w:t></w:r><w:r><w:t> №&#39;415&#39;</w:t></w:r></w:p><w:p><w:t>ИНН 7701234567</w:t></w:p>';
    expect(xmlToText(xml)).toBe("Договор №'415'\nИНН 7701234567");
  });

  it('читает настоящий docx', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml',
      '<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>Гарантия 24 месяца</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>ИНН 7701234567</w:t></w:r></w:p></w:body></w:document>');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await extractText(buf, 'условия.docx', '');
    expect(res?.kind).toBe('docx');
    expect(res?.text).toContain('Гарантия 24 месяца');
    expect(res?.text).toContain('7701234567');
  });

  it('читает текст ячеек из настоящего xlsx', async () => {
    const zip = new JSZip();
    zip.file('xl/sharedStrings.xml',
      '<?xml version="1.0"?><sst><si><t>Счёт 415-А</t></si><si><t>Оплачено</t></si></sst>');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await extractText(buf, 'счета.xlsx', '');
    expect(res?.text).toContain('Счёт 415-А');
    expect(res?.text).toContain('Оплачено');
  });

  it('#5110: xlsx без общей таблицы строк — текст из листов (inline-строки)', async () => {
    const zip = new JSZip();
    zip.file('xl/worksheets/sheet1.xml', '<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>Ключевые запросы</t></is></c><c><v>1240</v></c></row></sheetData></worksheet>');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const res = await extractText(buf, 'semantics.xlsx', '');
    expect(res?.text).toContain('Ключевые запросы');
    expect(res?.text).toContain('1240');
  });

  it('#5110: pptx — текст слайдов по порядку, html — без разметки и скриптов', async () => {
    const zip = new JSZip();
    zip.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:t>Второй слайд</a:t></a:p></p:sld>');
    zip.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:t>Первый слайд</a:t></a:p></p:sld>');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const res = await extractText(buf, 'deck.pptx', '');
    expect(res?.kind).toBe('pptx');
    expect(res?.text.indexOf('Первый')).toBeLessThan(res?.text.indexOf('Второй') ?? -1);
    const html = await extractText(Buffer.from('<html><head><style>.a{}</style><script>var x=1</script></head><body><h1>Карточка задачи</h1><p>Мобильная версия</p></body></html>', 'utf8'), 'mock.html', 'text/html');
    expect(html?.kind).toBe('html');
    expect(html?.text).toContain('Карточка задачи');
    expect(html?.text).not.toContain('var x');
  });

  it('простой текст читается как есть', async () => {
    const res = await extractText(Buffer.from('Договор №415 от 12.03', 'utf8'), 'note.txt', 'text/plain');
    expect(res?.kind).toBe('plain');
    expect(res?.text).toBe('Договор №415 от 12.03');
  });

  it('битый файл не роняет индексацию, а просто не даёт текста', async () => {
    expect(await extractText(Buffer.from('это не docx'), 'битый.docx', '')).toBeNull();
    expect(await extractText(Buffer.from('%PDF-1.4 мусор'), 'битый.pdf', '')).toBeNull();
  });

  it('пустое и слишком большое не индексируем', async () => {
    expect(await extractText(Buffer.from('  '), 'пусто.txt', 'text/plain')).toBeNull();
    const huge = Buffer.alloc(MAX_FILE_BYTES + 1);
    expect(await extractText(huge, 'огромный.txt', 'text/plain')).toBeNull();
  });

  it('длинный текст обрезается, а не уходит в эмбеддинги целиком', async () => {
    const long = 'а'.repeat(300_000);
    const res = await extractText(Buffer.from(long, 'utf8'), 'много.txt', 'text/plain');
    expect(res!.text.length).toBe(200_000);
  });
});
