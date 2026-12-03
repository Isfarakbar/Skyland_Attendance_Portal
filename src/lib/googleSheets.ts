import { SignJWT, importPKCS8 } from 'jose';
import { connectToDatabase } from '@/lib/mongodb';
import DailyTask from '@/models/DailyTask';
import User from '@/models/User';
import Attendance from '@/models/Attendance';
import {
  REPORT_COLUMNS, HEADER_ROW, OVERVIEW_TITLE, buildRow, tabTitleFor, loadReportsByEmployee, getCompanyTimezone,
  type ReportEmployee, type ReportRow,
} from '@/lib/taskReportData';

/**
 * Mirrors daily work reports into one Google Spreadsheet: an "Overview" tab plus one
 * formatted tab per employee. MongoDB stays the source of truth; the sheet can always be
 * rebuilt from it. Auth is a Google service account the spreadsheet is shared with.
 */

interface SheetsConfig { email: string; key: string; id: string }

function sheetsConfig(): SheetsConfig | null {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  const id = process.env.GOOGLE_SHEET_ID?.trim();
  return email && key && id ? { email, key, id } : null;
}

export const isSheetsConfigured = () => sheetsConfig() !== null;
export const getSheetUrl = () => {
  const cfg = sheetsConfig();
  return cfg ? `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` : null;
};
export const getServiceAccountEmail = () => process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || null;

// ---------------------------------------------------------------- auth + http

let tokenCache: { token: string; expires: number } | null = null;

async function accessToken(cfg: SheetsConfig): Promise<string> {
  if (tokenCache && tokenCache.expires > Date.now() + 60_000) return tokenCache.token;
  const key = await importPKCS8(cfg.key, 'RS256');
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/spreadsheets' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(cfg.email)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Google sign-in failed: ${data.error_description || data.error || res.status}`);
  }
  tokenCache = { token: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
  return tokenCache.token;
}

async function gapi(cfg: SheetsConfig, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${cfg.id}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(cfg)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text.slice(0, 200);
    try { msg = JSON.parse(text).error.message; } catch { /* keep raw text */ }
    if (res.status === 403 || res.status === 404) {
      msg += ` (share the spreadsheet with ${cfg.email} as Editor and check GOOGLE_SHEET_ID)`;
    }
    throw new Error(`Google Sheets: ${msg}`);
  }
  return res.json();
}

const ref = (title: string) => `'${title.replace(/'/g, "''")}'`;
const range = (title: string, a1: string) => encodeURIComponent(`${ref(title)}!${a1}`);

async function writeValues(cfg: SheetsConfig, mode: 'RAW' | 'USER_ENTERED', data: { range: string; values: unknown[][] }[]) {
  if (!data.length) return;
  await gapi(cfg, 'POST', '/values:batchUpdate', { valueInputOption: mode, data });
}

interface Tab { sheetId: number; title: string; index: number }

async function listTabs(cfg: SheetsConfig): Promise<Tab[]> {
  const r = await gapi(cfg, 'GET', '?fields=sheets.properties(sheetId,title,index)');
  return (r.sheets || []).map((s: { properties: Tab }) => s.properties);
}

// ---------------------------------------------------------------- formatting

const rgb = (hex: string) => ({
  red: parseInt(hex.slice(1, 3), 16) / 255,
  green: parseInt(hex.slice(3, 5), 16) / 255,
  blue: parseInt(hex.slice(5, 7), 16) / 255,
});
const ORANGE = rgb('#FF6B00');
const NAVY = rgb('#131E36');
const PEACH = rgb('#FFF4EC');
const WHITE = rgb('#FFFFFF');
const SLATE = rgb('#F1F5F9');
const GREY_TEXT = rgb('#475569');

