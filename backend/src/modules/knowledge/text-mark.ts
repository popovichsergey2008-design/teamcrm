// i18n: keep
/** В памяти записи Инфоцентра есть её текст, а не только название (#5110). Обе сборки: русская и английская. */
export const hasTextSql = (col: string): string => `${col} ~ '(Текст (файла|документа)|File text|Document text):'`;
