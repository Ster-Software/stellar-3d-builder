// What 3D Builder does with a model, the same for the panel and for agents' tools (mcp.mjs): make one from a prompt
// or an image, improve it with a prompt (all of it or one part), build a version after an agent edited it, go back to
// a version. One job per model at a time; its steps are told to the panel as they happen.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  KINDS, SOURCE_FILE, addVersion, exists, isModelName, listModels, modelDir, newMeta, readMeta,
  slugOf, takenNames, uniqueName, versionDir, versionOf, withCurrent, writeMeta,
} from './store.mjs';
import { apiSheet, buildModel, makeThumb, runStudio, studioStatus } from './studio.mjs';
import { createPrompt, fixPrompt, improvePrompt } from './prompts.mjs';
import { readImages, saveRefs } from './refs.mjs';
import { askWorker } from './worker.mjs';

const FIX_ATTEMPTS = 2;
const GLB = 'model.glb';
const PREVIEW = 'preview.png';
const THUMB = 'thumb.png';
export const API_FILE = 'SAND3D.md';
/** The agents a worker chat can have. */
export const AGENTS = ['claude', 'codex'];

/** A user-facing error with a code the panel can explain (and offer a fix for). */
export class BuilderError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/**
 * `deps`: `home()` → 3D Studio's folder, `chats` (stellar/extension), `emit(event, data)` to the panel, `log(text)`.
 */
