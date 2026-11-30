import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { imageKind, readImages, saveRefs } from '../lib/refs.mjs';
import { createPrompt } from '../lib/prompts.mjs';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

test('imageKind reads the first bytes', () => {
  assert.equal(imageKind(PNG), 'png');
  assert.equal(imageKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(imageKind(Buffer.from('GIF89a')), null);
});

test('readImages takes base64 and paths, and refuses the rest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '3db-refs-'));
  await fs.writeFile(path.join(dir, 'a.png'), PNG);
  const read = await readImages([{ data: PNG.toString('base64') }, { path: path.join(dir, 'a.png') }]);
  assert.deepEqual(read.map((r) => r.ext), ['png', 'png']);
  await assert.rejects(readImages([{ data: Buffer.from('GIF89a').toString('base64') }]), { code: 'badImage' });
  await assert.rejects(readImages([{ path: path.join(dir, 'missing.png') }]), /niet gevonden/);
  await assert.rejects(readImages(Array(5).fill({ data: PNG.toString('base64') })), /Hoogstens/);
});

test('saveRefs writes into refs/ and the prompt lists them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), '3db-model-'));
  const refs = await saveRefs(dir, [{ buffer: PNG, ext: 'png' }], 7);
  assert.deepEqual(refs, ['refs/7-1.png']);
  assert.ok((await fs.stat(path.join(dir, refs[0]))).isFile());
  const text = createPrompt({ source: '/m/model.py', prompt: '', refs: ['/m/refs/7-1.png'] });
  assert.equal(text, '/3d-builder the object in the reference images\nmodel: /m/model.py (new)\nreferences: /m/refs/7-1.png');
});
