// 3D Builder: a panel onto the shared 3D Studio (sand3d + Blender). Every model is a folder
// in the project (models/<name>/) that prompts keep improving, one version per prompt. The work is in lib/.
import fs from 'node:fs/promises';
import { chats, commands, i18n, notify, panels, project, python, settings, terminal } from 'stellar/extension';
import {
  PANEL, background, builder, followWorkers, registerDraft, registerWorker, renameWorkers, safely, selectionOf, setLogger, setOnFailed, setSelection, stopWatching, takeShow, watchProject,
} from './lib/service.mjs';
import { draftWorker, ensureWorker } from './lib/worker.mjs';
import { findBlender, isBundled, openInBlender, studioHome, studioStatus } from './lib/studio.mjs';
import { BuilderError } from './lib/builder.mjs';

const MAX_GLB_BYTES = 200 * 1024 * 1024;

/** The project of the window the handler runs for; models live there. */
function rootOrThrow() {
  const root = project.root;
  if (!root) throw new BuilderError('noProject', i18n.t('error.noProject'));
  watchProject(root);
  return root;
}

// What to do about a problem, as the button on its toast (commands of this extension, in manifest.json).
const FIXES = {
  blenderMissing: { label: 'notice.installBlender', command: '3d-builder.installBlender' },
  studioSetup: { label: 'notice.runSetup', command: '3d-builder.setupStudio' },
};
// Problems that have a title and a "what to do" of their own (i18n notice.<code> and notice.<code>Body).
const KNOWN = new Set(['studioMissing', 'studioSetup', 'blenderMissing']);

/** A problem as a toast (never a message in the panel): what is wrong, what to do, and a button when there is one. */
function report({ code = null, error = '' } = {}) {
  const fix = FIXES[code];
  const known = KNOWN.has(code);
  return notify.error({
    title: known ? i18n.t(`notice.${code}`) : i18n.t('failed'),
    body: known ? i18n.t(`notice.${code}Body`) : String(error),
    ...(fix ? { action: { label: i18n.t(fix.label), command: fix.command } } : {}),
  }).catch(() => {});
}

/** A panel action: its failure goes to a toast; the panel only hears ok or not. */
const act = (fn) => safely(fn).then((result) => {
  if (!result.ok) report(result);
  return result;
});

let studioToldOnce = false;

const dataUrl = async (file) => (file ? `data:image/png;base64,${(await fs.readFile(file)).toString('base64')}` : null);

