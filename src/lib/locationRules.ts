// Shared by the check-in screen, the server and the admin views.
// Phones with Precise Location on give 5–20 m. Office computers have no GPS chip and
// locate by Wi-Fi (usually 50–150 m), so those readings are accepted but flagged as
// approximate. Anything rougher (often hundreds of metres to 2 km) is refused.

/** Stop waiting as soon as a reading is at least this accurate (metres). */
export const GPS_GOOD_ACCURACY_M = 20;
/** Readings up to this are "exact"; above it they are flagged as approximate (metres). */
export const GPS_EXACT_ACCURACY_M = 50;
/** Readings less accurate than this are refused (metres). */
export const GPS_MAX_ACCURACY_M = 150;
/** How long the device keeps trying to get a better fix (milliseconds). */
export const GPS_WAIT_MS = 15000;

/** Returns an error message, or null when the reading is accurate enough to accept. */
export function checkGpsAccuracy(accuracy: unknown): string | null {
  const acc = Number(accuracy);
  if (accuracy === undefined || accuracy === null || !Number.isFinite(acc) || acc <= 0) {
    return 'Exact GPS location is required. Please update the app and try again.';
  }
  if (acc > GPS_MAX_ACCURACY_M) {
    return `Your location is not accurate enough (±${Math.round(acc)} m, must be within ${GPS_MAX_ACCURACY_M} m). Turn on Precise Location and try again near a window or outside.`;
  }
  return null;
}

/** True when a recorded reading was accepted but is not exact. */
export function isApproximate(accuracy: unknown): boolean {
  const acc = Number(accuracy);
  return Number.isFinite(acc) && acc > GPS_EXACT_ACCURACY_M;
}
