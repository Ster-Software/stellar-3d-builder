// 3D Builder's panel: one model as a project that prompts keep improving. On top the model and its menu, then the
// viewer (click a part to aim the next prompt at it), the running job, the versions and the prompt box.
import { useEffect, useMemo, useState } from 'react';
import { useExtension, usePanelState, useStellar, useT } from 'stellar';
import * as ui from 'stellar/ui';
import { Button, Empty, Menu, Select } from 'stellar/ui';
import { useGlbs, useModels, useStatus, useThumbs } from './data.js';
import { JobBar, Versions } from './parts.jsx';

// Stellar's own chat in a panel; an older Stellar has none, and then the worker chat is a tab of its own.
const EmbeddedChat = ui.Chat || null;
// Stellar's 3D viewer (since it took over this extension's); an older Stellar has none.
const ModelViewer = ui.ModelViewer || null;
// Stellar's diff of two texts: what a version changed in the source.
const DiffView = ui.DiffView || null;

// From this width the conversation sits beside the viewer; narrower, only its composer is shown, under the viewer.
const SIDE_BY_SIDE_PX = 760;
// The conversation beside the view: its width to start with, the least either side keeps while you drag, and the most
// the conversation gets.
const CHAT_WIDTH_PX = 420;
const MIN_SIDE_PX = 320;
const MAX_CHAT_PX = 768;
// Stellar's resize bar (as between panels); an older Stellar has none, and then the width stays as it is.
const Resizer = ui.Resizer || null;

// The model select's last choice: not a model, it opens "Nieuw model". No folder can have this name.
const NEW_MODEL = ' new';


// Until the status is known: as if all is there (a missing 3D Studio is said in a toast once it is known).
const UNKNOWN_STATUS = { studio: { ok: true }, blender: null };

export default function Panel() {
  const extension = useExtension();
  const [state] = useModels(extension);
  // The toolchain's status comes a moment later; nothing waits for it.
  const [status] = useStatus(extension);
  if (!state) return null;
  return <Builder extension={extension} state={state} status={status || UNKNOWN_STATUS} />;
}

