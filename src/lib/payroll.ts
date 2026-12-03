/**
 * Single source of truth for payroll / leave-quota calculations.
 *
 * Used by /api/payroll, /api/export/salary and /api/employees/[id]/overview so the
 * salary sheet, the Excel export and the employee profile can never disagree.
 */
import User from '@/models/User';
import Attendance from '@/models/Attendance';
import { resolvePayrollTax } from '@/lib/taxCalculator';

// Online Portal Launch Date: October 1, 2026.
// All deductions and records prior to October were settled manually offline.
export const PORTAL_INCEPTION_DATE = '2026-10-01';
const PORTAL_INCEPTION_YEAR = 2026;
const PORTAL_INCEPTION_MONTH = 10;

export const NON_PAYROLL_ROLES = ['admin', 'developer', 'ceo'];

export interface PayrollRecord {
  userId: string;
  name: string;
  employeeId: string;
  email: string;
  department: string;
  designation: string;
  workMode?: string;
  weeklyOffDays?: number[];
  weeklyHalfDays?: number[];
  joinDate?: Date | string;
  exitDate?: Date | string | null;
  isActive: boolean;
  baseSalary: number;
  dailyRate: number;
  halfDayRate: number;
  presentDays: number;
  lateDays: number;
  wfhDays?: number;
  rosteredOffs?: number;
  concessionDays?: number;
  /** Past working days with no attendance record at all, counted as offs (included in totalOffs). */
  unmarkedDays: number;
  totalOffs: number;
  allowedOffs: number;
  excessOffs: number;
  totalHalfLeaves: number;
  allowedHalfLeaves: number;
  excessHalfLeaves: number;
  yearlyQuota: number;
  cumulativeAccruedLeaves: number;
  priorCarryForwardLeaves: number;
  leaveAllowanceThisMonth: number;
  currentMonthLeavesTaken: number;
  totalYearLeavesTaken: number;
  excessLeaves: number;
  remainingLeaveBalance: number;
  /** Calendar days of this month before joining / after exit. */
  notEmployedDays: number;
  daysInMonth: number;
  prorationDeduction: number;
  offDeduction: number;
  halfLeaveDeduction: number;
  leaveDeduction: number;
  taxableIncome: number;
  taxDeduction: number;
  taxAnnual: number;
  taxMarginalRate: number;
  taxSlab?: number | null;
  taxModeUsed?: string;
  taxDescription?: string;
  totalDeduction: number;
  netSalary: number;
}

type LeanSettings = Record<string, any> | null | undefined;
type LeanEmployee = Record<string, any>;
type LeanAttendance = Record<string, any>;

const toDateStr = (d: unknown): string | null => {
  if (!d) return null;
  const date = new Date(d as string);
  return isNaN(date.getTime()) ? null : date.toISOString().substring(0, 10);
};

const dayOfWeekOf = (dateStr: string): number => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const addDays = (dateStr: string, n: number): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().substring(0, 10);
};

export function monthBounds(month: string) {
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    year: y,
    monthNum: m,
    daysInMonth,
    monthStart: `${month}-01`,
    monthEnd: `${month}-${String(daysInMonth).padStart(2, '0')}`,
  };
}

/** Records that only carry an employee note are not real attendance marks. */
export function isNoteOnlyRecord(rec: LeanAttendance): boolean {
  return Boolean(rec.isNoteOnly) && !rec.clockIn && !rec.hasConcession;
}

/**
 * Computes one employee's payroll for `month` from their attendance records of the
 * payroll year (inception or Jan 1 → end of month).
 *
 * @param todayStr today's date (YYYY-MM-DD) in the company timezone; days from today
 *                 onward are never treated as unmarked absences.
 */
