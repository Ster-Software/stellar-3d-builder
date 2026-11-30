// The models of a project as files in the project itself: models/<name>/ with model.py (the sand3d source of the
// current version, the one an agent edits), model.json (the version list) and v<n>/ per version (its source, GLB,
// .blend, renders). Nothing is hidden in the extension.
import fs from 'node:fs/promises';
import path from 'node:path';

export const MODELS_DIR = 'models';
export const META_FILE = 'model.json';
export const SOURCE_FILE = 'model.py';
export const KINDS = Object.freeze({ SAND3D: 'sand3d' });

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SLUG_WORDS = 3;
const STOP_WORDS = new Set(['een', 'de', 'het', 'op', 'met', 'van', 'en', 'in', 'voor', 'aan', 'a', 'an', 'the', 'on', 'with', 'of', 'and', 'for', 'to', 'maak', 'make']);

export const isModelName = (name) => typeof name === 'string' && NAME_PATTERN.test(name);

/** A folder name from free text ("Een robot met grijper!" → "een-robot-met-grijper"). */
export function slugOf(text) {
  const slug = String(text || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').filter((w) => w && !STOP_WORDS.has(w)).slice(0, SLUG_WORDS).join('-')
    .slice(0, 40).replace(/-+$/, '');
  return slug || 'model';
}

/** `base`, or `base-2`, `base-3`, … when that is taken. */
export function uniqueName(base, taken) {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i += 1) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

export const modelDir = (root, name) => {
  if (!isModelName(name)) throw new Error(`Ongeldige modelnaam: ${name}`);
  return path.join(root, MODELS_DIR, name);
};
export const versionDir = (root, name, n) => path.join(modelDir(root, name), `v${n}`);

/** A new meta for a model (no versions yet). */
export const newMeta = ({ name, kind, prompt = '', at = new Date().toISOString() }) =>
  Object.freeze({ name, kind, prompt, createdAt: at, current: null, versions: [] });

/** The meta with one more version, which becomes the current one. Returns a new object. */
export function addVersion(meta, { prompt = '', part = null, parent = null, triangles = null, seed = null, refs = [], at = new Date().toISOString() }) {
  const n = meta.versions.reduce((max, v) => Math.max(max, v.n), 0) + 1;
  const version = { n, prompt, part, parent, triangles, seed, refs, at };
  return { ...meta, current: n, versions: [...meta.versions, version] };
}

/** The meta with version `n` as the current one (it must exist). */
export function withCurrent(meta, n) {
  if (!meta.versions.some((v) => v.n === n)) throw new Error(`Versie v${n} bestaat niet`);
  return { ...meta, current: n };
}

export const versionOf = (meta, n) => meta.versions.find((v) => v.n === n) || null;

export async function readMeta(root, name) {
  try {
    return JSON.parse(await fs.readFile(path.join(modelDir(root, name), META_FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${name}/${META_FILE} is niet te lezen: ${error.message}`);
  }
}

/** Writes model.json atomically (a temp file, then rename), so a watcher never sees half a file. */
export async function writeMeta(root, meta) {
  const dir = modelDir(root, meta.name);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${META_FILE}.${process.pid}.tmp`);
  await fs.writeFile(temp, `${JSON.stringify(meta, null, 2)}\n`);
  await fs.rename(temp, path.join(dir, META_FILE));
  return meta;
}

/** Every model of the project (folders under models/ with a model.json), newest first. */
export async function listModels(root) {
  let entries = [];
  try {
    entries = await fs.readdir(path.join(root, MODELS_DIR), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const metas = await Promise.all(entries
    .filter((e) => e.isDirectory() && isModelName(e.name))
    .map((e) => readMeta(root, e.name).catch(() => null)));
  return metas.filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function takenNames(root) {
  try {
    return (await fs.readdir(path.join(root, MODELS_DIR)));
  } catch {
    return [];
  }
}

export const exists = (file) => fs.stat(file).then(() => true, () => false);
