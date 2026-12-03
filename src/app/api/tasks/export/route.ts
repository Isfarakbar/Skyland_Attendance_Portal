import { NextRequest, NextResponse } from 'next/server';
import type ExcelJS from 'exceljs';
import { getSession } from '@/lib/auth';
import { createWorkbook, workbookToBuffer } from '@/lib/excel';
import { isValidMonthParam } from '@/lib/attendanceUtils';
import { REPORT_COLUMNS, HEADER_ROW, OVERVIEW_TITLE, loadReportsByEmployee, getCompanyTimezone, tabTitleFor } from '@/lib/taskReportData';

const ORANGE = 'FFFF6B00';
const NAVY = 'FF131E36';
const PEACH = 'FFFFF4EC';
const SLATE = 'FFF1F5F9';
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

function titleRow(ws: ExcelJS.Worksheet, text: string, cols: number) {
  ws.mergeCells(1, 1, 1, cols);
  const c = ws.getCell(1, 1);
  c.value = text;
  c.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  c.fill = fill(ORANGE);
  c.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 30;
}

function headerRow(ws: ExcelJS.Worksheet, rowNum: number, headers: string[]) {
  const row = ws.getRow(rowNum);
  headers.forEach((h, i) => {
    const c = row.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = fill(NAVY);
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  row.height = 22;
}

/** Excel copy of the task-report sheet: Overview + one formatted sheet per employee. */
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo'].includes(session.role)) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }
    const month = new URL(req.url).searchParams.get('month');
    const { employees } = await loadReportsByEmployee({ month: isValidMonthParam(month) ? month : undefined });
    const { companyName } = await getCompanyTimezone();

    const wb = createWorkbook();
    const overview = wb.addWorksheet(OVERVIEW_TITLE, { views: [{ state: 'frozen', ySplit: 3 }] });
    const ovHeaders = ['Employee', 'Employee ID', 'Department', 'Designation', 'Reports Submitted', 'Last Report'];
    [28, 14, 18, 22, 18, 14].forEach((w, i) => { overview.getColumn(i + 1).width = w; });
    titleRow(overview, `${companyName} — Daily Work Reports${month && isValidMonthParam(month) ? ` (${month})` : ''}`, ovHeaders.length);
    overview.getCell(2, 1).value = `Downloaded ${new Date().toISOString().slice(0, 10)}. One sheet per employee.`;
    overview.getCell(2, 1).font = { italic: true, size: 9, color: { argb: 'FF475569' } };
    headerRow(overview, 3, ovHeaders);

    const used = new Set<string>([OVERVIEW_TITLE.toLowerCase()]);
    employees.forEach(({ user, rows }, i) => {
      // Excel sheet names: max 31 characters, unique
      let name = tabTitleFor(user).slice(0, 31);
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${tabTitleFor(user).slice(0, 27)} ${n}`;
      used.add(name.toLowerCase());

      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: HEADER_ROW }] });
      const cols = REPORT_COLUMNS.length;
      REPORT_COLUMNS.forEach((c, idx) => { ws.getColumn(idx + 1).width = Math.round(c.width / 7); });
      titleRow(ws, `${companyName} — Daily Work Report`, cols);
      const info: [number, number, string][] = [
        [2, 1, 'Employee'], [2, 5, 'Employee ID'], [2, 7, 'Department'],
        [3, 1, 'Designation'], [3, 5, 'Reports'], [3, 7, 'Last Report'],
      ];
      for (const r of [2, 3]) for (let c = 1; c <= cols; c++) ws.getCell(r, c).fill = fill(SLATE);
      for (const [r, c, label] of info) {
        ws.getCell(r, c).value = label;
        ws.getCell(r, c).font = { size: 9, color: { argb: 'FF475569' } };
        ws.getCell(r, c).alignment = { horizontal: 'right' };
      }
      ws.mergeCells(2, 2, 2, 4);
      ws.mergeCells(3, 2, 3, 4);
      const bold = { bold: true };
      ws.getCell(2, 2).value = user.name; ws.getCell(2, 2).font = bold;
      ws.getCell(2, 6).value = user.employeeId; ws.getCell(2, 6).font = bold;
      ws.getCell(2, 8).value = user.department || '-'; ws.getCell(2, 8).font = bold;
      ws.getCell(3, 2).value = `${user.designation || '-'}${user.isActive === false ? '  (left company)' : ''}`; ws.getCell(3, 2).font = bold;
      ws.getCell(3, 6).value = rows.length; ws.getCell(3, 6).font = bold;
      ws.getCell(3, 8).value = rows.length ? rows[rows.length - 1][0] : '-'; ws.getCell(3, 8).font = bold;
      headerRow(ws, HEADER_ROW, REPORT_COLUMNS.map((c) => c.header));

      rows.forEach((values, r) => {
        const row = ws.getRow(HEADER_ROW + 1 + r);
        values.forEach((v, c) => {
          const cell = row.getCell(c + 1);
          cell.value = v;
          cell.alignment = { vertical: 'top', wrapText: true, horizontal: c === 6 ? 'left' : 'center' };
          if (r % 2 === 1) cell.fill = fill(PEACH);
        });
      });

      const ovRow = overview.getRow(4 + i);
      ovRow.values = [user.isActive === false ? `${user.name} (left)` : user.name, user.employeeId, user.department || '-', user.designation || '-', rows.length, rows.length ? rows[rows.length - 1][0] : '-'];
      ovRow.getCell(1).value = { text: ovRow.getCell(1).value as string, hyperlink: `#'${name.replace(/'/g, "''")}'!A1` };
      ovRow.getCell(1).font = { color: { argb: 'FF2563EB' }, underline: true };
      for (let c = 2; c <= 6; c++) ovRow.getCell(c).alignment = { horizontal: 'center' };
      if (i % 2 === 1) for (let c = 1; c <= 6; c++) ovRow.getCell(c).fill = fill(PEACH);
    });

    const buffer = await workbookToBuffer(wb);
    const filename = `Skyland_Daily_Work_Reports${month && isValidMonthParam(month) ? `_${month}` : ''}.xlsx`;
    return new NextResponse(buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error exporting task reports';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