const handlers = {
  state: async () => {
    const root = project.root;
    if (!root) return { root: null, models: [], jobs: [] };
    watchProject(root);
    return { root, ...(await builder.state(root)), selection: selectionOf(root) };
  },

  /**
   * What is there of the toolchain: 3D Studio and Blender.
   */
  status: async () => {
    const home = studioHome(await settings.get('3d-builder.studioHome'));
    const [studio, blender] = await Promise.all([studioStatus(home), findBlender()]);
    // Another 3D Studio folder that is missing or not set up: said once (a toast with what to do), not as a message in
    // the panel. The one that comes along is being prepared (python.ready at the start): nothing to say.
    if (!studio.ok && !isBundled(home) && !studioToldOnce) {
      studioToldOnce = true;
      report({ code: studio.problem === 'setup' ? 'studioSetup' : 'studioMissing' });
    }
    return { studio, blender: Boolean(blender) };
  },

  create: ({ prompt, images }) => act(async () => background(await builder.create(rootOrThrow(), { prompt, images: images || [] }))),
  improve: ({ model, prompt, part, point, fromVersion, images }) => act(async () => background(await builder.improve(rootOrThrow(), {
    model, prompt, part: part || null, point: point || null, fromVersion: fromVersion ?? null, images: images || [],
  }))),
  restore: ({ model, version }) => act(async () => ({ meta: await builder.restore(rootOrThrow(), { model, version }) })),
  dismiss: ({ model }) => { builder.dismiss(rootOrThrow(), model); return true; },
  stop: async ({ model }) => { await builder.stop(rootOrThrow(), model); return true; },
  /** A worker chat opened from Stellar's chat list before the panel was open: `{ model, chat }` once, else null. */
  takeShow: () => takeShow(),
  /** The model's worker chat when it is embedded in this panel (its id, for <Chat>), else null. */
  chatOf: async ({ model }) => {
    const root = rootOrThrow();
    const chat = await ensureWorker(chats, model, await builder.agentOf(root, model)).catch(() => null);
    if (!chat) return null;
    registerWorker(chat, root, model);
    return chat;
  },
  /** The empty worker chat for a new model (its id, for <Chat>), or null on a Stellar that can't embed. */
  draftChat: async ({ agent = null } = {}) => {
    const root = rootOrThrow();
    const provider = ['claude', 'codex'].includes(agent) ? agent : (await settings.get('3d-builder.agent')) === 'codex' ? 'codex' : 'claude';
    const chat = await draftWorker(chats, { provider }).catch(() => null);
    if (chat) registerDraft(chat, root);
    return chat;
  },
  /** A version deleted (the panel asked first). */
  deleteVersion: ({ model, version }) => act(async () => ({ meta: await builder.deleteVersion(rootOrThrow(), { model, version }) })),
  /** The whole model deleted (the panel asked first). */
  deleteModel: ({ model }) => act(async () => {
    await builder.deleteModel(rootOrThrow(), { model });
    return {};
  }),
  /** A model's name as people read it, given by the user (⋮ → Hernoemen); the agent's TITLE no longer replaces it. */
  rename: ({ model, title }) => act(async () => {
    const root = rootOrThrow();
    const meta = await builder.rename(root, { model, title });
    // Its worker chats (one per agent) follow the folder's name, so they stay its own.
    if (meta.name !== model) await renameWorkers(root, model, meta.name);
    return { meta };
  }),
  /** The agent of a model's worker chat, chosen in the panel. */
  setAgent: ({ model, agent }) => act(async () => ({ meta: await builder.setAgent(rootOrThrow(), { model, agent }) })),
  /** The default agent for a new model (Settings), for the panel's choice before there is one. */
  defaultAgent: async () => ((await settings.get('3d-builder.agent')) === 'codex' ? 'codex' : 'claude'),
  select: (selection) => { setSelection(rootOrThrow(), selection || {}); return true; },

  /** A version's GLB as base64 (the panel's viewer parses it). */
  glb: async ({ model, version }) => {
    const { glb } = await builder.files(rootOrThrow(), { model, version });
    if (!glb) return null;
    const stat = await fs.stat(glb);
    if (stat.size > MAX_GLB_BYTES) throw new Error(i18n.t('error.tooBig'));
    return { data: (await fs.readFile(glb)).toString('base64'), bytes: stat.size, mtime: stat.mtimeMs };
  },

  /** The small renders of a model's versions: `{ [n]: dataUrl }`. */
  /** The source of a version and of the one it was built on (its parent), for the diff of what changed. */
  sources: async ({ model, version }) => {
    const root = rootOrThrow();
    const files = await builder.files(root, { model, version });
    const parent = files.meta.versions.find((v) => v.n === version)?.parent ?? null;
    const read = (file) => (file ? fs.readFile(file, 'utf8').catch(() => '') : Promise.resolve(''));
    const before = parent == null ? null : await builder.files(root, { model, version: parent }).catch(() => null);
    return { version, parent, original: await read(before?.source), modified: await read(files.source) };
  },
  thumbs: async ({ model }) => {
    const root = rootOrThrow();
    const meta = await builder.versions(root, { model });
    const entries = await Promise.all(meta.versions.map(async (v) => {
      const files = await builder.files(root, { model, version: v.n });
      return [v.n, await dataUrl(files.thumb || files.preview)];
    }));
    return Object.fromEntries(entries);
  },

  openBlender: ({ model, version }) => act(async () => {
    const blender = await findBlender();
    if (!blender) throw new BuilderError('blenderMissing', i18n.t('error.blenderMissing'));
    const files = await builder.files(rootOrThrow(), { model, version });
    const file = files.blend || files.glb;
    if (!file) throw new BuilderError('noFile', i18n.t('error.noFile'));
    openInBlender(blender, file);
    return {};
  }),
  /** A problem the panel saw itself (a model that would not load): a toast. */
  report: (problem) => { report(problem || {}); return true; },
};

const installBlender = () => terminal.run('brew install --cask blender', { title: 'Blender' });
/** 3D Studio set up: the one that comes along through Stellar (python.ready), another folder with its setup.sh. */
async function setupStudio() {
  const home = studioHome(await settings.get('3d-builder.studioHome'));
  if (!isBundled(home)) return terminal.run(`"${home}/setup.sh"`, { title: '3D Studio', cwd: home });
  try {
    await python.ready();
    notify.success(i18n.t('notice.studioReady')).catch(() => {});
  } catch (error) {
    report({ error: error.message });
  }
  return null;
}

export async function activate(context) {
  setLogger((text) => context.log(text));
  // A job that fails (a build, the worker chat): a toast with what went wrong.
  setOnFailed((model, error) => report({ code: error.code || null, error: `${model}: ${error.message}` }));
  context.subscriptions.push(
    commands.register('3d-builder.open', () => panels.open(PANEL)),
    commands.register('3d-builder.installBlender', installBlender),
    commands.register('3d-builder.setupStudio', setupStudio),
    panels.handle(PANEL, handlers),
    followWorkers(),
    { dispose: stopWatching },
  );
  // The 3D Studio that comes along gets its Python packages now, in the background, so the first model needn't wait.
  const home = studioHome(await settings.get('3d-builder.studioHome'));
  if (isBundled(home)) python.ready().catch((error) => context.log(`3D Studio: ${error.message}`));
}

export async function deactivate() {
  stopWatching();
}
