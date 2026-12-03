// Shared by the check-out form and the server, so both enforce the same limits.

export const REPORT_MIN_WORDS = 5;
export const REPORT_MAX_WORDS = 100;
export const REPORT_MAX_CHARS = 900;

export function countWords(text: string): number {
  const words = text.trim().match(/[^\s•\-*–]+/g);
  return words ? words.length : 0;
}

/** Trims each line, drops empty lines and collapses repeated spaces. */
export function normalizeReport(text: string): string {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Returns an error message, or null when the report is acceptable. */
export function validateReport(text: string): string | null {
  const normalized = normalizeReport(text);
  const words = countWords(normalized);
  if (words < REPORT_MIN_WORDS) {
    return `Please write at least ${REPORT_MIN_WORDS} words about the work you did today.`;
  }
  if (words > REPORT_MAX_WORDS) {
    return `Keep it short: ${REPORT_MAX_WORDS} words maximum (you wrote ${words}). Main points only.`;
  }
  if (normalized.length > REPORT_MAX_CHARS) {
    return 'Your report is too long. Main points only, please.';
  }
  return null;
}
