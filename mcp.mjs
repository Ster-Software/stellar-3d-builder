// 3D Builder's tools for agents: the same models and version lists as the panel (lib/service.mjs), so a prompt in a
// chat and one in the panel make versions of the same model. Agents know them as 3d-builder_<name>.
import fs from 'node:fs/promises';
import path from 'node:path';
import { tools, z } from 'stellar/extension';
import { builder, selectionOf, watchProject } from './lib/service.mjs';

function rootOf(project) {
  if (!project?.root) throw new Error('Open eerst een project in Stellar: de modellen staan in zijn map models/.');
  watchProject(project.root);
  return project.root;
}

const summary = (meta) => ({
  model: meta.name,
  ...(meta.title ? { title: meta.title } : {}),
  kind: meta.kind,
  folder: meta.path,
  source: meta.kind === 'sand3d' ? path.join(meta.path, 'model.py') : path.join(meta.path, 'source.png'),
  current: meta.current,
  versions: meta.versions.map((v) => ({
    version: v.n, prompt: v.prompt, part: v.part, from: v.parent, triangles: v.triangles, at: v.at,
    references: (v.refs || []).map((ref) => path.join(meta.path, ref)),
  })),
});

/** The finished version as text plus its render, so the agent sees what came out. */
async function withRender(root, model, version, lead) {
  const files = await builder.files(root, { model, version });
  const meta = files.meta;
  const text = `${lead}\n${JSON.stringify({ ...summary({ ...meta, path: path.join('models', model) }), glb: files.glb, render: files.preview }, null, 2)}`;
  const content = [{ type: 'text', text }];
  if (files.preview) content.push({ type: 'image', mimeType: 'image/png', data: (await fs.readFile(files.preview)).toString('base64') });
  return { content };
}

async function finish(root, started, lead) {
  const meta = await started.done;
  return withRender(root, started.model, meta.current, `${lead} v${meta.current} van ${started.model}.`);
}

const model = z.string().describe('The model\'s folder name under models/ (see 3d-builder_models)');
const images = z.array(z.string()).max(4).optional()
  .describe('Reference images (PNG, JPEG or WebP; paths absolute or relative to the project), kept in models/<name>/refs/');
const imagePaths = (root, list) => (list || []).map((file) => ({ path: path.resolve(root, file) }));

tools.register('models', {
  title: '3D Builder: models',
  description: 'The 3D models of this project (models/<name>/), each with its versions (one per prompt), which one is current, '
    + 'and what the user selected in the 3D Builder panel (model, version, part, and point: the 3D cursor, x y z in meters '
    + 'in Blender/sand3d coordinates). Read this first.',
  input: z.object({}),
  readOnly: true,
  run: async (args, { project }) => {
    const root = rootOf(project);
    const state = await builder.state(root);
    return { models: state.models.map(summary), selected: selectionOf(root), running: state.jobs };
  },
});

tools.register('create', {
  title: '3D Builder: new model',
  description: 'Makes a new editable sand3d/Blender model from a description, optionally with reference images, as '
    + 'models/<name>/ with v1. An agent with the 3d-builder skill writes the source; this waits until it is built and '
    + 'returns the render. Takes a few minutes. Only reference images and no prompt: the object in them.',
  input: {
    prompt: z.string().optional().describe('What the model should be'),
    name: z.string().optional().describe('Folder name (lowercase, digits, -); made from the prompt when left out'),
    images,
  },
  readOnly: false,
  run: async ({ prompt, name, images: list }, { project }) => {
    const root = rootOf(project);
    return finish(root, await builder.create(root, { prompt, name, images: imagePaths(root, list) }), 'Gemaakt:');
  },
});

tools.register('improve', {
  title: '3D Builder: improve a model',
  description: 'Improves an existing model with a prompt ("make the gripper bigger"): its sand3d source is changed, not '
    + 'replaced, so what was right stays. Optionally only one part (a mesh name, e.g. the part selected in the panel) and '
    + 'from an older version. Makes the next version and returns its render. Takes a few minutes.',
  input: {
    model,
    prompt: z.string().min(2).describe('What should change'),
    part: z.string().optional().describe('Only change this part (its mesh name); see "selected" in 3d-builder_models'),
    point: z.array(z.number()).length(3).optional()
      .describe('A spot on the model it is about ("make a hole here"): x, y, z in meters, Blender/sand3d coordinates (Z up); see "selected"'),
    from_version: z.number().int().positive().optional().describe('Build on this version instead of the current one'),
    images,
  },
  readOnly: false,
  run: async ({ model: name, prompt, part, point, from_version: fromVersion, images: list }, { project }) => {
    const root = rootOf(project);
    return finish(root, await builder.improve(root, {
      model: name, prompt, part: part || null, point: point || null, fromVersion: fromVersion ?? null, images: imagePaths(root, list),
    }), 'Verbeterd:');
  },
});

tools.register('build', {
  title: '3D Builder: build my edit',
  description: 'After you edited models/<name>/model.py yourself (3d-builder skill): builds it, renders it and records it '
    + 'as the next version with your prompt, so it shows up in the panel. Returns the render, or the build error.',
  input: {
    model,
    prompt: z.string().describe('What this edit did, in the user\'s words (shown under the version)'),
    part: z.string().optional().describe('The part the edit was about, if one'),
  },
  readOnly: false,
  run: async ({ model: name, prompt, part }, { project }) => {
    const root = rootOf(project);
    return finish(root, await builder.buildEdited(root, { model: name, prompt, part: part || null }), 'Gebouwd:');
  },
});

tools.register('render', {
  title: '3D Builder: render',
  description: 'The render (preview.png) of a version of a model, as an image, with the paths of its GLB and source.',
  input: { model, version: z.number().int().positive().optional().describe('Default: the current version') },
  readOnly: true,
  run: async ({ model: name, version }, { project }) => {
    const root = rootOf(project);
    const files = await builder.files(root, { model: name, version: version ?? null });
    return withRender(root, name, files.version, `Render van v${files.version} van ${name}.`);
  },
});

tools.register('versions', {
  title: '3D Builder: versions',
  description: 'The versions of one model: per version the prompt that made it, the part it was about, which version it '
    + 'was built from, and which one is current.',
  input: { model },
  readOnly: true,
  run: async ({ model: name }, { project }) => summary(await builder.versions(rootOf(project), { model: name })),
});

tools.register('restore', {
  title: '3D Builder: restore a version',
  description: 'Makes an earlier version the current one again: its source goes back into models/<name>/model.py, so the '
    + 'next prompt builds on it. No version is deleted.',
  input: { model, version: z.number().int().positive() },
  readOnly: false,
  run: async ({ model: name, version }, { project }) => summary(await builder.restore(rootOf(project), { model: name, version })),
});
