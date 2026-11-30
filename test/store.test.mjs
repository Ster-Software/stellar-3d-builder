import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addVersion, listModels, newMeta, readMeta, slugOf, uniqueName, withCurrent, writeMeta, isModelName } from '../lib/store.mjs';

test('slugOf makes a short folder name from a prompt', () => {
  assert.equal(slugOf('Een rode Robot met grijper en wielen'), 'rode-robot-grijper');
  assert.equal(slugOf('Café déjà-vu!'), 'cafe-deja-vu');
  assert.equal(slugOf('!!!'), 'model');
});

test('uniqueName adds a number when taken', () => {
  assert.equal(uniqueName('robot', []), 'robot');
  assert.equal(uniqueName('robot', ['robot', 'robot-2']), 'robot-3');
});

test('isModelName refuses paths', () => {
  assert.equal(isModelName('robot-2'), true);
  assert.equal(isModelName('../x'), false);
  assert.equal(isModelName(''), false);
});

test('addVersion numbers versions and makes the new one current without mutating', () => {
  const meta = newMeta({ name: 'robot', kind: 'sand3d', at: 't0' });
  const one = addVersion(meta, { prompt: 'a robot', at: 't1' });
  const two = addVersion(one, { prompt: 'bigger gripper', part: 'Gripper', parent: 1, at: 't2' });
  assert.equal(meta.versions.length, 0);
  assert.equal(one.current, 1);
  assert.equal(two.current, 2);
  assert.deepEqual(two.versions[1], { n: 2, prompt: 'bigger gripper', part: 'Gripper', parent: 1, triangles: null, seed: null, refs: [], at: 't2' });
  const back = withCurrent(two, 1);
  assert.equal(back.current, 1);
  assert.equal(addVersion(back, { at: 't3' }).current, 3);
  assert.throws(() => withCurrent(two, 9));
});

test('writeMeta and listModels round-trip in models/', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '3db-'));
  await writeMeta(root, addVersion(newMeta({ name: 'a', kind: 'sand3d', at: '2026-01-01' }), { at: 'x' }));
  await writeMeta(root, newMeta({ name: 'b', kind: 'image', at: '2026-02-01' }));
  await fs.mkdir(path.join(root, 'models', 'stray'));
  const models = await listModels(root);
  assert.deepEqual(models.map((m) => m.name), ['b', 'a']);
  assert.equal((await readMeta(root, 'a')).current, 1);
  assert.equal(await readMeta(root, 'missing'), null);
});

test('titleOf reads TITLE from a model.py', async () => {
  const { titleOf } = await import('../lib/builder.mjs');
  assert.equal(titleOf("import sand3d as s\nTITLE = 'Badeend'\nCATEGORY = 'overig'\n"), 'Badeend');
  assert.equal(titleOf('TITLE = "Robotarm met grijper"'), 'Robotarm met grijper');
  assert.equal(titleOf('# geen titel'), '');
});

test('rename: the title is the user\'s and the folder follows it (with -2 when taken); versions stay', async () => {
  const { createBuilder } = await import('../lib/builder.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '3db-rename-'));
  await writeMeta(root, addVersion(newMeta({ name: 'eend', kind: 'sand3d', at: 't' }), { at: 't1' }));
  await fs.mkdir(path.join(root, 'models', 'eend', 'v1'), { recursive: true });
  await writeMeta(root, newMeta({ name: 'badeend', kind: 'sand3d', at: 't' }));
  const builder = createBuilder({ home: async () => '/none', chats: null, emit: () => {}, log: () => {} });
  const meta = await builder.rename(root, { model: 'eend', title: 'Badeend' });
  assert.equal(meta.name, 'badeend-2');
  assert.equal(meta.title, 'Badeend');
  assert.equal(meta.titleByUser, true);
  assert.equal(meta.versions.length, 1);
  assert.ok((await fs.stat(path.join(root, 'models', 'badeend-2', 'v1'))).isDirectory());
  assert.equal(await readMeta(root, 'eend'), null);
});

test('delete a version: gone, the one before becomes current; delete the model: its folder gone', async () => {
  const { createBuilder } = await import('../lib/builder.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), '3db-delete-'));
  let meta = newMeta({ name: 'robot', kind: 'sand3d', at: 't' });
  meta = addVersion(addVersion(meta, { at: 't1' }), { at: 't2', parent: 1 });
  await writeMeta(root, meta);
  for (const n of [1, 2]) {
    await fs.mkdir(path.join(root, 'models', 'robot', `v${n}`), { recursive: true });
    await fs.writeFile(path.join(root, 'models', 'robot', `v${n}`, 'model.py'), `# v${n}\n`);
  }
  await fs.writeFile(path.join(root, 'models', 'robot', 'model.py'), '# v2\n');
  const builder = createBuilder({ home: async () => '/none', chats: null, emit: () => {}, log: () => {} });
  const after = await builder.deleteVersion(root, { model: 'robot', version: 2 });
  assert.deepEqual([after.current, after.versions.map((v) => v.n)], [1, [1]]);
  assert.equal(await fs.readFile(path.join(root, 'models', 'robot', 'model.py'), 'utf8'), '# v1\n', 'the source of v1 again');
  await assert.rejects(fs.stat(path.join(root, 'models', 'robot', 'v2')));
  await assert.rejects(fs.stat(path.join(root, 'models', '.trash')), 'no trash');
  await builder.deleteModel(root, { model: 'robot' });
  assert.equal(await readMeta(root, 'robot'), null);
  await assert.rejects(fs.stat(path.join(root, 'models', 'robot')));
});