const grid = (sheetId: number, r0: number, r1: number, c0: number, c1: number) => ({
  sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1,
});
const cellFormat = (rangeObj: object, format: object, fields: string) => ({
  repeatCell: { range: rangeObj, cell: { userEnteredFormat: format }, fields: `userEnteredFormat(${fields})` },
});
const merge = (rangeObj: object) => ({ mergeCells: { range: rangeObj, mergeType: 'MERGE_ALL' } });
const colWidths = (sheetId: number, widths: readonly number[]) =>
  widths.map((px, i) => ({
    updateDimensionProperties: {
      range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 },
      properties: { pixelSize: px }, fields: 'pixelSize',
    },
  }));
const rowHeight = (sheetId: number, row: number, px: number) => ({
  updateDimensionProperties: {
    range: { sheetId, dimension: 'ROWS', startIndex: row, endIndex: row + 1 },
    properties: { pixelSize: px }, fields: 'pixelSize',
  },
});
const titleBar = (sheetId: number, cols: number) => [
  merge(grid(sheetId, 0, 1, 0, cols)),
  cellFormat(grid(sheetId, 0, 1, 0, cols), {
    backgroundColor: ORANGE, verticalAlignment: 'MIDDLE', horizontalAlignment: 'LEFT',
    textFormat: { foregroundColor: WHITE, bold: true, fontSize: 14 }, padding: { left: 10 },
  }, 'backgroundColor,verticalAlignment,horizontalAlignment,textFormat,padding'),
  rowHeight(sheetId, 0, 40),
];
const headerRow = (sheetId: number, row: number, cols: number) => [
  cellFormat(grid(sheetId, row, row + 1, 0, cols), {
    backgroundColor: NAVY, horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP',
    textFormat: { foregroundColor: WHITE, bold: true, fontSize: 10 },
  }, 'backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat'),
  rowHeight(sheetId, row, 30),
];
const banding = (sheetId: number, fromRow: number, cols: number) => ({
  addBanding: {
    bandedRange: {
      range: grid(sheetId, fromRow, 1000, 0, cols),
      rowProperties: { firstBandColorStyle: { rgbColor: WHITE }, secondBandColorStyle: { rgbColor: PEACH } },
    },
  },
});

function employeeTabFormat(sheetId: number) {
  const cols = REPORT_COLUMNS.length;
  const dataStart = HEADER_ROW; // 0-based index of the first data row
  return [
    ...titleBar(sheetId, cols),
    merge(grid(sheetId, 1, 2, 1, 4)),
    merge(grid(sheetId, 2, 3, 1, 4)),
    cellFormat(grid(sheetId, 1, 3, 0, cols), {
      backgroundColor: SLATE, verticalAlignment: 'MIDDLE', textFormat: { fontSize: 10, bold: true },
    }, 'backgroundColor,verticalAlignment,textFormat'),
    ...[0, 4, 6].map((c) => cellFormat(grid(sheetId, 1, 3, c, c + 1), {
      textFormat: { fontSize: 9, bold: false, foregroundColor: GREY_TEXT }, horizontalAlignment: 'RIGHT',
    }, 'textFormat,horizontalAlignment')),
    ...headerRow(sheetId, HEADER_ROW - 1, cols),
    cellFormat(grid(sheetId, dataStart, 1000, 0, cols), {
      verticalAlignment: 'TOP', horizontalAlignment: 'CENTER', wrapStrategy: 'WRAP', textFormat: { fontSize: 10 },
    }, 'verticalAlignment,horizontalAlignment,wrapStrategy,textFormat'),
    cellFormat(grid(sheetId, dataStart, 1000, 6, 7), { horizontalAlignment: 'LEFT' }, 'horizontalAlignment'),
    ...colWidths(sheetId, REPORT_COLUMNS.map((c) => c.width)),
    banding(sheetId, dataStart, cols),
  ];
}

const OVERVIEW_COLUMNS = [
  { header: 'Employee', width: 200 }, { header: 'Employee ID', width: 110 }, { header: 'Department', width: 140 },
  { header: 'Designation', width: 160 }, { header: 'Reports Submitted', width: 130 },
  { header: 'Last Report', width: 120 }, { header: 'Sheet', width: 120 },
];

