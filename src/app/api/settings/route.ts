import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import CompanySettings from '@/models/CompanySettings';
import { clearSettingsCache } from '@/lib/settingsCache';
import { isValidDateParam } from '@/lib/attendanceUtils';

export async function GET() {
  try {
    await connectToDatabase();
    let settings = await CompanySettings.findOne();
    if (!settings) {
      settings = await CompanySettings.create({
        companyName: 'Skyland Corporation',
        officeStartTime: '09:00',
        officeEndTime: '18:00',
        gracePeriodMinutes: 15,
        halfDayThresholdHours: 4,
        fullDayThresholdHours: 8,
        timezone: 'Asia/Karachi',
        allowedFreeLeaves: 1,
        allowedFreeHalfLeaves: 1,
        salaryCalculationDays: 30,
        taxDeductionEnabled: true,
        taxCalculationMode: 'FBR_SLABS',
        taxYear: '2026-27',
        taxExemptionThreshold: 50000,
        taxRate: 2.5,
      });
    }

    // Signed-out visitors (login page) only need branding, not payroll/tax policy
    const session = await getSession();
    if (!session) {
      return NextResponse.json({
        success: true,
        settings: {
          companyName: settings.companyName,
          portalTitle: settings.portalTitle,
          portalTagline: settings.portalTagline,
          timezone: settings.timezone,
        },
      });
    }

    return NextResponse.json({ success: true, settings });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error fetching settings';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session || !['developer', 'admin', 'ceo'].includes(session.role)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Only Administration can modify company settings' },
        { status: 403 }
      );
    }

    const body = await req.json();
    await connectToDatabase();

    let settings = await CompanySettings.findOne();
    if (!settings) {
      settings = new CompanySettings();
    }

    if (body.companyName !== undefined) settings.companyName = body.companyName;
    if (body.portalTitle !== undefined) settings.portalTitle = body.portalTitle;
    if (body.portalTagline !== undefined) settings.portalTagline = body.portalTagline;
    if (body.officeStartTime !== undefined) settings.officeStartTime = body.officeStartTime;
    if (body.officeEndTime !== undefined) settings.officeEndTime = body.officeEndTime;
    if (body.gracePeriodMinutes !== undefined) settings.gracePeriodMinutes = Number(body.gracePeriodMinutes);
    if (body.halfDayThresholdHours !== undefined) settings.halfDayThresholdHours = Number(body.halfDayThresholdHours);
    if (body.fullDayThresholdHours !== undefined) settings.fullDayThresholdHours = Number(body.fullDayThresholdHours);
    if (body.timezone !== undefined) settings.timezone = body.timezone;
    if (body.allowedFreeLeaves !== undefined) settings.allowedFreeLeaves = Number(body.allowedFreeLeaves);
    if (body.allowedFreeHalfLeaves !== undefined) settings.allowedFreeHalfLeaves = Number(body.allowedFreeHalfLeaves);
    if (body.salaryCalculationDays !== undefined) settings.salaryCalculationDays = Number(body.salaryCalculationDays) || 30;
    if (body.taxDeductionEnabled !== undefined) settings.taxDeductionEnabled = Boolean(body.taxDeductionEnabled);
    if (body.taxCalculationMode !== undefined) settings.taxCalculationMode = body.taxCalculationMode === 'FLAT_RATE' ? 'FLAT_RATE' : 'FBR_SLABS';
    if (body.taxYear !== undefined) settings.taxYear = String(body.taxYear);
    if (body.taxExemptionThreshold !== undefined) settings.taxExemptionThreshold = Math.max(0, Number(body.taxExemptionThreshold) || 0);
    if (body.taxRate !== undefined) settings.taxRate = Math.max(0, Number(body.taxRate) || 0);
    if (body.countUnmarkedDaysAsAbsent !== undefined) settings.countUnmarkedDaysAsAbsent = Boolean(body.countUnmarkedDaysAsAbsent);
    if (body.unmarkedAbsenceStartDate !== undefined) {
      const d = String(body.unmarkedAbsenceStartDate).trim();
      if (!isValidDateParam(d)) {
        return NextResponse.json({ success: false, error: 'Unmarked-absence start date must be YYYY-MM-DD' }, { status: 400 });
      }
      settings.unmarkedAbsenceStartDate = d;
    }
    if (body.companyHolidays !== undefined) {
      if (!Array.isArray(body.companyHolidays) || !body.companyHolidays.every((d: unknown) => typeof d === 'string' && isValidDateParam(d))) {
        return NextResponse.json({ success: false, error: 'Company holidays must be a list of YYYY-MM-DD dates' }, { status: 400 });
      }
      settings.companyHolidays = Array.from(new Set<string>(body.companyHolidays)).sort();
    }

    await settings.save();
    clearSettingsCache();

    return NextResponse.json({
      success: true,
      message: 'Company settings updated successfully',
      settings,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error updating settings';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
