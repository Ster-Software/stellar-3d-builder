// The worker chat of a model: one Stellar chat per model ("3D · <name>") that edits its model.py. The same chat is
// used again for the next prompt, so it remembers what it did; when the user closed it, a new one starts.
const BUSY = new Set(['bezig', 'in de wachtrij', 'berichten in het postvak']);
const DONE = 'klaar';
const NOT_STARTED = 'nieuw';
/** "wacht op toestemming", "wacht op antwoord op een vraag", …: the user has to do something in the chat. */
export const isWaiting = (status) => String(status || '').startsWith('wacht op');
const POLL_MS = 1500;
const START_GRACE_MS = 8000;
const TURN_TIMEOUT_MS = 15 * 60 * 1000;

export const workerTitle = (model) => `3D · ${model}`;
// The empty worker chat the panel shows before there is a model: its first message makes one (service.mjs).
export const DRAFT_TITLE = '3D · nieuw model';
// What a worker chat is for, kept by its agent for every message (also what the user types there): a role of 3D Builder.
// The role Stellar gives a chat with instructions from an extension is named after the extension (chat list: `role`).
const ROLE_NAME = '3D Builder';
const hasRole = (chat) => chat.role === ROLE_NAME;

export const WORKER_INSTRUCTIONS = 'This is the worker chat of 3D Builder in Stellar. Every message here is about the 3D '
  + 'model shown in its panel (a new one when the chat starts empty). Use the 3d-builder skill for how it works (as a '
  + 'command: /3d-builder in Claude, $3d-builder in Codex): read it before anything else.';

/**
 * Of several chats with the same title (more were made before, or another one was left): the newest with a
 * conversation, else the newest. Chats come in the order they were made.
 */
const pick = (list) => list.filter((c) => c.lastReply).at(-1) || list.at(-1) || null;

// A worker chat being looked up or made, per title and agent: who asks at the same time waits for the same one,
// instead of each making a chat of its own.
const making = new Map();
const once = (key, make) => {
  if (!making.has(key)) making.set(key, make().finally(() => making.delete(key)));
  return making.get(key);
};

/** That chat: the embedded one with DRAFT_TITLE, else a new, empty one. Null on a Stellar that can't embed. */
export function draftWorker(chats, { provider = 'claude' } = {}) {
  return once(`${DRAFT_TITLE}|${provider}`, async () => {
    const found = pick((await chats.list()).filter((c) => c.title === DRAFT_TITLE && c.embedded && c.provider === provider && hasRole(c)));
    if (found) return found.id;
    const made = await chats.new({ title: DRAFT_TITLE, provider, embed: true, instructions: WORKER_INSTRUCTIONS });
    return made?.id || null;
  });
}

/**
 * The model's worker chat with `provider`, made empty when there is none yet (an agent just chosen for it), so the
 * panel always shows Stellar's own chat and composer. Null on a Stellar that can't embed.
 */
export function ensureWorker(chats, model, provider) {
  return once(`${workerTitle(model)}|${provider}`, async () => {
    const found = await findWorker(chats, model, provider);
    if (found?.embedded) return found.id;
    const made = await chats.new({ title: workerTitle(model), provider, embed: true, instructions: WORKER_INSTRUCTIONS });
    return made?.id || null;
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends `prompt` to the model's worker chat and resolves when its turn is over. `onStatus(text)` gets the chat's
 * status ("bezig", "wacht op toestemming", …) and the tools it runs while it works.
 */
// Whether this Stellar embeds chats (chats.new({ embed }) answers with an id). Unknown until the first new chat.
let embedding = null;

/** The model's worker chat: the one embedded in this panel; on a Stellar without embedding, the tab with its title. */
export async function findWorker(chats, model, provider = null) {
  const title = workerTitle(model);
  // With an agent chosen for the model: only its chat with that agent (another agent's stays, unused).
  const list = (await chats.list()).filter((c) => c.title === title && (!provider || c.provider === provider));
  // Embedded and with 3D Builder's role (WORKER_INSTRUCTIONS); an older one without it is left, a new one takes over.
  const embedded = pick(list.filter((c) => c.embedded && hasRole(c)));
  if (embedded) embedding = true;
  return embedded || (embedding === false ? pick(list) : null);
}

/** The skill as a command: "/3d-builder" for Claude, "$3d-builder" for Codex (its way of naming a skill). */
export const forAgent = (prompt, provider) => (provider === 'codex' ? String(prompt).replace(/^\/3d-builder\b/, '$3d-builder') : prompt);

export async function askWorker(chats, { model, prompt: text, provider = 'claude', onStatus = () => {}, signal }) {
  const title = workerTitle(model);
  let chat = await findWorker(chats, model, provider);
  // The model's agent: its worker chat with that agent, or a new one.
  const prompt = forAgent(text, chat?.provider || provider);
  if (chat) await chats.send(chat.id, prompt);
  else {
    // Embedded: no tab; the panel shows it (<Chat>). A Stellar without embedding answers without an id: then a tab,
    // found by its title from then on. An old tab of this model is left alone once embedding works.
    const made = await chats.new({ prompt, title, provider, embed: true, instructions: WORKER_INSTRUCTIONS });
    embedding = Boolean(made?.id);
    chat = made?.id ? { id: made.id, title } : (await chats.list()).filter((c) => c.title === title).at(-1) || null;
  }
  if (!chat) throw new Error('De werkchat kon niet starten.');
  onStatus({ chat: chat.id });
  const stopEvents = chats.onEvent((event) => {
    if (event.chat === chat.id && event.type === 'tool' && event.tool) onStatus({ tool: event.tool });
  });
  try {
    const started = Date.now();
    let seenBusy = false;
    for (;;) {
      if (signal?.aborted) {
        await chats.stop(chat.id).catch(() => {});
        throw new Error('Gestopt.');
      }
      await sleep(POLL_MS);
      const current = await chats.read(chat.id, { messages: 1 }).catch(() => null);
      if (!current) throw new Error('De werkchat is gesloten.');
      const { status } = current;
      const working = BUSY.has(status) || isWaiting(status);
      seenBusy ||= working;
      onStatus({ status, waiting: isWaiting(status), chatTitle: title, chat: chat.id });
      if (Date.now() - started > TURN_TIMEOUT_MS) throw new Error('De werkchat is na 15 minuten nog niet klaar.');
      if (working) continue;
      if (status === DONE && seenBusy) return { chat: chat.id, reply: lastText(current) };
      if (status === NOT_STARTED || (status === DONE && !seenBusy)) {
        if (Date.now() - started > START_GRACE_MS && status === DONE) return { chat: chat.id, reply: lastText(current) };
        continue;
      }
      throw new Error(`De werkchat stopte: ${status}.`);
    }
  } finally {
    stopEvents?.dispose?.();
    if (typeof stopEvents === 'function') stopEvents();
  }
}

function lastText(read) {
  const last = (read?.messages || []).at(-1);
  if (!last) return '';
  return String(last.text ?? last.content ?? '').trim();
}

/** For tests: forget what was learned about embedding. */
export const resetEmbedding = () => { embedding = null; };
