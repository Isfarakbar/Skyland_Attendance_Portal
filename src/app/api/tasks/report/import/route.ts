import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getSession } from '@/lib/auth';

const MAX_BYTES = 2 * 1024 * 1024;

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if (o.result !== undefined) return cellText(o.result as ExcelJS.CellValue);
    if (typeof o.text === 'string') return o.text;
    return '';
  }
  return String(v).trim();
}

/** Reads an uploaded Excel / CSV / text file and returns its text, one point per line, for the employee to review. */
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: 'Please choose a file' }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ success: false, error: 'File is too large (2 MB maximum)' }, { status: 400 });
    }
    const name = file.name.toLowerCase();
    const buf = Buffer.from(await file.arrayBuffer());
    let lines: string[] = [];

    if (name.endsWith('.xlsx')) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      const ws = wb.worksheets[0];
      if (!ws) return NextResponse.json({ success: false, error: 'The file has no sheets' }, { status: 400 });
      ws.eachRow((row) => {
        const cells: string[] = [];
        row.eachCell({ includeEmpty: false }, (c) => {
          const t = cellText(c.value);
          if (t) cells.push(t);
        });
        if (cells.length) lines.push(cells.join(' - '));
      });
    } else if (name.endsWith('.csv') || name.endsWith('.txt')) {
      lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replace(/"/g, '').replace(/\s*,\s*/g, ' - ').replace(/( - )+$/, '').trim()).filter(Boolean);
    } else {
      return NextResponse.json({ success: false, error: 'Please upload an .xlsx, .csv or .txt file' }, { status: 400 });
    }

    if (!lines.length) {
      return NextResponse.json({ success: false, error: 'No text found in that file' }, { status: 400 });
    }
    return NextResponse.json({ success: true, text: lines.join('\n'), rows: lines.length });
  } catch {
    return NextResponse.json({ success: false, error: 'Could not read that file. Is it a valid Excel file?' }, { status: 400 });
  }
}