// ---------------------------------------------------------------- tabs

async function ensureOverview(cfg: SheetsConfig, tabs: Tab[], companyName: string) {
  if (tabs.some((t) => t.title === OVERVIEW_TITLE)) return;
  const r = await gapi(cfg, 'POST', ':batchUpdate', {
    requests: [{ addSheet: { properties: {
      title: OVERVIEW_TITLE, index: 0, tabColorStyle: { rgbColor: NAVY },
      gridProperties: { rowCount: 1000, columnCount: OVERVIEW_COLUMNS.length, frozenRowCount: 3 },
    } } }],
  });
  const sheetId: number = r.replies[0].addSheet.properties.sheetId;
  const cols = OVERVIEW_COLUMNS.length;
  await gapi(cfg, 'POST', ':batchUpdate', { requests: [
    ...titleBar(sheetId, cols),
    merge(grid(sheetId, 1, 2, 0, cols)),
    cellFormat(grid(sheetId, 1, 2, 0, cols), { textFormat: { italic: true, fontSize: 9, foregroundColor: GREY_TEXT } }, 'textFormat'),
    ...headerRow(sheetId, 2, cols),
    cellFormat(grid(sheetId, 3, 1000, 1, cols), { horizontalAlignment: 'CENTER' }, 'horizontalAlignment'),
    ...colWidths(sheetId, OVERVIEW_COLUMNS.map((c) => c.width)),
    banding(sheetId, 3, cols),
  ] });
  await writeValues(cfg, 'RAW', [
    { range: `${ref(OVERVIEW_TITLE)}!A1`, values: [[`${companyName} — Daily Work Reports`]] },
    { range: `${ref(OVERVIEW_TITLE)}!A2`, values: [['One tab per employee. Updated automatically every time someone checks out.']] },
    { range: `${ref(OVERVIEW_TITLE)}!A3`, values: [OVERVIEW_COLUMNS.map((c) => c.header)] },
  ]);
  tabs.push({ sheetId, title: OVERVIEW_TITLE, index: 0 });

  // A brand-new spreadsheet starts with an empty "Sheet1"; remove it if nothing was put there
  const blank = tabs.find((t) => /^Sheet ?1$/i.test(t.title));
  if (blank) {
    const v = await gapi(cfg, 'GET', `/values/${range(blank.title, 'A1:Z100')}`);
    if (!v.values?.length) {
      await gapi(cfg, 'POST', ':batchUpdate', { requests: [{ deleteSheet: { sheetId: blank.sheetId } }] });
      tabs.splice(tabs.indexOf(blank), 1);
    }
  }
}

