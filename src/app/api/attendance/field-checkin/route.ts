import { NextRequest, NextResponse, after } from 'next/server';
import { getSession } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import Attendance from '@/models/Attendance';
import User from '@/models/User';
import CompanySettings from '@/models/CompanySettings';
import { getCachedSettings } from '@/lib/settingsCache';
import DailyTask from '@/models/DailyTask';
import { normalizeReport, validateReport } from '@/lib/taskReportRules';
import { checkGpsAccuracy } from '@/lib/locationRules';
import { isSheetsConfigured, syncReportToSheet } from '@/lib/googleSheets';
import { getTodayDateString, evaluateAttendanceStatus, DEFAULT_TIMEZONE, calculateWorkMinutes, calculateBreakMinutes } from '@/lib/attendanceUtils';

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { latitude, longitude, accuracy, siteName, notes, action, workMode, taskReport } = await req.json().catch(() => ({}));

    // The work report is optional at check-out; employees can add or edit it later
    const reportText = typeof taskReport === 'string' ? normalizeReport(taskReport) : '';
    if (action === 'check-out' && reportText) {
      const reportError = validateReport(reportText);
      if (reportError) {
        return NextResponse.json({ success: false, error: reportError, reportRequired: true }, { status: 400 });
      }
    }

    const latNum = Number(latitude);
    const lngNum = Number(longitude);
    if (
      latitude === undefined ||
      longitude === undefined ||
      latitude === null ||
      longitude === null ||
      isNaN(latNum) ||
      isNaN(lngNum) ||
      (latNum === 0 && lngNum === 0) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Live GPS location is required to mark attendance! Please turn ON your device Location Services and allow location permission.',
        },
        { status: 400 }
      );
    }

    // Only an exact GPS fix is accepted (no rough network location)
    const accuracyError = checkGpsAccuracy(accuracy);
    if (accuracyError) {
      return NextResponse.json({ success: false, error: accuracyError, imprecise: true }, { status: 400 });
    }

    await connectToDatabase();

    const [user, settings] = await Promise.all([
      User.findById(session.userId).select('isActive').lean(),
      getCachedSettings(),
    ]);

    if (!user || !user.isActive) {
      return NextResponse.json({ success: false, error: 'User not found or deactivated' }, { status: 403 });
    }

    const timezone = settings?.timezone || DEFAULT_TIMEZONE;
    const todayStr = getTodayDateString(new Date(), timezone);

    let attendance = await Attendance.findOne({ user: session.userId, date: todayStr });

    const now = new Date();

    if (action === 'check-out') {
      if (!attendance || !attendance.clockIn) {
        return NextResponse.json({ success: false, error: 'Cannot check out before checking in' }, { status: 400 });
      }

      if (attendance.clockOut) {
        return NextResponse.json({ success: false, error: 'You have already checked out for today' }, { status: 400 });
      }

      // Close any break still open, otherwise it is never counted (mirrors punch-out)
      const openBreak = attendance.breaks?.find((b) => !b.endTime);
      if (openBreak) {
        openBreak.endTime = now;
        openBreak.durationMinutes = Math.max(0, Math.round((now.getTime() - new Date(openBreak.startTime).getTime()) / 60000));
      }
      const breakMins = calculateBreakMinutes(attendance.breaks || []);
      const workMins = calculateWorkMinutes(attendance.clockIn, now, breakMins);
      attendance.clockOut = now;
      attendance.totalBreakMinutes = breakMins;
      attendance.totalWorkMinutes = workMins;

      const halfDayHours = settings?.halfDayThresholdHours || 4;
      if (workMins < halfDayHours * 60) {
        attendance.status = 'HALF_DAY';
      } else {
        attendance.status = evaluateAttendanceStatus(
          attendance.clockIn,
          settings?.officeStartTime || '09:00',
          settings?.gracePeriodMinutes ?? 15,
          timezone
        );
      }

      attendance.checkOutLocation = {
        latitude: latNum,
        longitude: lngNum,
        siteName: siteName?.trim() || attendance.location?.siteName || 'Verified GPS Check-Out',
        accuracy: Math.round(Number(accuracy) * 10) / 10,
      };

      if (!attendance.location?.latitude) {
        attendance.location = attendance.checkOutLocation;
      }

      if (notes?.trim()) {
        attendance.notes = `${attendance.notes ? attendance.notes + ' • ' : ''}${notes.trim()}`;
      }

      await attendance.save();

      // Save the report only if one was written; otherwise it can be added later
      if (reportText) {
        const report = await DailyTask.findOneAndUpdate(
          { user: session.userId, date: todayStr, isDayReport: true },
          {
            $set: {
              title: 'Daily Work Report',
              description: reportText,
              status: 'COMPLETED',
              hoursSpent: Math.round((workMins / 60) * 10) / 10,
              sheetSyncedAt: null,
              sheetSyncError: null,
            },
            $setOnInsert: { isDayReport: true },
          },
          { upsert: true, returnDocument: 'after' }
        );
        // Mirror into the Google Sheet after the response is sent, so check-out stays fast
        if (isSheetsConfigured()) {
          const reportId = String(report._id);
          after(async () => { await syncReportToSheet(reportId); });
        }
      }

      return NextResponse.json({
        success: true,
        message: 'Attendance check-out recorded successfully!',
        attendance,
      });
    }

    // Default action: 'check-in'
    if (attendance && attendance.clockIn) {
      return NextResponse.json(
        { success: false, error: 'You have already marked your check-in for today', attendance },
        { status: 400 }
      );
    }

    const evaluatedStatus = evaluateAttendanceStatus(
      now,
      settings?.officeStartTime || '09:00',
      settings?.gracePeriodMinutes ?? 15,
      timezone
    );

    const selectedWorkMode: 'OFFICE' | 'FIELD' | 'WFH' = workMode === 'WFH' ? 'WFH' : (workMode === 'FIELD' ? 'FIELD' : ((user as any)?.workMode === 'WFH' ? 'WFH' : 'OFFICE'));
    const isWfh = selectedWorkMode === 'WFH';

    const defaultLabel = isWfh ? 'Work From Home (Remote GPS)' : 'Verified GPS Location';
    const locationLabel = siteName?.trim() || defaultLabel;
    const noteText = notes?.trim()
      ? (siteName?.trim() ? `${locationLabel}: ${notes.trim()}` : notes.trim())
      : locationLabel;

    if (!attendance) {
      attendance = new Attendance({
        user: session.userId,
        date: todayStr,
        clockIn: now,
        status: evaluatedStatus,
        isFieldCheckIn: true,
        workMode: selectedWorkMode,
        isWorkFromHome: isWfh,
        location: {
          latitude: latNum,
          longitude: lngNum,
          siteName: locationLabel,
          accuracy: Math.round(Number(accuracy) * 10) / 10,
        },
        notes: noteText,
        source: 'WEB',
      });
    } else {
      attendance.clockIn = now;
      attendance.isNoteOnly = false;
      attendance.status = evaluatedStatus;
      attendance.isFieldCheckIn = true;
      attendance.workMode = selectedWorkMode;
      attendance.isWorkFromHome = isWfh;
      attendance.source = 'WEB';
      attendance.location = {
        latitude: latNum,
        longitude: lngNum,
        siteName: locationLabel,
        accuracy: Math.round(Number(accuracy) * 10) / 10,
      };
      attendance.notes = noteText;
    }

    try {
      await attendance.save();
    } catch (saveErr: unknown) {
      if ((saveErr as { code?: number })?.code === 11000) {
        const existing = await Attendance.findOne({ user: session.userId, date: todayStr });
        return NextResponse.json({
          success: true,
          message: 'Attendance already recorded for today!',
          attendance: existing,
        });
      }
      throw saveErr;
    }

    return NextResponse.json({
      success: true,
      message: evaluatedStatus === 'LATE'
        ? 'Attendance marked (Recorded as Late Arrival)'
        : 'Attendance marked successfully (On Time)!',
      attendance,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Error marking attendance';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
