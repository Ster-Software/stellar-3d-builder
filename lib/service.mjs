// One builder for the extension's process, shared by main.mjs (the panel) and mcp.mjs (agents), so a prompt in the
// panel and one in a chat work on the same models and version lists. Also watches models/ for changes made outside.
import fs from 'node:fs';
import path from 'node:path';
import { chats, panels, project, python, settings } from 'stellar/extension';
import { createBuilder } from './builder.mjs';
import { DRAFT_TITLE, workerTitle } from './worker.mjs';
import { userWords } from './prompts.mjs';
import { isBundled, studioHome } from './studio.mjs';
import { MODELS_DIR } from './store.mjs';

export const PANEL = '3d-builder';
const WATCH_DEBOUNCE_MS = 400;
const DEFAULT_FACES = 30000;

let logger = () => {};
export const setLogger = (fn) => { logger = fn; };
let failed = () => {};
export const setOnFailed = (fn) => { failed = fn; };

const emit = (event, data) => {
  try { panels.emit(PANEL, event, data); } catch { /* no panel open */ }
};

/** Worker chats this process knows: chat id → { root, model }, for turns typed in the chat itself. */
const workers = new Map();
export const registerWorker = (chat, root, model) => workers.set(chat, Object.freeze({ root, model }));
/** Empty worker chats the panel shows before there is a model: chat id → root. Their first message makes one. */
const drafts = new Map();
// Worker chats whose model their first message made: until that turn ends, the model may still go again.
const adopted = new Set();
export const registerDraft = (chat, root) => drafts.set(chat, root);

/**
 * The first message in an empty worker chat: the model it is about is made now (named after the message), the chat
 * becomes its worker chat ("3D · <name>"), and the panel shows it. The agent, already at work, finds it as selected.
 */
async function adoptDraft(chat) {
  const root = drafts.get(chat);
  drafts.delete(chat);
  const { messages = [] } = await chats.read(chat, { messages: 2 });
  const prompt = userWords([...messages].reverse().find((m) => m.role === 'user')?.text);
  const provider = (await chats.list()).find((c) => c.id === chat)?.provider || null;
  const { model } = await builder.newModel(root, { prompt: prompt.slice(0, 200), agent: provider });
  registerWorker(chat, root, model);
  adopted.add(chat);
  setSelection(root, { model, version: null, part: null, point: null });
  await chats.rename(chat, workerTitle(model)).catch(() => {});
  emit('adopted', { root, model });
  return { root, model };
}

export const builder = createBuilder({
  onWorker: registerWorker,
  // The agent of a new worker chat (Settings → Extensies → 3D Builder).
  agent: async () => ((await settings.get('3d-builder.agent')) === 'codex' ? 'codex' : 'claude'),
  home: async () => studioHome(await settings.get('3d-builder.studioHome')),
  // The 3D Studio that comes along: its Python packages (sand3d, bpy) in the extension's .venv, made by Stellar.
  prepare: (home) => (isBundled(home) ? python.ready() : null),
  chats,
  emit,
  log: (text) => logger(text),
  onFailed: (model, error) => failed(model, error),
});

/**
 * A turn typed in a worker chat itself (the composer of <Chat> in the panel): shown as the model's job while it runs;
 * once it ends, an edited model.py becomes a version with the last thing the user wrote as its prompt and the part
 * selected in the panel. Turns 3D Builder asked for itself are built by their own job.
 */