/** Finds (by stored id, then by name) or creates the employee's tab; renames it if their name changed. */
async function ensureEmployeeTab(cfg: SheetsConfig, tabs: Tab[], user: ReportEmployee, companyName: string) {
  const desired = tabTitleFor(user);
  let tab = user.taskSheetTabId != null ? tabs.find((t) => t.sheetId === user.taskSheetTabId) : undefined;
  let changed = false;

  if (tab && tab.title !== desired && !tabs.some((t) => t.title === desired)) {
    await gapi(cfg, 'POST', ':batchUpdate', {
      requests: [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, title: desired }, fields: 'title' } }],
    });
    tab.title = desired;
    changed = true;
  }
  if (!tab) tab = tabs.find((t) => t.title === desired);

  if (!tab) {
    const r = await gapi(cfg, 'POST', ':batchUpdate', {
      requests: [{ addSheet: { properties: {
        title: desired, tabColorStyle: { rgbColor: ORANGE },
        gridProperties: { rowCount: 1000, columnCount: REPORT_COLUMNS.length, frozenRowCount: HEADER_ROW },
      } } }],
    });
    const sheetId: number = r.replies[0].addSheet.properties.sheetId;
    await gapi(cfg, 'POST', ':batchUpdate', { requests: employeeTabFormat(sheetId) });
    await writeValues(cfg, 'RAW', [
      { range: `${ref(desired)}!A1`, values: [[`${companyName} — Daily Work Report`]] },
      { range: `${ref(desired)}!A2`, values: [['Employee']] },
      { range: `${ref(desired)}!E2`, values: [['Employee ID']] },
      { range: `${ref(desired)}!G2`, values: [['Department']] },
      { range: `${ref(desired)}!A3`, values: [['Designation']] },
      { range: `${ref(desired)}!E3`, values: [['Reports']] },
      { range: `${ref(desired)}!G3`, values: [['Last Report']] },
      { range: `${ref(desired)}!A${HEADER_ROW}`, values: [REPORT_COLUMNS.map((c) => c.header)] },
    ]);
    const firstData = HEADER_ROW + 1;
    await writeValues(cfg, 'USER_ENTERED', [
      { range: `${ref(desired)}!F3`, values: [[`=COUNTA(A${firstData}:A)`]] },
      { range: `${ref(desired)}!H3`, values: [[`=IFERROR(INDEX(SORT(FILTER(A${firstData}:A,A${firstData}:A<>""),1,FALSE),1),"-")`]] },
    ]);
    tab = { sheetId, title: desired, index: tabs.length };
    tabs.push(tab);
    changed = true;
  }

  if (user.taskSheetTabId !== tab.sheetId) {
    await User.updateOne({ _id: user._id }, { $set: { taskSheetTabId: tab.sheetId } });
    user.taskSheetTabId = tab.sheetId;
    changed = true;
  }
  return { tab, changed };
}

/** Employee details shown above the table, refreshed on every write (names and roles change). */
const infoCells = (title: string, user: ReportEmployee) => [
  { range: `${ref(title)}!B2`, values: [[user.name]] },
  { range: `${ref(title)}!F2`, values: [[user.employeeId]] },
  { range: `${ref(title)}!H2`, values: [[user.department || '-']] },
  { range: `${ref(title)}!B3`, values: [[`${user.designation || '-'}${user.isActive === false ? '  (left company)' : ''}`]] },
];

