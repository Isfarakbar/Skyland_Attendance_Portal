import CompanySettings from '@/models/CompanySettings';

// Company settings rarely change but were read from the database on almost every request.
// Keep them in memory for a short while per server instance.
const TTL_MS = 60_000;

let cache: { value: Awaited<ReturnType<typeof load>>; at: number } | null = null;

function load() {
  return CompanySettings.findOne().lean();
}

/** Lean company settings (or null if none saved yet). Call connectToDatabase() first. */
export async function getCachedSettings() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const value = await load();
  cache = { value, at: Date.now() };
  return value;
}

export function clearSettingsCache() {
  cache = null;
}
