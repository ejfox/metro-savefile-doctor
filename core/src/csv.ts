/** UTF-8 mark, so Excel opens non-Latin names correctly */
const UTF8_MARK = '\uFEFF';

export function csvCell(value: any): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Join ready-made lines into a file */
export function csvFile(lines: string[]): string {
  return UTF8_MARK + lines.join('\r\n') + '\r\n';
}
