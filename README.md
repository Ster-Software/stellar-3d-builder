# 3D Builder for Stellar Studio

Make 3D models and improve them with prompts, inside Stellar Studio.

- Each model is an editable sand3d source in your project (`models/<name>/model.py`), built with Blender into a GLB,
  a `.blend` and a render.
- Every prompt makes a new version: compare versions, go back to an older one, or build on from it.
- Select parts in the 3D view, or put the 3D cursor on a point, to say what the next prompt is about.
- The conversation with the agent (Claude or Codex) sits next to the model in the panel.
- Open any version in Blender.
- Agents in other chats can create, improve, build and render models with the extension's tools.

## Requirements

- Stellar Studio 2.0.2 or later.
- [uv](https://docs.astral.sh/uv/getting-started/installation/). Stellar uses it to install the extension's Python
  packages (sand3d and Blender as a Python module) into its own `.venv` the first time it starts; uv fetches
  Python 3.13 itself.
- Blender (optional), to open models in Blender.

## What is in this repo

- `main.mjs`, `mcp.mjs`, `lib/`, `panels/`, `skills/`, `i18n.js`: the extension.
- `studio/`, `studio.sh`, `templates/`, `pyproject.toml`, `uv.lock`: 3D Studio, the sand3d toolchain the extension
  builds with. Settings → Extensions → 3D Builder can point to another 3D Studio folder instead.

## Develop

Link the folder in Stellar (Extensions → link a folder). Stellar restarts the extension when its files change.
Run the tests with `node --test test/*.test.mjs`.
