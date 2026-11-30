// The panel's data from the main code: the models with their versions and the running jobs, kept fresh by what main
// sends ('changed', 'job'); the toolchain's status; and GLBs and thumbnails, cached per version (versions never change).
import { useCallback, useEffect, useRef, useState } from 'react';

const glbCache = new Map();

/** base64 → ArrayBuffer (no fetch of a data: URL, which the app's CSP may refuse). */
function decodeBase64(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text).buffer;
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** `{ models, jobs, root }` or null until it is there; reloads on 'changed' and follows 'job'. */
export function useModels(extension) {
  const [state, setState] = useState(null);
  const reload = useCallback(() => extension.call('state').then(setState, (e) => console.error('3D Builder', e)), [extension]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => extension.on('changed', reload), [extension, reload]);
  useEffect(() => extension.on('job', ({ root, job }) => {
    setState((s) => {
      if (!s || s.root !== root) return s;
      const others = s.jobs.filter((j) => j.model !== job.model);
      return { ...s, jobs: job.done ? others : [...others, job] };
    });
  }), [extension]);
  return [state, reload];
}

/** 3D Studio and Blender: `{ studio, blender }`, or null until known. */
export function useStatus(extension) {
  const [status, setStatus] = useState(null);
  const refresh = useCallback(() => extension.call('status').then(setStatus, () => {}), [extension]);
  useEffect(() => { refresh(); }, [refresh]);
  return [status, refresh];
}

/** The GLBs of `versions` of `model` as `{ items: [{ key, buffer, label }] | null, error }`, items null until all are there. */
export function useGlbs(extension, model, versions) {
  const key = model ? versions.map((v) => `${model}:${v.n}:${v.at}`).join('|') : '';
  const [loaded, setLoaded] = useState({ key: '', items: null, error: null });
  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    Promise.all(versions.map(async (v) => {
      const cacheKey = `${model}:${v.n}:${v.at}`;
      if (!glbCache.has(cacheKey)) {
        const glb = await extension.call('glb', { model, version: v.n });
        if (!glb) return null;
        glbCache.set(cacheKey, decodeBase64(glb.data));
      }
      return { key: cacheKey, buffer: glbCache.get(cacheKey), label: `v${v.n}` };
    })).then((items) => {
      if (!cancelled) setLoaded({ key, items: items.every(Boolean) ? items : null, error: null });
    }, (e) => { if (!cancelled) setLoaded({ key, items: null, error: e.message || String(e) }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extension, key]);
  return loaded.key === key ? loaded : { items: null, error: null };
}

/** `{ [n]: dataUrl }` for the model's versions, reloaded when its list changes. */
export function useThumbs(extension, model, versionsKey) {
  const [thumbs, setThumbs] = useState({ model: null, urls: {} });
  const current = useRef('');
  useEffect(() => {
    if (!model) return;
    const ask = `${model}|${versionsKey}`;
    current.current = ask;
    extension.call('thumbs', { model }).then((urls) => { if (current.current === ask) setThumbs({ model, urls }); }, () => {});
  }, [extension, model, versionsKey]);
  return thumbs.model === model ? thumbs.urls : {};
}