export function computeEmployeePayroll(
  emp: LeanEmployee,
  records: LeanAttendance[],
  settings: LeanSettings,
  month: string,
  todayStr: string
): PayrollRecord {
  const { year: currentYear, monthNum: currentMonthNum, daysInMonth, monthStart, monthEnd } = monthBounds(month);

  const empOffDays: number[] = Array.isArray(emp.weeklyOffDays) && emp.weeklyOffDays.length > 0 ? emp.weeklyOffDays : [0, 6];
  const empHalfDays: number[] = Array.isArray(emp.weeklyHalfDays) ? emp.weeklyHalfDays : [];

  const joinDateStr = toDateStr(emp.joinDate);
  const exitDateStr = toDateStr(emp.exitDate);

  // Cumulative yearly leave accrual. For 2026 the baseline begins in October.
  const baselineStartMonth = currentYear === PORTAL_INCEPTION_YEAR ? PORTAL_INCEPTION_MONTH : 1;
  let startMonth = baselineStartMonth;
  if (joinDateStr) {
    const joinYear = Number(joinDateStr.substring(0, 4));
    const joinMonth = Number(joinDateStr.substring(5, 7));
    if (joinYear === currentYear) startMonth = Math.max(baselineStartMonth, joinMonth);
    else if (joinYear > currentYear) startMonth = currentMonthNum + 1; // Future hire
  }

  const freeOffsPerMonth = typeof settings?.allowedFreeLeaves === 'number' ? settings.allowedFreeLeaves : 1;
  const freeHalfLeavesPerMonth = typeof settings?.allowedFreeHalfLeaves === 'number' ? settings.allowedFreeHalfLeaves : 1;
  const monthlyLeaveQuota = freeOffsPerMonth + freeHalfLeavesPerMonth * 0.5;
  const yearlyQuota = monthlyLeaveQuota * 12;
  const activeMonthsInYear = Math.max(0, currentMonthNum - startMonth + 1);
  const cumulativeAccruedLeaves = Math.min(yearlyQuota, activeMonthsInYear * monthlyLeaveQuota);

  let presentDays = 0;
  let lateDays = 0;
  let totalOffs = 0;
  let totalHalfLeaves = 0;
  let rosteredOffs = 0;
  let concessionDays = 0;
  let wfhDays = 0;
  let unmarkedDays = 0;
  let pastOffsTaken = 0;
  let pastHalfLeavesTaken = 0;
  let pastLeavesTaken = 0;

  const markedDates = new Set<string>();
  const holidays = new Set<string>(Array.isArray(settings?.companyHolidays) ? settings.companyHolidays : []);

  for (const rec of records) {
    if (rec.date < PORTAL_INCEPTION_DATE) continue;
    if (rec.date > monthEnd) continue;
    if (joinDateStr && rec.date < joinDateStr) continue;
    if (exitDateStr && rec.date > exitDateStr) continue;
    if (isNoteOnlyRecord(rec)) continue; // treated as an unmarked day below

    markedDates.add(rec.date);

    const dayOfWeek = dayOfWeekOf(rec.date);
    // Company holidays behave like a rostered off day: no penalty for being off
    const isScheduledOff = empOffDays.includes(dayOfWeek) || holidays.has(rec.date);
    const isScheduledHalfDay = empHalfDays.includes(dayOfWeek) || holidays.has(rec.date);
    const isCurrentMonth = rec.date.startsWith(month);
    const hasConcession = Boolean(rec.hasConcession);

    if (isCurrentMonth) {
      if (rec.workMode === 'WFH' || rec.isWorkFromHome || rec.status === 'WFH') wfhDays++;

      if (rec.status === 'PRESENT' || rec.status === 'WFH') {
        presentDays++;
      } else if (rec.status === 'LATE') {
        lateDays++;
        presentDays++; // Present, recorded as late (no financial penalty)
      } else if (rec.status === 'HALF_LEAVE' || rec.status === 'HALF_DAY') {
        if (!isScheduledHalfDay) {
          if (hasConcession) concessionDays += 0.5;
          else totalHalfLeaves++;
        }
      } else if (rec.status === 'OFF' || rec.status === 'ABSENT' || rec.status === 'ON_LEAVE') {
        if (isScheduledOff) rosteredOffs++;
        else if (hasConcession) concessionDays += 1;
        else totalOffs++;
      }
    } else if (rec.status === 'HALF_LEAVE' || rec.status === 'HALF_DAY') {
      if (!isScheduledHalfDay && !hasConcession) {
        pastHalfLeavesTaken += 1;
        pastLeavesTaken += 0.5;
      }
    } else if (rec.status === 'OFF' || rec.status === 'ABSENT' || rec.status === 'ON_LEAVE') {
      if (!isScheduledOff && !hasConcession) {
        pastOffsTaken += 1;
        pastLeavesTaken += 1;
      }
    }
  }

  // Unmarked working days (no punch, no desk-register entry, no leave) count as offs.
  if (settings?.countUnmarkedDaysAsAbsent !== false) {
    const yearStart = currentYear === PORTAL_INCEPTION_YEAR ? PORTAL_INCEPTION_DATE : `${currentYear}-01-01`;
    const policyStart = typeof settings?.unmarkedAbsenceStartDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(settings.unmarkedAbsenceStartDate)
      ? settings.unmarkedAbsenceStartDate
      : PORTAL_INCEPTION_DATE;
    let from = [yearStart, policyStart, PORTAL_INCEPTION_DATE, joinDateStr || yearStart].sort().pop()!;
    const yesterday = addDays(todayStr, -1);
    const to = [monthEnd, yesterday, exitDateStr || monthEnd].sort()[0];

    for (; from <= to; from = addDays(from, 1)) {
      if (markedDates.has(from)) continue;
      if (empOffDays.includes(dayOfWeekOf(from)) || holidays.has(from)) continue;
      if (from.startsWith(month)) {
        totalOffs++;
        unmarkedDays++;
      } else {
        pastOffsTaken += 1;
        pastLeavesTaken += 1;
      }
    }
  }

  const baseSalary = typeof emp.baseSalary === 'number' && emp.baseSalary > 0 ? emp.baseSalary : 30000;
  const salaryDays = typeof settings?.salaryCalculationDays === 'number' && settings.salaryCalculationDays > 0 ? settings.salaryCalculationDays : 30;
  const dailyRate = Math.round(baseSalary / salaryDays);
  const halfDayRate = Math.round(dailyRate / 2);

  // Cumulative quota & carry-forward
  const allowedOffs = Math.max(0, freeOffsPerMonth * activeMonthsInYear - pastOffsTaken);
  const allowedHalfLeaves = Math.max(0, freeHalfLeavesPerMonth * activeMonthsInYear - pastHalfLeavesTaken);

  const rawUnusedOffs = Math.max(0, allowedOffs - totalOffs);
  const rawUnusedHalfLeaves = Math.max(0, allowedHalfLeaves - totalHalfLeaves);
  let excessOffs = Math.max(0, totalOffs - allowedOffs);
  let excessHalfLeaves = Math.max(0, totalHalfLeaves - allowedHalfLeaves);

  // Cross-category adjustment: unused half leaves cover excess offs (1 half = 0.5 day)...
  if (rawUnusedHalfLeaves > 0 && excessOffs > 0) {
    excessOffs -= Math.min(excessOffs, rawUnusedHalfLeaves * 0.5);
  }
  // ...and unused offs cover excess half leaves (1 off = 2 halves)
  if (rawUnusedOffs > 0 && excessHalfLeaves > 0) {
    excessHalfLeaves -= Math.min(excessHalfLeaves, rawUnusedOffs * 2);
  }

  // Fractional excess days (e.g. 3.5) = 3 full days + 1 half day
  const offDeduction = Math.floor(excessOffs) * dailyRate + (excessOffs % 1 !== 0 ? halfDayRate : 0);
  const halfLeaveDeduction = excessHalfLeaves * halfDayRate;
  const leaveDeduction = offDeduction + halfLeaveDeduction;

  const currentMonthLeavesTaken = totalOffs + totalHalfLeaves * 0.5;
  const totalYearLeavesTaken = pastLeavesTaken + currentMonthLeavesTaken;
  const remainingLeaveBalance = Math.max(0, cumulativeAccruedLeaves - totalYearLeavesTaken);
  const excessLeaves = Math.max(0, totalYearLeavesTaken - cumulativeAccruedLeaves);
  const priorCarryForwardLeaves = Math.max(0, Math.max(0, activeMonthsInYear - 1) * monthlyLeaveQuota - pastLeavesTaken);
  const leaveAllowanceThisMonth = allowedOffs + allowedHalfLeaves * 0.5;

  // Pro-rate the month for mid-month joiners and leavers (calendar days not employed).
  let notEmployedDays = 0;
  if (joinDateStr && joinDateStr > monthStart) {
    notEmployedDays += Math.min(daysInMonth, Math.round((Date.parse(joinDateStr) - Date.parse(monthStart)) / 86400000));
  }
  if (exitDateStr && exitDateStr < monthEnd) {
    notEmployedDays += Math.min(daysInMonth, Math.round((Date.parse(monthEnd) - Date.parse(exitDateStr)) / 86400000));
  }
  notEmployedDays = Math.min(daysInMonth, notEmployedDays);

  // Months before portal launch were settled offline: no automated deductions.
  const isPreInceptionMonth = month < PORTAL_INCEPTION_DATE.substring(0, 7);
  const prorationDeduction = isPreInceptionMonth ? 0 : Math.round((baseSalary * notEmployedDays) / daysInMonth);
  const effectiveOffDeduction = isPreInceptionMonth ? 0 : offDeduction;
  const effectiveHalfLeaveDeduction = isPreInceptionMonth ? 0 : halfLeaveDeduction;
  const effectiveLeaveDeduction = isPreInceptionMonth ? 0 : leaveDeduction;

  // Tax on the salary actually earned this month
  const taxableIncome = Math.max(0, baseSalary - prorationDeduction);
  const taxResult = resolvePayrollTax({
    monthlyTaxableIncome: taxableIncome,
    companySettings: settings as any,
    employeeTaxSettings: emp.taxSettings,
  });
  const taxDeduction = taxResult.monthlyTax;
  const totalDeduction = prorationDeduction + effectiveLeaveDeduction + taxDeduction;
  const netSalary = Math.max(0, baseSalary - totalDeduction);

  return {
    userId: String(emp._id),
    name: emp.name,
    employeeId: emp.employeeId,
    email: emp.email,
    department: emp.department,
    designation: emp.designation,
    workMode: emp.workMode || 'OFFICE',
    weeklyOffDays: empOffDays,
    weeklyHalfDays: empHalfDays,
    joinDate: emp.joinDate,
    exitDate: emp.exitDate ?? null,
    isActive: emp.isActive !== false,
    baseSalary,
    dailyRate,
    halfDayRate,
    presentDays,
    lateDays,
    wfhDays,
    rosteredOffs,
    concessionDays,
    unmarkedDays,
    totalOffs,
    allowedOffs,
    excessOffs: isPreInceptionMonth ? 0 : excessOffs,
    totalHalfLeaves,
    allowedHalfLeaves,
    excessHalfLeaves: isPreInceptionMonth ? 0 : excessHalfLeaves,
    yearlyQuota,
    cumulativeAccruedLeaves,
    priorCarryForwardLeaves,
    leaveAllowanceThisMonth,
    currentMonthLeavesTaken,
    totalYearLeavesTaken,
    excessLeaves,
    remainingLeaveBalance,
    notEmployedDays,
    daysInMonth,
    prorationDeduction,
    offDeduction: effectiveOffDeduction,
    halfLeaveDeduction: effectiveHalfLeaveDeduction,
    leaveDeduction: effectiveLeaveDeduction,
    taxableIncome,
    taxDeduction,
    taxAnnual: taxResult.annualTax,
    taxMarginalRate: taxResult.marginalRate,
    taxSlab: taxResult.applicableSlabNumber,
    taxModeUsed: taxResult.taxModeUsed,
    taxDescription: taxResult.description,
    totalDeduction,
    netSalary,
  };
}

