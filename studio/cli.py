"""Shared toolchain; paths supplied by the caller stay relative to their cwd."""
import argparse
import json
from pathlib import Path
import shutil
import struct

HOME = Path(__file__).resolve().parents[1]


def inspect_glb(path):
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data)
    assert magic == b"glTF" and version == 2 and length == len(data), "Invalid GLB header"
    size, kind = struct.unpack_from("<II", data, 12)
    assert kind == 0x4E4F534A
    doc = json.loads(data[20:20 + size])
    assert doc.get("meshes"), "No mesh exported"
    skins = doc.get("skins", [])
    return {"bytes": len(data), "meshes": len(doc["meshes"]),
            "materials": len(doc.get("materials", [])),
            "bones": max((len(s["joints"]) for s in skins), default=0),
            "animations": [a.get("name") for a in doc.get("animations", [])]}


def render_glb(glb):
    """Render <name>.preview.png next to a GLB with the studio's preview camera and lights."""
    import tempfile
    import bpy
    from studio.pipeline import render
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(glb))
    parts = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not parts:
        raise SystemExit(f"No meshes in {glb}")
    target = glb.with_suffix(".preview.png")
    with tempfile.TemporaryDirectory() as work:
        render(Path(work), parts)
        shutil.move(Path(work) / "preview.png", target)
    return target


def main():
    parser = argparse.ArgumentParser(description="sand3d model studio (Blender Z up, -Y forward, meters)")
    sub = parser.add_subparsers(dest="command", required=True)
    new = sub.add_parser("new", help="Create editable source in any project")
    new.add_argument("directory", type=Path)
    build = sub.add_parser("build", help="Build a model.py into GLB, Blend and optional PNG")
    build.add_argument("source", type=Path)
    build.add_argument("--out", type=Path)
    build.add_argument("--render", action="store_true")
    build.add_argument("--no-checks", action="store_true",
                       help="Skip the clash and foot-slip checks through every clip (rules and GLB re-import still run)")
    build.add_argument("--strict", action="store_true", help="Fail the build on check warnings too")
    build.add_argument("--accept-checks", action="store_true",
                       help="Record today's clash and slip findings in checks-baseline.json next to model.py; "
                            "later builds only warn about new ones")
    check = sub.add_parser("inspect", help="Inspect a GLB without loading Blender")
    check.add_argument("file", type=Path)
    args = parser.parse_args()
    if args.command == "new":
        destination = args.directory.resolve()
        if destination.exists() and any(destination.iterdir()):
            parser.error("Destination must be new or empty; existing sources are never overwritten")
        destination.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(HOME / "templates/model.py", destination / "model.py")
        print(destination / "model.py")
    elif args.command == "inspect":
        print(json.dumps(inspect_glb(args.file.resolve()), indent=2))
    else:
        source = args.source.resolve()
        if source.is_dir():
            source = source / "model.py"
        if not source.is_file():
            parser.error(f"Model source missing: {source}")
        output = (args.out or source.parent / "outputs").resolve()
        output.mkdir(parents=True, exist_ok=True)
        from studio.pipeline import run
        if args.accept_checks and args.no_checks:
            parser.error("--accept-checks needs the checks; drop --no-checks")
        run(source, output, args.render,
            motion_checks=not args.no_checks, strict=args.strict,
            accept_checks=args.accept_checks)


if __name__ == "__main__":
    main()
