// Photos live on Cloudinary. The browser uploads straight to Cloudinary using a short-lived signature made here
// (so the API secret never leaves the server); we only store each photo's id, size and caption.
import { hex, uuid } from './util.js';

const enc = new TextEncoder();
export const PHOTO_PREFIX = 'ember-';

// Cloudinary's signature: SHA-1 of the sorted "key=value&..." string with the API secret on the end.
export async function signParams(params, secret) {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return hex(await crypto.subtle.digest('SHA-1', enc.encode(toSign + secret)));
}

// "Ready" means all three keys are filled in with real values (not the PASTE-YOUR-... placeholders from .dev.vars).
const realValue = (v) => !!v && !/^PASTE/i.test(v);
export const cloudinaryReady = (env) => realValue(env.CLOUDINARY_CLOUD_NAME) && realValue(env.CLOUDINARY_API_KEY) && realValue(env.CLOUDINARY_API_SECRET);

// What the browser needs to upload one photo.
export async function uploadSignature(env) {
  const params = { public_id: PHOTO_PREFIX + uuid(), tags: 'ember', timestamp: Math.floor(Date.now() / 1000) };
  return {
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    apiKey: env.CLOUDINARY_API_KEY,
    ...params,
    signature: await signParams(params, env.CLOUDINARY_API_SECRET),
  };
}

// Remove a photo from Cloudinary (best effort: the trip is updated even if this fails).
export async function destroyPhoto(env, publicId, video = false) {
  if (!cloudinaryReady(env) || !publicId) return;
  try {
    const params = { invalidate: 'true', public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
    const body = new URLSearchParams({ ...params, api_key: env.CLOUDINARY_API_KEY, signature: await signParams(params, env.CLOUDINARY_API_SECRET) });
    await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/${video ? 'video' : 'image'}/destroy`, { method: 'POST', body });
  } catch (err) {
    console.error('Could not delete photo from Cloudinary', publicId, err && err.message);
  }
}
