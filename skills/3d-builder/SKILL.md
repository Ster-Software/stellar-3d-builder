---
name: 3d-builder
description: How Stellar's 3D Builder works - editable sand3d models in models/<name>/, one version per prompt, parts the user selects in its 3D viewer, a 3D cursor point, and the context its panel sends along. Use when a message starts with /3d-builder or $3d-builder, or in a "3D · <name>" chat about its model.
---

# How 3D Builder works

3D Builder is a Stellar extension. Its panel shows one 3D model at a time, with its versions and a chat (this one,
titled `3D · <name>`) to change it. Every model is a folder in the project.

## A model

```
models/<name>/
  model.py      the source: sand3d (Python), what you change
  model.json    the version list (3D Builder keeps it)
  v<n>/         one per version: model.py as it was, model.glb, model.blend, preview.png
  refs/         reference images the user attached
models/SAND3D.md   the sand3d API: every function, its signature and what it does
```

A new model starts as 3D Studio's template (a plate with two holes) and no versions; its first message is what the
model should become. A chat that starts empty in the panel ("3D · nieuw model") gets its model the moment that
first message is sent: the chat is renamed to it and it is the selected model.

`model.py` defines `build(ctx)`, which returns the parts as Blender mesh objects made with sand3d. Units are meters;
Z is up and -Y is forward (Blender). `CATEGORY` names the kind of model (robot, hoofd, lijf, arm, wapen, personage
or overig), and `TITLE` (`TITLE = 'Badeend'`, top level) its name as people read it: the panel shows that instead of
the folder's name, so a new model gets one that says what it is, in the user's language.

## Versions

When a turn of this chat ends with `model.py` changed, 3D Builder builds it (Blender, as bpy, through 3D Studio),
renders it and records it as the next version, with the user's prompt. Building or rendering it yourself is not
needed. A build that fails comes back here as `/3d-builder fix` with its error. An older version can be the start of
the next one: the restore tool (`3d-builder_restore`) puts its source back in `model.py`.

## Parts and the 3D cursor

Each mesh object is a part, named by the first argument of its maker (`s.extrude('Gripper', …)`). In the viewer the
user clicks parts to select them (the others turn see-through), so the names are what the user sees and points at;
stable, short English names keep a selection meaningful across versions.

With the 3D cursor on, a click also gives a point on the surface: x y z in meters in the source's own coordinates.
"Here" or "this spot" in a prompt means that point.

## What comes along with a message

From the panel's prompt box a message starts with `/3d-builder` (with Codex `$3d-builder`), the user's words, then
lines about the model:

```
/3d-builder <what the user wants>
model: <path of model.py> (v<n>, or new when it still holds the template)
part: <name>                         a selected part; several as several lines or with commas
point: <x y z> (on <name>)           the 3D cursor
references: <image path>, …          images to look at
```

Typed in this chat's own composer, the message also starts with `/3d-builder` (Codex: `$3d-builder`), then the user's
words; the selection comes at the end, in a block:

```
<context from="3D Builder">
<item label="…">model: models/<name>/model.py (v<n>)</item>
<item label="…">part: <name></item>
<item label="…">point: <x y z> (on <name>)</item>
<item label="…">version: v<n> (build on this older version)</item>
</context>
```

The models tool (`3d-builder_models`) also says what is selected in the panel (`selected`: model, version, part,
point), and lists every model with its versions.

## Tools

`3d-builder_models`, `3d-builder_versions`, `3d-builder_render` (a version's render as an image),
`3d-builder_restore`; and `3d-builder_create`, `3d-builder_improve` and `3d-builder_build` for other chats, which hand
the work to this one or build an edit they made.
