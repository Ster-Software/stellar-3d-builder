// Reference images with a prompt: pasted or dropped in the panel (base64) or given by an agent (a path). They are kept
// in the project, models/<name>/refs/, so the worker chat can read them and the version remembers what it was shown.
import fs from 'node:fs/promises';
import path from 'node:path';

export const REFS_DIR = 'refs';
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const SIGNATURES = [
  { ext: 'png', test: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 },
  { ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'webp', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
];

/** The image's kind from its first bytes (png, jpg, webp), or null. */
export const imageKind = (buffer) => SIGNATURES.find((s) => s.test(buffer))?.ext || null;

/** Checks and reads the images: `[{ data: base64 }]` from the panel or `[{ path }]` from a tool → `[{ buffer, ext }]`. */
export async function readImages(images = []) {
  if (!Array.isArray(images) || images.length === 0) return [];
  if (images.length > MAX_IMAGES) throw new RefError(`Hoogstens ${MAX_IMAGES} afbeeldingen per prompt.`);
  return Promise.all(images.map(async (image) => {
    let buffer;
    if (typeof image?.data === 'string') buffer = Buffer.from(image.data, 'base64');
    else if (typeof image?.path === 'string') {
      try {
        buffer = await fs.readFile(image.path);
      } catch {
        throw new RefError(`Afbeelding niet gevonden: ${image.path}`);
      }
    } else throw new RefError('Een afbeelding zonder inhoud.');
    if (buffer.length > MAX_IMAGE_BYTES) throw new RefError('Een afbeelding is groter dan 10 MB.');
    const ext = imageKind(buffer);
    if (!ext) throw new RefError('Alleen PNG, JPEG of WebP.');
    return { buffer, ext };
  }));
}

/** Writes the images into `<modelDir>/refs/` and returns their paths relative to the model folder. */
export async function saveRefs(modelDirectory, images, stamp = Date.now()) {
  if (!images.length) return [];
  await fs.mkdir(path.join(modelDirectory, REFS_DIR), { recursive: true });
  return Promise.all(images.map(async ({ buffer, ext }, i) => {
    const relative = `${REFS_DIR}/${stamp}-${i + 1}.${ext}`;
    await fs.writeFile(path.join(modelDirectory, relative), buffer);
    return relative;
  }));
}

export class RefError extends Error {
  constructor(message) {
    super(message);
    this.code = 'badImage';
  }
}
