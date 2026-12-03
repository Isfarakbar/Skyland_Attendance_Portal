import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import CompanySettings from '@/models/CompanySettings';
import { getTodayDateString, DEFAULT_TIMEZONE, isValidMonthParam } from '@/lib/attendanceUtils';
import { computeEmployeePayroll, loadPayrollData } from '@/lib/payroll';
import { createWorkbook, addJsonSheet, addRowsSheet, workbookToBuffer } from '@/lib/excel';

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const settings = await CompanySettings.findOne().lean();
    const timezone = settings?.timezone || DEFAULT_TIMEZONE;
    const currentMonthStr = getTodayDateString(new Date(), timezone).substring(0, 7);
    const rawMonth = searchParams.get('month');
    const month = rawMonth && isValidMonthParam(rawMonth) ? rawMonth : currentMonthStr;
    const requestedUserId = searchParams.get('userId');

    const isManagement = ['developer', 'admin', 'ceo', 'manager'].includes(session.role);

    // If regular employee, only allow self export
    if (!isManagement && requestedUserId && requestedUserId !== session.userId) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const targetUserId = !isManagement ? session.userId : (requestedUserId || null);

    const todayStr = getTodayDateString(new Date(), timezone);
    const { employees, recordsByUser } = await loadPayrollData({
      month,
      targetUserId,
      settings,
      extraUserFields: 'bankName accountNumber iban cnic',
    });
    const payroll = employees.map((emp) =>
      computeEmployeePayroll(emp, recordsByUser.get(String(emp._id)) || [], settings, month, todayStr)
    );

    const payrollRows = payroll.map((p) => ({
      'Employee ID': p.employeeId,
      'Full Name': p.name,
      'Department': p.department,
      'Designation': p.designation,
      'Status': p.isActive ? 'Active' : `Left${p.exitDate ? ' ' + new Date(p.exitDate).toISOString().substring(0, 10) : ''}`,
      'Base Salary (PKR)': p.baseSalary,
      'Present Days': p.presentDays,
      'Late Arrivals (Count)': p.lateDays,
      'Total Offs': p.totalOffs,
      'Unmarked Days (Counted as Off)': p.unmarkedDays,
      'Allowed Offs (Free)': p.allowedOffs,
      'Excess Offs': p.excessOffs,
      'Total Half Leaves': p.totalHalfLeaves,
      'Allowed Half Leaves (Free)': p.allowedHalfLeaves,
      'Excess Half Leaves': p.excessHalfLeaves,
      'Annual Leave Balance': p.remainingLeaveBalance,
      'Cumulative Accrued Leaves': p.cumulativeAccruedLeaves,
      'Daily Rate (PKR)': p.dailyRate,
      'Days Not Employed': p.notEmployedDays,
      'Pro-rata Deduction (PKR)': p.prorationDeduction,
      'Leave Deductions (PKR)': p.leaveDeduction,
      'Taxable Income (PKR)': p.taxableIncome,
      'Annualized Taxable (PKR)': p.taxAnnual ? Math.round(p.taxableIncome * 12) : 0,
      'Applicable Tax Slab': p.taxSlab ? `Slab ${p.taxSlab} (${(p.taxMarginalRate * 100).toFixed(0)}%)` : (p.taxModeUsed === 'EXEMPT' ? 'Exempt (0%)' : 'Tax-Free / N/A'),
      'Annual Income Tax (PKR)': p.taxAnnual,
      'Monthly Tax Withheld (PKR)': p.taxDeduction,
      'Total Deductions (PKR)': p.totalDeduction,
      'Net Take-Home Pay (PKR)': p.netSalary,
      'WFH Days': p.wfhDays ?? 0,
      'Rostered Offs': p.rosteredOffs ?? 0,
      'Concession Days (Waived)': p.concessionDays ?? 0,
    }));

    const wb = createWorkbook();

    // Default column widths for tabular salary sheet
    const summaryColWidths = [15, 24, 24, 22, 16, 18, 14, 22, 14, 28, 20, 14, 18, 24, 18, 20, 24, 16, 18, 24, 22, 22, 24, 24, 24, 24, 22, 24, 12, 14, 22];

    // If exporting for a single employee, generate an executive Corporate Payslip Dossier as Sheet 1
    if (targetUserId && employees.length === 1) {
      const emp = employees[0];
      const p = payrollRows[0];
      const calc = payroll[0];
      const salaryDays = typeof settings?.salaryCalculationDays === 'number' && settings.salaryCalculationDays > 0 ? settings.salaryCalculationDays : 30;
      const monthParts = month.split('-');
      const monthDate = new Date(parseInt(monthParts[0]), parseInt(monthParts[1]) - 1, 1);
      const monthName = monthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      const joinDateStr = (emp as any).joinDate
        ? new Date((emp as any).joinDate).toLocaleDateString('en-GB')
        : 'N/A';
      const empOffDays: number[] = Array.isArray((emp as any).weeklyOffDays) && (emp as any).weeklyOffDays.length > 0
        ? (emp as any).weeklyOffDays
        : [0, 6];
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const offDaysStr = empOffDays.map((d: number) => dayNames[d] || d).join(', ') || 'Sun';
      const workModeStr = (emp as any).workMode === 'WFH'
        ? 'Work From Home'
        : ((emp as any).workMode === 'FIELD' ? 'Field / On-Site' : 'In-Office');
      const wfhDays = p['WFH Days'] ?? 0;
      const rosteredOffs = p['Rostered Offs'] ?? 0;

      // Structured official payslip layout
      const payslipSheetData: (string | number)[][] = [
        ['SKYLAND ENERGY (PVT) LIMITED'],
        ['OFFICIAL MONTHLY SALARY PAYSLIP'],
        [`Pay Period: ${monthName} | Generated: ${new Date().toLocaleDateString('en-GB')}`],
        [''],
        ['EMPLOYEE INFORMATION', '', 'BANKING & DISBURSEMENT', ''],
        ['Employee ID:', p['Employee ID'], 'Bank Name:', (emp as any).bankName || 'Standard Chartered'],
        ['Employee Name:', p['Full Name'], 'Account Number:', (emp as any).accountNumber ? `••••${String((emp as any).accountNumber).slice(-4)}` : 'On File'],
        ['Department:', p['Department'], 'IBAN:', (emp as any).iban || 'On File'],
        ['Designation:', p['Designation'], 'Payment Mode:', 'Direct Bank Transfer / Auto-Credit'],
        ['Joining Date:', joinDateStr, 'Primary Work Mode:', workModeStr],
        ['Email:', emp.email, 'Currency:', 'PKR (Pakistani Rupee)'],
        [''],
        ['ATTENDANCE & TIME REGISTER', '', 'LEAVE & ROSTER POLICY METRICS', ''],
        ['Salary Divisor Days:', salaryDays, 'Free Offs Allowed:', p['Allowed Offs (Free)']],
        ['Present Days:', p['Present Days'], 'Weekly Off Days (Approved):', offDaysStr],
        ['WFH Days (Remote):', wfhDays, 'Approved Weekly Offs Taken:', `${rosteredOffs} (No Deduction)`],
        ['Late Arrivals (Count):', `${p['Late Arrivals (Count)']} (No Penalty)`, 'Excess Offs (Deducted):', p['Excess Offs']],
        ['Free Half Leaves Allowed:', p['Allowed Half Leaves (Free)'], 'Total Half Leaves Taken:', p['Total Half Leaves']],
        ['Excess Half Leaves (Deducted):', p['Excess Half Leaves'], 'Daily Wage Divisor Rate:', `PKR ${p['Daily Rate (PKR)']}`],
        [''],
        ['ITEMIZED EARNINGS & DEDUCTIONS BREAKDOWN', '', '', ''],
        ['Line Item Component', 'Category', 'Calculation / Policy Basis', 'Amount (PKR)'],
        ['Basic Monthly Salary', 'Earnings', 'Contracted Monthly Base Wage', p['Base Salary (PKR)']],
        ['Gross Earnings Subtotal', 'Earnings', 'Base contracted remuneration', p['Base Salary (PKR)']],
        ['Pro-rata Deduction (Not Employed)', 'Deductions', `${calc.notEmployedDays} of ${calc.daysInMonth} calendar day(s) before joining / after exit`, calc.prorationDeduction],
        ['Excess Unpaid Offs Deduction', 'Deductions', `${p['Excess Offs']} excess off(s) × PKR ${p['Daily Rate (PKR)']} (incl. ${calc.unmarkedDays} unmarked day(s))`, calc.offDeduction],
        ['Excess Half Leaves Deduction', 'Deductions', `${p['Excess Half Leaves']} excess half leave(s) × PKR ${calc.halfDayRate}`, calc.halfLeaveDeduction],
        ['Total Attendance Deductions', 'Deductions', 'Offs & Half Leaves exceeding free quota', p['Leave Deductions (PKR)']],
        ['FBR Income Tax Withholding', 'Deductions', String(p['Applicable Tax Slab']), p['Monthly Tax Withheld (PKR)']],
        ['Total Deductions Subtotal', 'Deductions', 'Pro-rata + Attendance + Income Tax', p['Total Deductions (PKR)']],
        [''],
        ['FINAL REMUNERATION', '', '', ''],
        ['NET TAKE-HOME SALARY PAYABLE', 'NET PAY', 'Gross Earnings - Total Deductions', p['Net Take-Home Pay (PKR)']],
        [''],
        ['CONFIDENTIALITY & AUDIT NOTICE:'],
        ['This salary slip is computer-generated by Skyland Energy Portal and serves as an official receipt of monthly remuneration.'],
        ['All calculations adhere strictly to company HR policy: Online platform launched on October 1, 2026; 18 annual leaves (1 full day & 1 half leave per active month carry-forward), 10% salary pre-tax relief with FBR tax slabs, and zero financial penalty for late arrivals.'],
      ];

      addRowsSheet(wb, 'Official Payslip', payslipSheetData, [32, 28, 42, 22]);

      // Sheet 2: Daily Attendance Log
      const userAtt = recordsByUser.get(String(emp._id)) || [];
      const dailyRows = userAtt.map((att) => {
        let inTime = '';
        let outTime = '';
        if (att.clockIn) {
          try {
            inTime = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(att.clockIn));
          } catch {
            inTime = '';
          }
        }
        if (att.clockOut) {
          try {
            outTime = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(att.clockOut));
          } catch {
            outTime = '';
          }
        }

        return {
          'Date': att.date,
          'Status': att.status,
          'Work Mode': (att.workMode === 'WFH' || (att as any).isWorkFromHome) ? 'Work From Home' : 'Office/On-Site',
          'Time In': inTime,
          'Time Out': outTime,
          'Work Duration (Mins)': att.totalWorkMinutes || 0,
          'Notes': att.notes || '',
        };
      });

      addJsonSheet(wb, 'Daily Attendance Log', dailyRows, [14, 14, 16, 12, 12, 20, 30]);

      // Sheet 3: Structured Ledger Data
      addJsonSheet(wb, 'Ledger Data', payrollRows, summaryColWidths);
    } else {
      // Company-wide export: Summary sheet with auto-sized columns
      addJsonSheet(wb, 'Salary Sheet', payrollRows, summaryColWidths);
    }

    const buffer = await workbookToBuffer(wb);

    const fileName = targetUserId && employees.length === 1
      ? `Salary_${employees[0].name.replace(/\s+/g, '_')}_${month}.xlsx`
      : `Skyland_Salary_Sheet_${month}.xlsx`;

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error exporting salary sheet';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