const PAYROLL_USER_FIELDS =
  '_id name email employeeId department designation baseSalary role taxSettings workMode weeklyOffDays weeklyHalfDays joinDate exitDate isActive';

/**
 * Loads employees on the payroll for `month` (active staff, plus staff who left during or
 * after that month, minus people who had not joined yet) with their attendance records.
 */
export async function loadPayrollData(opts: {
  month: string;
  targetUserId?: string | null;
  settings: LeanSettings;
  extraUserFields?: string;
}) {
  const { month, targetUserId, settings, extraUserFields } = opts;
  const { year, monthStart, monthEnd } = monthBounds(month);

  const userQuery: Record<string, unknown> = {
    $and: [
      { $or: [{ isActive: true }, { exitDate: { $gte: new Date(`${monthStart}T00:00:00Z`) } }] },
      { $or: [{ joinDate: null }, { joinDate: { $lte: new Date(`${monthEnd}T23:59:59Z`) } }] },
    ],
  };
  if (targetUserId) userQuery._id = targetUserId;
  else userQuery.role = { $nin: NON_PAYROLL_ROLES };

  const employees = (await User.find(userQuery)
    .select(`${PAYROLL_USER_FIELDS}${extraUserFields ? ' ' + extraUserFields : ''}`)
    .lean()) as LeanEmployee[];

  const registerOrder: string[] = settings?.deskRegisterOrder || [];
  const orderMap = new Map(registerOrder.map((id: string, idx: number) => [String(id), idx]));
  employees.sort((a, b) => {
    const hasA = orderMap.has(String(a._id));
    const hasB = orderMap.has(String(b._id));
    if (hasA && hasB) return orderMap.get(String(a._id))! - orderMap.get(String(b._id))!;
    if (hasA) return -1;
    if (hasB) return 1;
    return String(a.name).localeCompare(String(b.name));
  });

  const effectiveStartDate = year === PORTAL_INCEPTION_YEAR ? PORTAL_INCEPTION_DATE : `${year}-01-01`;
  const attendanceRecords = (await Attendance.find({
    date: { $gte: effectiveStartDate, $lte: monthEnd },
    user: targetUserId ? targetUserId : { $in: employees.map((e) => e._id) },
  })
    .sort({ date: 1 })
    .lean()) as LeanAttendance[];

  const recordsByUser = new Map<string, LeanAttendance[]>();
  for (const record of attendanceRecords) {
    const uId = String(record.user);
    if (!recordsByUser.has(uId)) recordsByUser.set(uId, []);
    recordsByUser.get(uId)!.push(record);
  }

  return { employees, recordsByUser };
}

export function summarizePayroll(payroll: PayrollRecord[]) {
  const sum = (fn: (p: PayrollRecord) => number) => payroll.reduce((s, p) => s + fn(p), 0);
  return {
    totalEmployees: payroll.length,
    totalBaseSalary: sum((p) => p.baseSalary),
    totalProrationDeductions: sum((p) => p.prorationDeduction),
    totalLeaveDeductions: sum((p) => p.leaveDeduction),
    totalTaxDeductions: sum((p) => p.taxDeduction),
    totalDeductions: sum((p) => p.totalDeduction),
    totalPayroll: sum((p) => p.netSalary),
  };
}