async function refreshOverview(cfg: SheetsConfig, tabs: Tab[]) {
  const ids = tabs.map((t) => t.sheetId);
  const users = await User.find({ taskSheetTabId: { $in: ids } })
    .select('name employeeId department designation isActive taskSheetTabId').sort({ name: 1 }).lean<ReportEmployee[]>();
  const firstData = HEADER_ROW + 1;
  const plain: unknown[][] = [];
  const formulas: unknown[][] = [];
  for (const u of users) {
    const tab = tabs.find((t) => t.sheetId === u.taskSheetTabId)!;
    const t = ref(tab.title).replace(/"/g, '""');
    plain.push([u.isActive === false ? `${u.name} (left)` : u.name, u.employeeId, u.department || '-', u.designation || '-']);
    formulas.push([
      `=COUNTA(${t}!A${firstData}:A)`,
      `=IFERROR(INDEX(SORT(FILTER(${t}!A${firstData}:A,${t}!A${firstData}:A<>""),1,FALSE),1),"-")`,
      `=HYPERLINK("#gid=${tab.sheetId}","Open sheet →")`,
    ]);
  }
  await gapi(cfg, 'POST', `/values/${range(OVERVIEW_TITLE, 'A4:G1000')}:clear`, {});
  if (!users.length) return;
  const end = 3 + users.length;
  await writeValues(cfg, 'RAW', [{ range: `${ref(OVERVIEW_TITLE)}!A4:D${end}`, values: plain }]);
  await writeValues(cfg, 'USER_ENTERED', [{ range: `${ref(OVERVIEW_TITLE)}!E4:G${end}`, values: formulas }]);
}

// ---------------------------------------------------------------- public sync API

/** Writes one day report into its employee's tab (updates the row for that date, or appends it). */
export async function syncReportToSheet(reportId: string): Promise<{ ok: boolean; error?: string }> {
  const cfg = sheetsConfig();
  if (!cfg) return { ok: false, error: 'Google Sheet not configured' };
  await connectToDatabase();
  try {
    const report = await DailyTask.findById(reportId).lean();
    if (!report || !report.isDayReport) return { ok: false, error: 'Report not found' };
    const [user, att, { timezone, companyName }] = await Promise.all([
      User.findById(report.user).select('name employeeId department designation isActive taskSheetTabId').lean<ReportEmployee>(),
      Attendance.findOne({ user: report.user, date: report.date })
        .select('clockIn clockOut totalWorkMinutes workMode isWorkFromHome').lean(),
      getCompanyTimezone(),
    ]);
    if (!user) return { ok: false, error: 'Employee not found' };

    const tabs = await listTabs(cfg);
    await ensureOverview(cfg, tabs, companyName);
    const { tab, changed } = await ensureEmployeeTab(cfg, tabs, user, companyName);

    const firstData = HEADER_ROW + 1;
    const col = await gapi(cfg, 'GET', `/values/${range(tab.title, `A${firstData}:A`)}`);
    const dates: string[] = (col.values || []).map((v: string[]) => v[0]);
    const idx = dates.indexOf(report.date);
    const rowNum = firstData + (idx >= 0 ? idx : dates.length);

    await writeValues(cfg, 'RAW', [
      { range: `${ref(tab.title)}!A${rowNum}:H${rowNum}`, values: [buildRow(report, att, timezone)] },
      ...infoCells(tab.title, user),
    ]);
    if (changed) await refreshOverview(cfg, tabs);

    await DailyTask.updateOne({ _id: report._id }, { $set: { sheetSyncedAt: new Date(), sheetSyncError: null } });
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Google Sheets sync failed';
    await DailyTask.updateOne({ _id: reportId }, { $set: { sheetSyncError: error.slice(0, 300) } }).catch(() => {});
    console.error('[sheets] report sync failed:', error);
    return { ok: false, error };
  }
}

/** Rewrites every employee tab from the database (sorted by date) and the Overview. */
export async function rebuildSheet(): Promise<{ employees: number; reports: number }> {
  const cfg = sheetsConfig();
  if (!cfg) throw new Error('Google Sheet not configured');
  await connectToDatabase();
  const { companyName } = await getCompanyTimezone();
  const { employees } = await loadReportsByEmployee();
  const tabs = await listTabs(cfg);
  await ensureOverview(cfg, tabs, companyName);

  let reports = 0;
  const firstData = HEADER_ROW + 1;
  for (const { user, rows, reportIds } of employees) {
    const { tab } = await ensureEmployeeTab(cfg, tabs, user, companyName);
    await gapi(cfg, 'POST', `/values/${range(tab.title, `A${firstData}:H`)}:clear`, {});
    const data: { range: string; values: unknown[][] }[] = [...infoCells(tab.title, user)];
    if (rows.length) {
      data.push({ range: `${ref(tab.title)}!A${firstData}:H${firstData + rows.length - 1}`, values: rows as ReportRow[] });
    }
    await writeValues(cfg, 'RAW', data);
    await DailyTask.updateMany({ _id: { $in: reportIds } }, { $set: { sheetSyncedAt: new Date(), sheetSyncError: null } });
    reports += rows.length;
  }
  await refreshOverview(cfg, tabs);
  return { employees: employees.length, reports };
}

/** Pushes reports that have not reached the sheet yet (e.g. submitted before setup, or after a Google outage). */
export async function syncPendingReports(): Promise<{ synced: number; failed: number; rebuilt?: boolean }> {
  await connectToDatabase();
  const pending = await DailyTask.find({ isDayReport: true, sheetSyncedAt: null }).select('_id').sort({ date: 1 }).lean();
  if (pending.length > 15) {
    const r = await rebuildSheet();
    return { synced: r.reports, failed: 0, rebuilt: true };
  }
  let synced = 0;
  let failed = 0;
  for (const p of pending) {
    const r = await syncReportToSheet(String(p._id));
    if (r.ok) synced++; else failed++;
  }
  return { synced, failed };
}