export function followWorkers() {
  return chats.onEvent(async ({ chat, type, tool }) => {
    if (type === 'open') {
      await showChat(chat).catch((error) => logger(`werkchat ${chat} openen: ${error.message}`));
      return;
    }
    if (type === 'turnStarted' && drafts.has(chat)) {
      try {
        await adoptDraft(chat);
      } catch (error) {
        logger(`nieuw model uit de werkchat: ${error.message}`);
        return;
      }
    }
    const worker = workers.get(chat);
    if (!worker) return;
    const { root, model } = worker;
    if (type === 'turnStarted') builder.chatTurn(root, model, chat);
    if (type === 'tool' && tool) builder.chatTool(root, model, tool);
    if (type !== 'turnEnded') return;
    builder.endChatTurn(root, model);
    if (builder.busy(root, model)) return;
    // The first message only talked (the model is still the bare template): no model; the chat is the empty one again.
    if (adopted.delete(chat) && await builder.dropIfUntouched(root, model).catch(() => false)) {
      workers.delete(chat);
      drafts.set(chat, root);
      await chats.rename(chat, DRAFT_TITLE).catch(() => {});
      emit('unadopted', { root, model });
      return;
    }
    try {
      const { messages = [] } = await chats.read(chat, { messages: 6 });
      const prompt = userWords([...messages].reverse().find((m) => m.role === 'user')?.text);
      const selection = selectionOf(root);
      const part = selection?.model === model ? selection.part || null : null;
      await builder.buildIfEdited(root, { model, prompt: prompt.slice(0, 500), part });
    } catch (error) {
      logger(`werkchat ${chat}: ${error.message}`);
    }
  });
}

// A worker chat opened from Stellar's chat list before the panel was open: the panel takes it when it starts.
let pendingShow = null;
/** What the panel should show when it opens (once): `{ model, chat }`, or null. */
export const takeShow = () => {
  const show = pendingShow;
  pendingShow = null;
  return show;
};

/**
 * A worker chat opened from Stellar's chat list: the panel opens on its model, with that chat beside it. Its model
 * is the one it works for (known in this process), else the one in its title ("3D · <name>").
 */
async function showChat(chat) {
  const known = workers.get(chat);
  const title = known ? null : (await chats.list()).find((c) => c.id === chat)?.title || '';
  const prefix = workerTitle('');
  const model = known?.model || (title && title !== DRAFT_TITLE && title.startsWith(prefix) ? title.slice(prefix.length) : null);
  const root = known?.root || project.root;
  if (model && root) {
    registerWorker(chat, root, model);
    pendingShow = { model, chat };
  }
  await panels.open(PANEL);
  if (pendingShow) emit('show', pendingShow);
}

/** A model's folder got another name: its worker chats are named after it and known under it. */
export async function renameWorkers(root, from, to) {
  const list = await chats.list().catch(() => []);
  for (const chat of list.filter((c) => c.title === workerTitle(from) && c.embedded)) {
    await chats.rename(chat.id, workerTitle(to)).catch(() => {});
    if (workers.has(chat.id)) registerWorker(chat.id, root, to);
  }
  const selected = selectionOf(root);
  if (selected?.model === from) setSelection(root, { ...selected, model: to });
}

/** What the user selected in the panel per project: `{ model, version, part }`, for agents' tools. */
const selections = new Map();
export const selectionOf = (root) => selections.get(root) || null;
export const setSelection = (root, selection) => selections.set(root, Object.freeze({ ...selection }));

const watchers = new Map();

/**
 * Watches the project's models/ and tells the panel when a model.json changed. A project without models/ is left
 * alone (opening the panel makes no folder); it is watched from the next call after the first model made it.
 */
export function watchProject(root) {
  if (!root || watchers.has(root)) return;
  const dir = path.join(root, MODELS_DIR);
  if (!fs.existsSync(dir)) return;
  let timer = null;
  try {
    const watcher = fs.watch(dir, { recursive: true }, (type, file) => {
      if (!file || !String(file).endsWith('model.json')) return;
      clearTimeout(timer);
      timer = setTimeout(() => emit('changed', { root }), WATCH_DEBOUNCE_MS);
    });
    watcher.on('error', () => { watchers.delete(root); });
    watchers.set(root, watcher);
  } catch (error) {
    logger(`models/ niet te volgen in ${root}: ${error.message}`);
  }
}

export function stopWatching() {
  for (const watcher of watchers.values()) watcher.close();
  watchers.clear();
}

/** A user action's result for the panel: `{ ok: true, … }` or `{ ok: false, error, code, … }`, never a throw. */
export async function safely(fn) {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    const { code = null, home, url, config } = error;
    return { ok: false, error: error.message, code, home, url, config };
  }
}

/** Starts a job and lets it run; its failure reaches the panel through the job, not as an unhandled rejection. */
export function background(started) {
  started.done?.catch(() => {});
  return { model: started.model };
}
