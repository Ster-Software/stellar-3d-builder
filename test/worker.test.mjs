import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askWorker, isWaiting, resetEmbedding, workerTitle } from '../lib/worker.mjs';
import { improvePrompt } from '../lib/prompts.mjs';

/** A fake chats API whose chat goes through `statuses`, one per read. */
function fakeChats(statuses, { exists = false, embedded = true } = {}) {
  resetEmbedding();
  const calls = [];
  let listed = exists;
  let i = 0;
  return {
    calls,
    list: async () => (listed ? [{ id: 'c1', provider: 'claude', role: '3D Builder', title: workerTitle('robot'), ...(embedded ? { embedded: 'local.3d-builder' } : {}) }] : []),
    new: async (args) => { calls.push(['new', args.title]); listed = true; },
    send: async (id) => { calls.push(['send', id]); },
    read: async () => ({ status: statuses[Math.min(i++, statuses.length - 1)], messages: [{ text: 'Done.' }] }),
    stop: async () => {},
    onEvent: () => ({ dispose() {} }),
  };
}

test('waiting for permission is not the end of the turn', { timeout: 20000 }, async () => {
  const chats = fakeChats(['wacht op toestemming', 'bezig', 'klaar']);
  const seen = [];
  const result = await askWorker(chats, { model: 'robot', prompt: 'x', onStatus: (s) => seen.push(s) });
  assert.equal(result.reply, 'Done.');
  assert.deepEqual(chats.calls, [['new', '3D · robot']]);
  assert.ok(seen.some((s) => s.waiting));
});

test('an existing worker chat is reused', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'klaar'], { exists: true });
  await askWorker(chats, { model: 'robot', prompt: 'x' });
  assert.deepEqual(chats.calls, [['send', 'c1']]);
});

test('a chat stopped by an error fails the job', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'gestopt door een fout']);
  await assert.rejects(askWorker(chats, { model: 'robot', prompt: 'x' }), /gestopt door een fout/);
});

test('isWaiting knows the waiting statuses', () => {
  assert.equal(isWaiting('wacht op antwoord op een vraag'), true);
  assert.equal(isWaiting('bezig'), false);
});

test('a part prompt limits the change to that part', () => {
  const text = improvePrompt({ source: '/p/model.py', prompt: 'rood', part: 'Finger right', fromVersion: 2 });
  assert.equal(text, '/3d-builder rood\nmodel: /p/model.py (v2)\npart: Finger right');
});

test('a new worker chat is embedded and its id used (no tab)', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'klaar']);
  const asked = [];
  chats.new = async (args) => { asked.push(args); return { id: 'e1' }; };
  const seen = [];
  await askWorker(chats, { model: 'robot', prompt: 'x', onStatus: (s) => seen.push(s) });
  assert.equal(asked[0].embed, true);
  assert.equal(seen[0].chat, 'e1');
});

test('an old tab of the model is not reused once embedding works: a new embedded chat is made', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'klaar'], { exists: true, embedded: false });
  const asked = [];
  chats.new = async (args) => { asked.push(args); return { id: 'e2' }; };
  await askWorker(chats, { model: 'robot', prompt: 'x' });
  assert.equal(asked.length, 1);
  assert.deepEqual(chats.calls, []);
});

test('a new worker chat gets the chosen agent; Codex is asked with $3d-builder, its way of naming a skill', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'klaar']);
  const asked = [];
  chats.new = async (args) => { asked.push(args); return { id: 'e3' }; };
  await askWorker(chats, { model: 'robot', prompt: '/3d-builder maak een robot\nmodel: /p/model.py (new)', provider: 'codex' });
  assert.equal(asked[0].provider, 'codex');
  assert.match(asked[0].prompt, /^\$3d-builder maak een robot/);
});

test('a model with another agent chosen gets a new worker chat with it; the other one stays', { timeout: 20000 }, async () => {
  const chats = fakeChats(['bezig', 'klaar'], { exists: true });
  const asked = [];
  chats.new = async (args) => { asked.push(args); return { id: 'c2' }; };
  await askWorker(chats, { model: 'robot', prompt: '/3d-builder groter', provider: 'codex' });
  assert.equal(asked[0].provider, 'codex');
  assert.deepEqual(chats.calls, [], 'the Claude chat is not sent to');
});

test('userWords: a typed message without the skill command and the panel\'s context block', async () => {
  const { userWords } = await import('../lib/prompts.mjs');
  assert.equal(userWords('$3d-builder eend'), 'eend');
  assert.equal(userWords('/3d-builder maak de staart hoger\n\n<context from="3D Builder">\n<item label="Tail">part: Tail</item>\n</context>'), 'maak de staart hoger');
  assert.equal(userWords('gewoon een vraag'), 'gewoon een vraag');
});

test('findWorker: of several worker chats the newest with a conversation, not the first empty one', async () => {
  const { findWorker } = await import('../lib/worker.mjs');
  resetEmbedding();
  const chat = (id, lastReply = '') => ({ id, title: workerTitle('henkie'), provider: 'codex', role: '3D Builder', embedded: 'local.3d-builder', lastReply });
  const chats = { list: async () => [chat('empty1'), chat('old', 'Hoi'), chat('used', 'Yo!'), chat('empty2')] };
  assert.equal((await findWorker(chats, 'henkie', 'codex')).id, 'used');
  const none = { list: async () => [chat('empty1'), chat('empty2')] };
  assert.equal((await findWorker(none, 'henkie', 'codex')).id, 'empty2');
});

test('ensureWorker: asked twice at once, one chat', async () => {
  const { ensureWorker } = await import('../lib/worker.mjs');
  resetEmbedding();
  const made = [];
  const chats = {
    list: async () => made.map((id) => ({ id, title: workerTitle('henkie'), provider: 'codex', role: '3D Builder', embedded: 'x', lastReply: '' })),
    new: async () => { await new Promise((r) => setTimeout(r, 20)); const id = `c${made.length + 1}`; made.push(id); return { id }; },
  };
  const [a, b] = await Promise.all([ensureWorker(chats, 'henkie', 'codex'), ensureWorker(chats, 'henkie', 'codex')]);
  assert.deepEqual([a, b, made.length], ['c1', 'c1', 1]);
});
