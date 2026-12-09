import sharp from 'sharp';

/** Profile photos are shown at most ~100px wide, so a 256px thumbnail is plenty. */
const AVATAR_SIZE = 256;
const MAX_INPUT_BYTES = 6 * 1024 * 1024;

/**
 * Normalises a profile photo before it is stored: uploaded images (data URLs) are
 * shrunk to a small WebP thumbnail (~10-20 KB instead of up to ~1 MB, which made every
 * staff list slow to load). Plain https links (preset avatars) are kept as they are.
 */
export async function normalizeAvatar(value: unknown): Promise<string> {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return '';
  if (!v.startsWith('data:')) {
    if (/^https:\/\/\S{1,600}$/.test(v)) return v;
    throw new Error('Invalid profile photo link');
  }
  const match = v.match(/^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i);
  if (!match) throw new Error('Profile photo must be an image');
  const input = Buffer.from(match[1], 'base64');
  if (input.length > MAX_INPUT_BYTES) throw new Error('Profile photo is too large');
  try {
    const out = await sharp(input, { failOn: 'none' })
      .rotate() // respect phone camera orientation
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();
    return `data:image/webp;base64,${out.toString('base64')}`;
  } catch {
    throw new Error('Could not read that image. Please try a JPG or PNG photo.');
  }
}

// ---------------------------------------------------------------- serving

const thumbCache = new Map<string, string>();
const SMALL_ENOUGH = 40 * 1024;

async function thumbnail(url: string): Promise<string> {
  if (!url.startsWith('data:') || url.length <= SMALL_ENOUGH) return url;
  const key = `${url.length}:${url.slice(-64)}`;
  const hit = thumbCache.get(key);
  if (hit) return hit;
  try {
    const small = await normalizeAvatar(url);
    if (thumbCache.size > 500) thumbCache.clear();
    thumbCache.set(key, small);
    return small;
  } catch {
    return url;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/**
 * Replaces every large `avatarUrl` inside an API payload (lean documents) with a small
 * thumbnail. Photos stored before uploads were shrunk can be ~1 MB each; sending them
 * made the dashboard and staff list take many seconds to load.
 */
export async function withSmallAvatars<T>(data: T): Promise<T> {
  const walk = async (v: unknown): Promise<void> => {
    if (Array.isArray(v)) {
      await Promise.all(v.map(walk));
    } else if (isPlainObject(v)) {
      await Promise.all(Object.keys(v).map(async (k) => {
        if (k === 'avatarUrl' && typeof v[k] === 'string') v[k] = await thumbnail(v[k] as string);
        else await walk(v[k]);
      }));
    }
  };
  await walk(data);
  return data;
}

/**
 * For list payloads: swaps each stored photo (base64) for a short cacheable link
 * (/api/avatar/<userId>?v=<version>), so lists stay tiny and photos load once per browser.
 * Objects without an `_id` fall back to the thumbnail behaviour.
 */
export async function withAvatarLinks<T>(data: T): Promise<T> {
  const walk = async (v: unknown): Promise<void> => {
    if (Array.isArray(v)) {
      await Promise.all(v.map(walk));
    } else if (isPlainObject(v)) {
      const url = v.avatarUrl;
      if (typeof url === 'string' && url.startsWith('data:') && v._id) {
        v.avatarUrl = `/api/avatar/${String(v._id)}?v=${url.length}`;
      }
      await Promise.all(Object.keys(v).map(async (k) => {
        if (k === 'avatarUrl' && typeof v[k] === 'string') v[k] = await thumbnail(v[k] as string);
        else await walk(v[k]);
      }));
    }
  };
  await walk(data);
  return data;
}