export function createBuilder(deps) {
  const jobs = new Map();
  const jobKey = (root, model) => `${root}::${model}`;

  const publish = (root, job) => deps.emit('job', { root, job });
  const changed = (root, model) => deps.emit('changed', { root, model });

  function setJob(root, model, patch) {
    const key = jobKey(root, model);
    const job = patch === null ? null : { ...(jobs.get(key) || { model, startedAt: Date.now() }), ...patch };
    if (job) jobs.set(key, job); else jobs.delete(key);
    publish(root, job || { model, done: true });
    return job;
  }

  /** Runs `work(step)` as the model's job; one at a time per model. Failures stay on the job until dismissed. */
  async function runJob(root, model, kind, work) {
    const running = jobs.get(jobKey(root, model));
    if (running && !running.error) throw new BuilderError('busy', `${model} is al bezig.`);
    const controller = new AbortController();
    setJob(root, model, { kind, step: 'start', detail: '', error: null, code: null, startedAt: Date.now() });
    const step = (name, detail = '') => setJob(root, model, { step: name, detail });
    abortControllers.set(jobKey(root, model), controller);
    try {
      const result = await work(step, controller.signal);
      setJob(root, model, null);
      changed(root, model);
      return result;
    } catch (error) {
      deps.log(`${model}: ${error.stack || error.message}`);
      // Told as a toast (deps.onFailed), not kept on the panel: the job is over.
      setJob(root, model, null);
      deps.onFailed?.(model, error);
      changed(root, model);
      throw error;
    } finally {
      abortControllers.delete(jobKey(root, model));
    }
  }
  const abortControllers = new Map();

  async function requireStudio() {
    const home = await deps.home();
    try {
      await deps.prepare?.(home);
    } catch (error) {
      throw new BuilderError('pythonFailed', error.message, { home });
    }
    const status = await studioStatus(home);
    if (!status.ok) {
      throw new BuilderError(status.problem === 'setup' ? 'studioSetup' : 'studioMissing',
        status.problem === 'setup' ? `3D Studio is niet ingericht: draai ${status.home}/setup.sh.` : `3D Studio niet gevonden in ${status.home}.`,
        { home: status.home });
    }
    return status.home;
  }

  async function requireMeta(root, model) {
    if (!isModelName(model)) throw new BuilderError('noModel', `Geen model "${model}".`);
    const meta = await readMeta(root, model);
    if (!meta) throw new BuilderError('noModel', `Geen model "${model}" in ${path.join(root, 'models')}.`);
    return meta;
  }

  /** Builds models/<name>/model.py into v<n>/ (with a copy of the source) and records it as the new current version. */
  async function buildVersion(root, meta, { prompt, part, parent, refs = [] }, step) {
    const home = await requireStudio();
    const dir = modelDir(root, meta.name);
    const next = addVersion(meta, { prompt, part, parent, refs });
    const out = versionDir(root, meta.name, next.current);
    await fs.rm(out, { recursive: true, force: true });
    await fs.mkdir(out, { recursive: true });
    await fs.copyFile(path.join(dir, SOURCE_FILE), path.join(out, SOURCE_FILE));
    step('build');
    try {
      await buildModel(home, dir, out, { cwd: root, onLine: (line) => step('build', line.slice(0, 160)) });
    } catch (error) {
      await fs.rm(out, { recursive: true, force: true });
      throw error;
    }
    await makeThumb(path.join(out, PREVIEW), path.join(out, THUMB)).catch(() => null);
    const triangles = await readTriangles(out);
    const versions = next.versions.map((v) => (v.n === next.current ? { ...v, triangles } : v));
    // The name the agent gave it (TITLE in model.py), shown in the panel instead of the folder's.
    // Not once the user named it (rename).
    const title = next.titleByUser ? '' : titleOf(await fs.readFile(path.join(out, SOURCE_FILE), 'utf8').catch(() => ''));
    return writeMeta(root, { ...next, versions, ...(title ? { title } : {}) });
  }

  /** The agent of a model's worker chat: chosen in the panel (model.json), else the default from the settings. */
  async function agentOf(root, name) {
    const meta = await readMeta(root, name).catch(() => null);
    return AGENTS.includes(meta?.agent) ? meta.agent : (await deps.agent?.()) || 'claude';
  }

  let sheet = null;
  /** models/SAND3D.md: the sand3d API in the project, so the worker chat needs nothing outside it. */
  async function writeApiSheet(root) {
    sheet ??= apiSheet(await requireStudio()).catch((error) => { sheet = null; throw error; });
    const text = await sheet;
    const file = path.join(root, 'models', API_FILE);
    const old = await fs.readFile(file, 'utf8').catch(() => '');
    if (old !== text) await fs.writeFile(file, text);
    const ignore = path.join(root, 'models', '.gitignore');
    if (!(await exists(ignore))) await fs.writeFile(ignore, '__pycache__/\n');
  }

  /** The agent edits model.py; a failed build goes back to it with the error, a few times. */
  async function editAndBuild(root, meta, { prompt, part, parent, refs = [], workerPrompt }, step, signal) {
    const source = path.join(modelDir(root, meta.name), SOURCE_FILE);
    await writeApiSheet(root).catch((error) => deps.log(`SAND3D.md: ${error.message}`));
    const before = await fs.readFile(source, 'utf8');
    const onStatus = ({ status, tool, waiting, chatTitle, chat }) => {
      if (chat) {
        setJob(root, meta.name, { chat });
        deps.onWorker?.(chat, root, meta.name);
      }
      if (waiting) step('waiting', chatTitle);
      else if (tool || status) step('agent', tool || status);
    };
    step('agent');
    await askWorker(deps.chats, { model: meta.name, prompt: workerPrompt, provider: await agentOf(root, meta.name), onStatus, signal });
    if ((await fs.readFile(source, 'utf8')) === before) {
      throw new BuilderError('unchanged', 'De bron is niet veranderd; er is geen nieuwe versie.');
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await buildVersion(root, meta, { prompt, part, parent, refs }, step);
      } catch (error) {
        if (error instanceof BuilderError || attempt >= FIX_ATTEMPTS || signal.aborted) throw error;
        step('fix', String(attempt + 1));
        await askWorker(deps.chats, { model: meta.name, prompt: fixPrompt({ source, error: error.message }), provider: await agentOf(root, meta.name), onStatus, signal });
      }
    }
  }

  /** Puts the source of version `n` back as models/<name>/model.py. */
  async function restoreSource(root, name, n) {
    const from = path.join(versionDir(root, name, n), SOURCE_FILE);
    if (await exists(from)) await fs.copyFile(from, path.join(modelDir(root, name), SOURCE_FILE));
  }

  const describe = (meta) => ({ ...meta, path: path.join('models', meta.name) });

  return {
    /** The models of the project with their versions, and the running jobs. */
    async state(root) {
      const models = await listModels(root);
      const running = [...jobs.entries()].filter(([key]) => key.startsWith(`${root}::`)).map(([, job]) => job);
      return { models: models.map(describe), jobs: running };
    },

    dismiss(root, model) {
      const job = jobs.get(jobKey(root, model));
      if (job?.error) setJob(root, model, null);
    },

    /** Stops the model's job; a turn typed in the worker chat is stopped in that chat. */
    async stop(root, model) {
      const job = jobs.get(jobKey(root, model));
      if (job?.kind === 'chat' && job.chat) await deps.chats.stop(job.chat).catch(() => {});
      abortControllers.get(jobKey(root, model))?.abort();
    },

    /**
     * A new model: from a prompt (with reference images or not) the agent writes a sand3d source, then v1; from only an
     * image and no text the agent makes it from that image.
     */
    async create(root, { prompt, name, images = [] }) {
      const text = String(prompt || '').trim();
      const pictures = await readImages(images);
      if (!text && !pictures.length) throw new BuilderError('noPrompt', 'Beschrijf het model.');
      const { model, dir, meta } = await this.newModel(root, { prompt: text, name });
      const refs = await saveRefs(dir, pictures);
      const done = runJob(root, model, 'create', (step, signal) => editAndBuild(root, meta, {
        prompt: text, part: null, parent: null, refs,
        workerPrompt: createPrompt({ source: path.join(dir, SOURCE_FILE), prompt: text, refs: refs.map((r) => path.join(dir, r)) }),
      }, step, signal));
      return { model, done };
    },

    /**
     * A new model folder from 3D Studio's template, with no versions yet: what create starts from, and what a first
     * message in the empty worker chat makes (service.mjs adoptDraft). Its name comes from `name` or the prompt.
     */
    agentOf: (root, name) => agentOf(root, name),

    /** The agent for a model's worker chat from now on (its next prompt starts a chat with it, or finds that one again). */
    /**
     * A model made by a first message in the empty worker chat that is still the bare template after that turn (the
     * user only said hello): taken away again, the chat goes back to being the empty one. True when it did.
     */
    async dropIfUntouched(root, model) {
      const meta = await readMeta(root, model).catch(() => null);
      if (!meta || meta.versions.length || !meta.template) return false;
      const source = await fs.readFile(path.join(modelDir(root, model), SOURCE_FILE), 'utf8').catch(() => null);
      if (source == null || sha(source) !== meta.template) return false;
      await fs.rm(modelDir(root, model), { recursive: true, force: true });
      changed(root, model);
      return true;
    },

    /** The name people read (the folder stays): the user's, kept from now on over the agent's TITLE. */
    /**
     * The user's name for a model: kept as its title (over the agent's TITLE from now on), and its folder follows
     * (models/<slug of the name>/, with -2 … when taken). Not while it is busy. Returns the meta under its new name.
     */
    async rename(root, { model, title }) {
      const name = String(title || '').trim().slice(0, 60);
      if (!name) throw new BuilderError('noTitle', 'Geef een naam op.');
      const meta = await requireMeta(root, model);
      if (this.busy(root, model)) throw new BuilderError('busy', `${meta.title || model} is bezig; hernoem het straks.`);
      const wanted = slugOf(name);
      const folder = wanted === model ? model : uniqueName(wanted, (await takenNames(root)).filter((n) => n !== model));
      if (folder !== model) await fs.rename(modelDir(root, model), modelDir(root, folder));
      const next = await writeMeta(root, { ...meta, name: folder, title: name, titleByUser: true });
      changed(root, model);
      if (folder !== model) changed(root, folder);
      return describe(next);
    },

    async setAgent(root, { model, agent }) {
      if (!AGENTS.includes(agent)) throw new BuilderError('badAgent', `Onbekende agent: ${agent}`);
      const meta = await requireMeta(root, model);
      const next = await writeMeta(root, { ...meta, agent });
      changed(root, model);
      return describe(next);
    },

    async newModel(root, { prompt = '', name = '', agent = null } = {}) {
      const home = await requireStudio();
      const model = uniqueName(isModelName(name) ? name : slugOf(name || prompt || 'model'), await takenNames(root));
      const dir = modelDir(root, model);
      await runStudio(home, ['new', dir], { cwd: root });
      // The template as it was made: a source that still is that is no model yet (no version, see buildIfEdited).
      const template = sha(await fs.readFile(path.join(dir, SOURCE_FILE), 'utf8').catch(() => ''));
      const meta = await writeMeta(root, {
        ...newMeta({ name: model, kind: KINDS.SAND3D, prompt }), template, ...(AGENTS.includes(agent) ? { agent } : {}),
      });
      changed(root, model);
      return { model, dir, meta };
    },

    /** Improves a model with a prompt, from its current version or `fromVersion`, optionally only one part. */
    async improve(root, { model, prompt, part = null, point = null, fromVersion = null, images = [] }) {
      if (point != null && !(Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))) {
        throw new BuilderError('badPoint', 'Een punt is drie getallen: x, y en z in meters.');
      }
      if (!String(prompt || '').trim()) throw new BuilderError('noPrompt', 'Wat moet er anders?');
      const meta = await requireMeta(root, model);
      if (meta.kind !== KINDS.SAND3D) throw new BuilderError('imageModel', 'Een model uit een afbeelding heeft geen bron om te verbeteren; maak een nieuwe variant.');
      await requireStudio();
      const base = fromVersion ?? meta.current;
      if (base != null && !versionOf(meta, base)) throw new BuilderError('noVersion', `Versie v${base} bestaat niet.`);
      const dir = modelDir(root, model);
      const refs = await saveRefs(dir, await readImages(images));
      const done = runJob(root, model, 'improve', async (step, signal) => {
        if (base != null && base !== meta.current) await restoreSource(root, model, base);
        try {
          return await editAndBuild(root, meta, {
            prompt, part, parent: base, refs,
            workerPrompt: improvePrompt({
              source: path.join(dir, SOURCE_FILE), prompt, part, point, fromVersion: base, refs: refs.map((r) => path.join(dir, r)),
            }),
          }, step, signal);
        } catch (error) {
          // The source goes back to what the version list says is current, so the next prompt starts from there.
          if (meta.current != null) await restoreSource(root, model, meta.current).catch(() => {});
          throw error;
        }
      });
      return { model, done };
    },

    /** Whether a model is busy now (a job that has not failed). */
    busy(root, model) {
      const job = jobs.get(jobKey(root, model));
      return Boolean(job && !job.error);
    },

    /** A turn the user started in the worker chat itself: shown as the model's job while the agent works. */
    chatTurn(root, model, chat) {
      if (this.busy(root, model)) return;
      setJob(root, model, { kind: 'chat', step: 'agent', detail: '', chat, startedAt: Date.now(), error: null, code: null });
    },
    chatTool(root, model, tool) {
      if (jobs.get(jobKey(root, model))?.kind === 'chat') setJob(root, model, { detail: tool });
    },
    /** That turn is over: its job goes (buildIfEdited may start the build next). */
    endChatTurn(root, model) {
      if (jobs.get(jobKey(root, model))?.kind === 'chat') setJob(root, model, null);
    },

    /**
     * After a turn the user typed in the worker chat itself: when model.py differs from the current version's, it
     * becomes a new version with that prompt (and `part`, what was selected in the panel). Resolves with whether it built.
     */
    async buildIfEdited(root, { model, prompt = '', part = null }) {
      const meta = await requireMeta(root, model);
      if (meta.kind !== KINDS.SAND3D || this.busy(root, model)) return false;
      const dir = modelDir(root, model);
      const source = await fs.readFile(path.join(dir, SOURCE_FILE), 'utf8').catch(() => null);
      const current = meta.current == null ? null
        : await fs.readFile(path.join(versionDir(root, model, meta.current), SOURCE_FILE), 'utf8').catch(() => null);
      if (source == null || source === current) return false;
      // Still the template (the agent only talked): no version of that.
      if (meta.current == null && meta.template && sha(source) === meta.template) return false;
      await runJob(root, model, 'build', (step) => buildVersion(root, meta, { prompt, part, parent: meta.current }, step));
      return true;
    },

    /** An agent edited models/<name>/model.py itself: build it as a new version with its prompt. */
    async buildEdited(root, { model, prompt = '', part = null }) {
      const meta = await requireMeta(root, model);
      if (meta.kind !== KINDS.SAND3D) throw new BuilderError('imageModel', 'Dit model komt uit een afbeelding en heeft geen bron.');
      const done = runJob(root, model, 'build', (step) => buildVersion(root, meta, { prompt, part, parent: meta.current }, step));
      return { model, done };
    },

    /**
     * Deletes version `version` (its folder): gone from the list; when it was the current one, the one before becomes
     * current (its source back in model.py). Returns the model as it is now.
     */
    async deleteVersion(root, { model, version }) {
      const meta = await requireMeta(root, model);
      if (this.busy(root, model)) throw new BuilderError('busy', `${meta.title || model} is bezig.`);
      if (!versionOf(meta, version)) throw new BuilderError('noVersion', `Versie v${version} bestaat niet.`);
      await fs.rm(versionDir(root, model, version), { recursive: true, force: true });
      const versions = meta.versions.filter((v) => v.n !== version);
      const current = meta.current === version ? (versions.at(-1)?.n ?? null) : meta.current;
      if (current != null && current !== meta.current) await restoreSource(root, model, current);
      const next = await writeMeta(root, { ...meta, versions, current });
      changed(root, model);
      return describe(next);
    },

    /** Deletes the whole model (its folder in models/). */
    async deleteModel(root, { model }) {
      const meta = await requireMeta(root, model);
      if (this.busy(root, model)) throw new BuilderError('busy', `${meta.title || model} is bezig.`);
      await fs.rm(modelDir(root, model), { recursive: true, force: true });
      changed(root, model);
    },

    async restore(root, { model, version }) {
      const meta = await requireMeta(root, model);
      const next = withCurrent(meta, version);
      await restoreSource(root, model, version);
      await writeMeta(root, next);
      changed(root, model);
      return describe(next);
    },

    async versions(root, { model }) {
      return describe(await requireMeta(root, model));
    },

    /** The files of a version: absolute paths of its GLB, render, thumbnail, .blend and source. */
    async files(root, { model, version }) {
      const meta = await requireMeta(root, model);
      const n = version ?? meta.current;
      if (!versionOf(meta, n)) throw new BuilderError('noVersion', `Versie v${n} bestaat niet.`);
      const dir = versionDir(root, model, n);
      const file = async (name) => ((await exists(path.join(dir, name))) ? path.join(dir, name) : null);
      return { meta, version: n, dir, glb: await file(GLB), preview: await file(PREVIEW), thumb: await file(THUMB), blend: await file('model.blend'), source: await file(SOURCE_FILE) };
    },
  };
}

/** `TITLE = '…'` at the top level of a model.py: the model's name as people read it, or ''. */
export function titleOf(source) {
  const found = /^TITLE\s*=\s*(['"])(.+?)\1\s*$/m.exec(String(source || ''));
  return found ? found[2].trim().slice(0, 60) : '';
}

const sha = (text) => crypto.createHash('sha1').update(String(text)).digest('hex');

async function readTriangles(out) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(out, 'manifest.json'), 'utf8'));
    return manifest.checks?.triangles ?? null;
  } catch {
    return null;
  }
}
