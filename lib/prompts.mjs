// What 3D Builder sends its worker chat: its own skill as a "/" command (skills/3d-builder/SKILL.md, which Stellar
// links where every agent reads skills), with the user's words and a few lines of context. The skill says how; the agent only
// edits the source, 3D Builder builds, renders and records the version after its turn.
export const SKILL = '3d-builder';

const lines = (head, { source, version, part, point, refs = [] }) => [
  `/${SKILL} ${head}`,
  `model: ${source} (${version == null ? 'new' : `v${version}`})`,
  ...(part ? [`part: ${part}`] : []),
  ...(point ? [`point: ${point.map((n) => n.toFixed(3)).join(' ')}${part ? ` (on ${part})` : ''}`] : []),
  ...(refs.length ? [`references: ${refs.join(', ')}`] : []),
].join('\n');

/** A new model: the source still holds the template. Only images and no text: "the object in the references". */
export const createPrompt = ({ source, prompt, refs = [] }) =>
  lines(prompt || 'the object in the reference images', { source, version: null, refs });

/** An improvement of version `fromVersion`, optionally of one part. */
export const improvePrompt = ({ source, prompt, part, point = null, fromVersion, refs = [] }) =>
  lines(prompt, { source, version: fromVersion, part, point, refs });

export const fixPrompt = ({ source, error }) => [
  `/${SKILL} fix`,
  `model: ${source}`,
  '```',
  String(error).slice(-3000),
  '```',
].join('\n');

/**
 * What the user wrote in a message of the worker chat: without the skill's command in front (/3d-builder, $3d-builder)
 * and the panel's context block at the end. For a model's name and a version's prompt.
 */
export function userWords(message) {
  return String(message || '')
    .replace(/\n\n<context from="[^"]*">[\s\S]*<\/context>\s*$/, '')
    .replace(new RegExp(`^\\s*[/$]${SKILL}\\b\\s*`), '')
    .trim();
}
