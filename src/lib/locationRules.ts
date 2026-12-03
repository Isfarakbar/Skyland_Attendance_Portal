// Shared by the check-in screen and the server. Only an exact GPS fix is accepted:
// rough network/Wi-Fi locations (often hundreds of metres to 2 km off) are refused.

/** Stop waiting as soon as a reading is at least this accurate (metres). */
export const GPS_GOOD_ACCURACY_M = 20;
/** Readings less accurate than this are refused (metres). */
export const GPS_MAX_ACCURACY_M = 50;
/** How long the phone keeps trying to get an exact fix (milliseconds). */
export const GPS_WAIT_MS = 25000;

/** Returns an error message, or null when the reading is precise enough. */
export function checkGpsAccuracy(accuracy: unknown): string | null {
  const acc = Number(accuracy);
  if (accuracy === undefined || accuracy === null || !Number.isFinite(acc) || acc <= 0) {
    return 'Exact GPS location is required. Please update the app and try again.';
  }
  if (acc > GPS_MAX_ACCURACY_M) {
    return `Your location is not exact enough (±${Math.round(acc)} m, must be within ${GPS_MAX_ACCURACY_M} m). Turn on Precise Location and try again near a window or outside.`;
  }
  return null;
}