function Builder({ extension, state, status }) {
  const t = useT();
  const stellar = useStellar();
  const [chosen, setChosen] = usePanelState('model', null);
  const [viewing, setViewing] = useState(null);
  const [comparing, setComparing] = useState(null);
  // A worker chat opened from Stellar's chat list: { model, chat }, shown beside its model.
  const [shownChat, setShownChat] = useState(null);
  // The selected parts: each click on a part adds it or takes it off again. `part`: them as one text, for the prompt.
  const [parts, setParts] = useState([]);
  const part = parts.length ? parts.join(', ') : null;
  const [pointPart, setPointPart] = useState(null);
  // The 3D cursor: a point on the model in Blender coordinates (meters), set by a click like the part under it.
  const [point, setPoint] = useState(null);
  // What a version changed in model.py (Versions' menu): shown in place of the 3D view until closed.
  const [source, setSource] = useState(null);
  const showSource = (version) => extension.call('sources', { model: meta.name, version }).then(setSource, () => {});
  const [cursorMode, setCursorMode] = usePanelState('cursorMode', false);
  const [creating, setCreating] = useState(false);
  const [showChat, setShowChat] = usePanelState('chat', false);

  const { models, jobs } = state;
  const meta = models.find((m) => m.name === chosen) || models[0] || null;
  const job = meta ? jobs.find((j) => j.model === meta.name) : null;
  const busy = Boolean(job && !job.error);
  // The agent of the worker chat: the model's own (model.json), else the default from the settings; for a new model
  // the one chosen here before it exists.
  const defaultAgent = useDefaultAgent(extension);
  const [newAgent, setNewAgent] = usePanelState('newAgent', null);
  const agent = meta?.agent || defaultAgent;
  const chat = useWorkerChat(extension, meta?.name, job?.chat, agent, shownChat);
  const [frame, wide, frameWidth] = useWide(SIDE_BY_SIDE_PX);
  // Before there is a model: an empty worker chat (Stellar's own), whose first message makes the model.
  const draftAgent = newAgent || defaultAgent;
  const draft = useDraftChat(extension, !meta || creating, draftAgent);
  useEffect(() => extension.on('adopted', ({ model }) => { setChosen(model); setCreating(false); }), [extension]);
  // Its worker chat opened from Stellar's chat list: that model, with that chat beside it.
  useEffect(() => {
    const show = (shown) => {
      if (!shown?.model) return;
      setChosen(shown.model);
      setCreating(false);
      if (!shown.chat) return;
      setShownChat({ model: shown.model, chat: shown.chat });
      setShowChat(true);
    };
    extension.call('takeShow').then(show, () => {});
    return extension.on('show', (shown) => {
      show(shown);
      extension.call('takeShow').catch(() => {});
    });
  }, [extension]);
  // Its first message only talked: no model after all, back to the empty worker chat.
  useEffect(() => extension.on('unadopted', () => setCreating(true)), [extension]);
  const [chatWidth, setChatWidth] = usePanelState('chatWidth', CHAT_WIDTH_PX);
  const clampChat = (w) => Math.round(Math.min(Math.max(w, MIN_SIDE_PX), MAX_CHAT_PX, Math.max(MIN_SIDE_PX, frameWidth - MIN_SIDE_PX)));
  const chatShown = Boolean(EmbeddedChat && chat && showChat && wide);

  // A new current version (a prompt finished, here or in a chat) is what you see next; another model starts fresh.
  useEffect(() => { setViewing(meta?.current ?? null); setComparing(null); }, [meta?.name, meta?.current]);
  useEffect(() => { setParts([]); setPoint(null); setSource(null); }, [meta?.name]);
  useEffect(() => {
    if (meta) extension.call('select', { model: meta.name, version: viewing, part, point }).catch(() => {});
  }, [extension, meta?.name, viewing, part, point?.join(',')]);
  const clearPart = () => { setParts([]); setPoint(null); };

  const shown = useMemo(() => {
    if (!meta) return [];
    return [viewing, comparing].filter((n) => n != null).map((n) => meta.versions.find((v) => v.n === n)).filter(Boolean);
  }, [meta, viewing, comparing]);
  const { items: glbs, error: glbError } = useGlbs(extension, meta?.name, shown);
  const [viewError, setViewError] = useState(null);
  useEffect(() => { setViewError(null); }, [meta?.name, viewing, comparing]);
  // A model that would not load: a toast, not a message in the panel.
  const loadError = glbError || viewError;
  useEffect(() => { if (loadError) extension.call('report', { error: loadError }).catch(() => {}); }, [extension, loadError]);
  const thumbs = useThumbs(extension, meta?.name, meta ? meta.versions.map((v) => v.n).join(',') : '');

  /** A user action; a failure is a toast from the main code (never a message in the panel). */
  const act = async (method, args, onOk) => {
    const result = await extension.call(method, args).catch((e) => {
      extension.call('report', { error: e.message }).catch(() => {});
      return { ok: false };
    });
    if (!result?.ok) return false;
    onOk?.(result);
    return true;
  };

  /** ⋮ → Hernoemen: Stellar's small dialog with the model's name; the folder stays as it is. */
  const renameModel = async () => {
    const title = await stellar.dialogs.prompt({ title: t('rename'), label: t('name'), value: meta.title || meta.name, confirm: t('rename') });
    // The folder follows the name: the panel goes along to it.
    if (title && title !== (meta.title || meta.name)) act('rename', { model: meta.name, title }, (r) => { if (r.meta?.name) setChosen(r.meta.name); });
  };
  /** Deleting asks first, in Stellar's dialog; there is no way back. */
  const deleteVersion = async (n) => {
    if (!await stellar.dialogs.confirm({ title: t('confirmDelete.version', { n }), subtitle: t('confirmDelete.versionText'), destructive: true })) return;
    act('deleteVersion', { model: meta.name, version: n }, () => {
      if (viewing === n) setViewing(null);
      if (comparing === n) setComparing(null);
    });
  };
  const deleteModel = async () => {
    const name = meta.title || meta.name;
    if (!await stellar.dialogs.confirm({ title: t('confirmDelete.model', { model: name }), subtitle: t('confirmDelete.modelText'), destructive: true })) return;
    act('deleteModel', { model: meta.name });
  };
  const openBlender = (version) => act('openBlender', { model: meta.name, version: version ?? viewing });
  if (!meta || (creating && !busy)) {
    // Starting a model: the same view as a model's, the empty studio and beside it an empty worker chat; its first
    // message makes the model (service.mjs adoptDraft) and the panel switches to it. Narrow: the chat's composer over
    // the bottom of the view. Back to the model you came from, top left.
    // The empty worker chat when this Stellar embeds chats: the whole chat beside the view, or its composer under it.
    const placeholderNew = t('placeholder.create');
    // The same buttons over the top as for a model: the select on "Nieuw model" (another model goes back to it), and the
    // conversation's toggle.
    const draftShown = Boolean(draft && wide && showChat);
    const back = (
      <>
        {/* The model choice top left and the agent choice top right, always, as for a model. */}
        <div data-stellar-drag="" className="flex min-w-0 items-center gap-1">
          <ModelSelect models={models} value={NEW_MODEL} onPick={(name) => { if (name !== NEW_MODEL) { setChosen(name); setCreating(false); } }} />
        </div>
        <div data-stellar-drag="" className="ml-auto flex items-center gap-1">
          {draft && <AgentSelect value={draftAgent} onPick={setNewAgent} />}
          {draft && wide && <ChatToggle on={draftShown} onToggle={() => setShowChat(!showChat)} />}
        </div>
      </>
    );
    return (
      <div ref={frame} data-panel-edge="" className="flex h-full min-h-0 flex-col">
        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {ModelViewer ? (
              <ModelViewer models={[]} header={back}
                footer={!draftShown && draft ? <EmbeddedChat skill="3d-builder" chat={draft} view="composer" placeholder={placeholderNew} /> : null} />
            ) : <Empty className="flex-1">{t('needsStellar')}</Empty>}
          </div>
          {draftShown && (
            <div className="min-h-0 shrink-0 overflow-hidden border-l border-border bg-card" style={{ width: clampChat(chatWidth) }}>
              <EmbeddedChat skill="3d-builder" chat={draft} placeholder={placeholderNew} emptyTitle={t('greeting.newTitle')} emptyText={t('greeting.newText')} />
            </div>
          )}
        </div>
      </div>
    );
  }

  const hasVersions = meta.versions.length > 0;
  const comparingVersion = comparing != null;
  const fromVersion = viewing != null && viewing !== meta.current ? viewing : null;
  const placeholder = part ? t('placeholder.part', { part }) : t('placeholder.improve');
  // What the next prompt is about, above the worker chat's composer.
  // The same as context of the worker chat's next message (<Chat context>): chips above its prompt, lines for the skill.
  const context = [
    // Which model and version, always (no ×): the agent reads it with every message.
    { id: 'model', label: meta.title || meta.name, removable: false, icon: 'Cube',
      text: `model: ${meta.path}/model.py (${viewing != null ? `v${viewing}` : 'new'})` },
    ...parts.map((name) => ({ id: `part:${name}`, label: name, text: `part: ${name}`, icon: 'Square' })),
    ...(point ? [{ id: 'point', label: t('atPoint', { point: point.map((n) => n.toFixed(3)).join(' ') }),
      text: `point: ${point.map((n) => n.toFixed(3)).join(' ')}${pointPart ? ` (on ${pointPart})` : ''}`, icon: 'Crosshair' }] : []),
    ...(fromVersion != null ? [{ id: 'version', label: t('fromVersion', { n: fromVersion }),
      text: `version: v${fromVersion} (build on this older version)`, icon: 'History' }] : []),
  ];
  const removeContext = (id) => {
    if (id.startsWith('part:')) setParts((list) => list.filter((name) => `part:${name}` !== id));
    if (id === 'point') setPoint(null);
    if (id === 'version') setViewing(meta.current);
  };
  // Over the bottom of the 3D view (Viewer's footer): progress, and the prompt box unless the conversation is beside it.
  const prompt = meta.kind === 'sand3d' && EmbeddedChat && chat ? (
    // The worker chat's own composer is the prompt box: what is typed there goes to the agent as is; the skill asks
    // which part and version are selected here, and the turn becomes a version. Beside the view, the conversation's.
    !chatShown && (
      <>
        <EmbeddedChat skill="3d-builder" chat={chat} view="composer" placeholder={placeholder} context={context} onContextRemove={removeContext} />
      </>
    )
  ) : null;
  // While the agent works, the conversation beside the view shows it (its trace, a question, permission): no bar for
  // that here. Building still gets one; a failure is a toast.
  const agentAtWork = Boolean(job && !job.error && ['start', 'agent', 'waiting', 'fix'].includes(job.step));
  const jobShown = job && !(chatShown && agentAtWork) ? job : null;
  const footer = prompt ? (
    <>
      {prompt}
    </>
  ) : null;
  // Over the 3D view: the model and its versions top left, the buttons top right; between them clicks go to the view.
  // Each group is a place to drag the panel by (DragArea's data-stellar-drag).
  const header = (
    <>
      <div data-stellar-drag="" className="flex min-w-0 items-center gap-1">
        <ModelSelect models={models} value={meta.name} onPick={(name) => (name === NEW_MODEL ? setCreating(true) : setChosen(name))} />
        {hasVersions && (
          <Versions meta={meta} thumbs={thumbs} viewing={viewing} comparing={comparing}
            onView={(n) => { setViewing(n); if (n === comparing) setComparing(null); }}
            onCompare={(n) => setComparing(n)}
            onRestore={(n) => act('restore', { model: meta.name, version: n })}
            onBlender={openBlender} onSource={DiffView ? showSource : null}
            onDelete={deleteVersion} />
        )}
      </div>
      <div className="ml-auto flex flex-col items-end gap-2">
      <div data-stellar-drag="" className="flex items-center gap-1">
        {/* Every button up here the same: outlined, 28px (Versions too); on: the icon filled, as Stellar's sidebar button. */}
        <Menu items={[
          { label: t('rename'), icon: 'PencilPlain', onClick: renameModel },
          ...(hasVersions ? [{ label: t('openBlender'), icon: 'ExternalLink', onClick: () => openBlender() }] : []),
          ...(meta.kind === 'sand3d' ? [{ label: t('openSource'), icon: 'FileCode', onClick: () => stellar.openFile(`${meta.path}/model.py`) }] : []),
          { separator: true },
          { label: t('deleteModel'), icon: 'Trash2', destructive: true, onClick: deleteModel },
        ]} trigger={({ toggle, open }) => (
          <Button size="icon-sm" aria-label={t('more')} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            <ui.Icon name="EllipsisHorizontal" size={14} />
          </Button>
        )} />
        {/* Last, against the side where the conversation opens. */}
        {EmbeddedChat && meta.kind === 'sand3d' && (
          <AgentSelect value={agent} onPick={(next) => { if (next !== agent) act('setAgent', { model: meta.name, agent: next }); }} />
        )}
        {EmbeddedChat && chat && wide && <ChatToggle on={chatShown} onToggle={() => setShowChat(!showChat)} />}
      </div>
      {/* What runs (building, the agent at work): top right under the buttons, always as wide. */}
      {jobShown && <div className="w-72 max-w-full"><JobBar job={jobShown} onStop={() => extension.call('stop', { model: meta.name })} /></div>}
      </div>
    </>
  );
  // The 3D cursor: a button in the viewer's toolbar (its children), only where parts can be picked.
  const cursorButton = meta.kind === 'sand3d' && !comparingVersion && (
    <Button size="icon-sm" variant={cursorMode ? 'default' : 'outline'} aria-pressed={cursorMode} aria-label={t('cursor')}
      title={t('cursor')} onClick={() => { setCursorMode(!cursorMode); if (cursorMode) setPoint(null); }}>
      <ui.Icon name="Crosshair" size={14} />
    </Button>
  );
  return (
    // data-panel-edge: no padding from Stellar; the 3D view and the conversation run against the sides, the controls
    // (header, notices, progress, composer) keep 12px themselves.
    <div ref={frame} data-panel-edge="" className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col">
            {source && DiffView ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex shrink-0 items-center gap-2 px-3 py-2">
                  <span className="text-sm font-medium">{t('sourceTitle', { from: source.parent == null ? '–' : `v${source.parent}`, to: `v${source.version}` })}</span>
                  <Button size="icon-sm" className="ml-auto" aria-label={t('dismiss')} onClick={() => setSource(null)}><ui.Icon name="X" size={14} /></Button>
                </div>
                <div className="min-h-0 flex-1"><DiffView original={source.original} modified={source.modified} path="model.py" /></div>
              </div>
            ) : ModelViewer ? (
              <ModelViewer models={glbs ? glbs.map((g) => ({ key: g.key, data: g.buffer, label: g.label })) : []}
                frameKey={meta.name} header={header} footer={footer}
                onError={(error) => setViewError(error.message || String(error))}
                selectable={meta.kind === 'sand3d' && !comparingVersion} selected={parts} point={point} cursorMode={cursorMode}
                onPick={(hit) => {
                  // Each click on a part adds it or takes it off again; beside the model, the selection goes. With the
                  // 3D cursor on, a click puts the point there and adds that part (without taking it off).
                  if (!hit) { clearPart(); return; }
                  if (hit.point) {
                    setParts((list) => (list.includes(hit.part) ? list : [...list, hit.part]));
                    setPoint(hit.point);
                    setPointPart(hit.part);
                    return;
                  }
                  setParts((list) => (list.includes(hit.part) ? list.filter((name) => name !== hit.part) : [...list, hit.part]));
                }}
                onStopCompare={() => setComparing(null)}>
                {cursorButton}
              </ModelViewer>
            ) : <Empty className="flex-1">{t('needsStellar')}</Empty>}
          </div>
        </div>
        {chatShown && (
          // The conversation beside the viewer (wide enough), against the right side, with its composer at the bottom.
          <div className="relative flex min-h-0 shrink-0 flex-col border-l border-border bg-card" style={{ width: clampChat(chatWidth) }}>
            {Resizer && (
              <Resizer axis="x" size={clampChat(chatWidth)} className="-left-1 right-auto"
                onResize={(start, delta) => setChatWidth(clampChat(start - delta))} onReset={() => setChatWidth(CHAT_WIDTH_PX)} />
            )}
            <div className="min-h-0 flex-1 overflow-hidden"><EmbeddedChat skill="3d-builder" chat={chat} placeholder={placeholder} context={context} onContextRemove={removeContext}
              emptyTitle={meta.title || meta.name} emptyText={t('placeholder.improve')} /></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The id of the model's worker chat: from the running job, the one opened from Stellar's chat list, else asked once per model. */
function useWorkerChat(extension, model, fromJob, agent, shown) {
  const [found, setFound] = useState({ model: null, chat: null });
  useEffect(() => {
    if (!model || !EmbeddedChat) return undefined;
    let current = true;
    extension.call('chatOf', { model }).then((chat) => { if (current) setFound({ model, chat }); }, () => {});
    return () => { current = false; };
  }, [extension, model, fromJob, agent]);
  // One opened from Stellar's chat list stays until another model is shown.
  // Without a model (none yet, or a new one) there is no worker chat: undefined must not match an absent `shown`.
  if (!model) return null;
  return fromJob || (shown && shown.model === model ? shown.chat : null) || (found.model === model ? found.chat : null);
}

/** A callback ref for an element, whether it is at least `px` wide, and its width; follows its size (also when it changes). */
function useWide(px) {
  const [node, setNode] = useState(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width >= px, width];
}

/** The empty worker chat for a new model while `active` (no model yet, or "Nieuw model"): its id, or null. */
function useDraftChat(extension, active, agent) {
  const [draft, setDraft] = useState(null);
  useEffect(() => {
    if (!active || !EmbeddedChat || !agent) return undefined;
    let current = true;
    extension.call('draftChat', { agent }).then((chat) => { if (current) setDraft(chat); }, () => {});
    return () => { current = false; };
  }, [extension, active, agent]);
  return active ? draft : null;
}

/** The models, and as the last choice a new one ("Nieuw model", value NEW_MODEL). */
function ModelSelect({ models, value, onPick }) {
  const t = useT();
  return (
    <div className="min-w-0 max-w-56">
      <Select size="sm" value={value} label={t('model')} onChange={onPick}
        options={[
          ...models.map((m) => ({ value: m.name, label: m.title || m.name })),
          { value: NEW_MODEL, label: t('newModel'), leading: <ui.Icon name="Plus" size={14} /> },
        ]} />
    </div>
  );
}

/** Shows or hides the conversation beside the view; on, its icon filled (as Stellar's sidebar button). */
function ChatToggle({ on, onToggle }) {
  const t = useT();
  return (
    <Button size="icon-sm" aria-pressed={on} aria-label={t('conversation')} title={t('conversation')} onClick={onToggle}>
      <ui.Icon name={on ? 'PanelLeftActive' : 'PanelLeft'} size={14} className="-scale-x-100" />
    </Button>
  );
}

/** The default agent for a new model's worker chat (Settings → Extensies → 3D Builder); null until known. */
function useDefaultAgent(extension) {
  const [agent, setAgent] = useState(null);
  useEffect(() => { extension.call('defaultAgent').then(setAgent, () => setAgent('claude')); }, [extension]);
  return agent;
}

const AGENTS = [{ value: 'claude', label: 'Claude', icon: 'Claude' }, { value: 'codex', label: 'Codex', icon: 'OpenAI' }];

/** Which agent works on the model: Claude or Codex, with its mark. */
function AgentSelect({ value, onPick }) {
  const t = useT();
  if (!value) return null;
  return (
    <Select size="sm" value={value} label={t('agent')} onChange={onPick}
      options={AGENTS.map((a) => ({ value: a.value, label: a.label, leading: <ui.Icon name={a.icon} size={14} /> }))} />
  );
}
