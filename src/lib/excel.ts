import ExcelJS from 'exceljs';

type Cell = string | number | boolean | null | undefined;

export function createWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Skyland Portal';
  wb.created = new Date();
  return wb;
}

/** Adds a sheet from an array of objects; keys of the first row become the bold header row. */
export function addJsonSheet(wb: ExcelJS.Workbook, name: string, rows: Record<string, Cell>[], widths: number[] = []) {
  const ws = wb.addWorksheet(name);
  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  ws.columns = headers.map((h, i) => ({ header: h, key: h, width: widths[i] ?? Math.max(12, h.length + 2) }));
  ws.getRow(1).font = { bold: true };
  for (const row of rows) ws.addRow(row);
  return ws;
}

/** Adds a sheet from an array of rows (array-of-arrays). */
export function addRowsSheet(wb: ExcelJS.Workbook, name: string, rows: Cell[][], widths: number[] = []) {
  const ws = wb.addWorksheet(name);
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });
  for (const row of rows) ws.addRow(row);
  return ws;
}

export async function workbookToBuffer(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
