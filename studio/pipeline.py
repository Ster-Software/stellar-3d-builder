import importlib.util
import json
import math
import struct
from pathlib import Path
import bpy
from mathutils import Vector
import sand3d as s
from studio.cli import inspect_glb
from studio import checks


class Context:
    """What build(ctx) gets: the source, the output folder; no rig here (ctx.rig is None)."""
    def __init__(self, source, output):
        self.source = source
        self.output = output
        self.rig = None


PREVIEW_BACKDROP = (.008, .016, .068)  # dark navy (#16214B in sRGB) seen behind the model, as in the reference sheets
PREVIEW_SKY = (.55, .7, 1.0)            # soft sky light filling the shadow side; never visible itself
PREVIEW_SUN = (1.0, .93, .82)           # warm key light from front-left, high


def light_preview(scene):
    """Warm sun plus a soft sky, with true colours (Standard view): flat low-poly colours read as authored.

    The camera sees a dark backdrop; only the lighting comes from the sky (Light Path: Is Camera Ray)."""
    sun = bpy.data.objects.new('Preview sun', bpy.data.lights.new('Preview sun', 'SUN'))
    sun.data.energy = 3.2
    sun.data.color = PREVIEW_SUN
    sun.data.angle = math.radians(8)  # slightly soft shadow edges
    sun.rotation_euler = (math.radians(42), 0, math.radians(-35))
    scene.collection.objects.link(sun)
    world = bpy.data.worlds.new('Studio world')
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    sky = nodes['Background']
    sky.inputs[0].default_value = (*PREVIEW_SKY, 1)
    sky.inputs[1].default_value = .55
    backdrop = nodes.new('ShaderNodeBackground')
    backdrop.inputs[0].default_value = (*PREVIEW_BACKDROP, 1)
    path = nodes.new('ShaderNodeLightPath')
    mix = nodes.new('ShaderNodeMixShader')
    links.new(path.outputs['Is Camera Ray'], mix.inputs[0])
    links.new(sky.outputs[0], mix.inputs[1])
    links.new(backdrop.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], nodes['World Output'].inputs['Surface'])
    scene.world = world
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'


def render(output, parts):
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    points = [o.matrix_world @ Vector(c) for o in parts for c in o.bound_box]
    lo = Vector(tuple(min(p[i] for p in points) for i in range(3)))
    hi = Vector(tuple(max(p[i] for p in points) for i in range(3)))
    center = (lo + hi) / 2
    size = max(hi - lo)
    bpy.ops.object.camera_add(location=center + Vector((size*1.3, -size*2.0, size*.85)))
    camera = bpy.context.object
    camera.rotation_euler = (center-camera.location).to_track_quat('-Z', 'Y').to_euler()
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = size * 1.4
    scene.camera = camera
    light_preview(scene)
    scene.render.engine='CYCLES'
    scene.cycles.device='CPU'
    scene.cycles.samples=24
    scene.cycles.use_denoising=True
    scene.render.resolution_x=1000
    scene.render.resolution_y=1000
    scene.render.resolution_percentage=100
    scene.render.film_transparent=False
    scene.render.image_settings.file_format='PNG'
    scene.render.filepath=str(output / 'preview.png')
    bpy.ops.render.render(write_still=True)


def export_animated(root, path):
    """Unrigged parts with object animations: one glTF animation per NLA track name."""
    bpy.ops.object.select_all(action='DESELECT')
    for obj in [root, *root.children_recursive]:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root
    tag = s.materials.TAG
    tags = {m: m.pop(tag) for m in bpy.data.materials if tag in m}  # sand3d bookkeeping, not extras
    try:
        bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True,
            export_animations=True, export_animation_mode='NLA_TRACKS', export_force_sampling=True,
            export_yup=True, export_extras=False)
    finally:
        for material, value in tags.items():
            material[tag] = value


def order_animations(path, names):
    """Put the GLB's animations in the order the model asks for: viewers play the first."""
    data = path.read_bytes()
    size = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + size])
    rank = {name: i for i, name in enumerate(names)}
    ordered = sorted(doc.get('animations', []), key=lambda a: rank.get(a.get('name'), len(rank)))
    chunk = json.dumps({**doc, 'animations': ordered}, separators=(',', ':')).encode()
    chunk += b' ' * (-len(chunk) % 4)
    rest = data[20 + size:]
    header = struct.pack('<4sII', b'glTF', 2, 20 + len(chunk) + len(rest))
    path.write_bytes(header + struct.pack('<II', len(chunk), 0x4E4F534A) + chunk + rest)


def run(source, output, make_render, motion_checks=True, strict=False, accept_checks=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rig = None
    s.units('m')
    spec=importlib.util.spec_from_file_location('studio_model', source)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    parts=list(module.build(Context(source, output)))
    assert parts and all(o.type == 'MESH' for o in parts), 'build(ctx) must return mesh objects'
    s.materials.resolve()
    bpy.context.view_layer.update()
    for obj in parts:
        bpy.context.view_layer.objects.active=obj
        obj.select_set(True)
        for modifier in list(obj.modifiers):
            if modifier.type in {'BEVEL','WEIGHTED_NORMAL'}:
                bpy.ops.object.modifier_apply(modifier=modifier.name)
        obj.select_set(False)
    checks.assert_rules(parts, rig)
    root=s.group(source.parent.name,*parts)
    if any(o.animation_data and o.animation_data.nla_tracks for o in parts):
        export_animated(root,output/'model.glb')
        if getattr(module,'ANIMATIONS',None):
            order_animations(output/'model.glb',module.ANIMATIONS)
    else:
        s.export(root,str(output/'model.glb'))
    summary=inspect_glb(output/'model.glb')
    summary.update(category=getattr(module,'CATEGORY','overig'),source=str(source),sand3d=s.__version__,fingerprint=s.fingerprint(),units='meters',parts=len(parts))
    if make_render:
        if hasattr(module, 'preview'):
            module.preview(Context(source, output))
            deps = bpy.context.evaluated_depsgraph_get()
            points = [obj.evaluated_get(deps).matrix_world @ vertex.co
                      for obj in parts for vertex in obj.evaluated_get(deps).data.vertices]
            lo = Vector(tuple(min(p[i] for p in points) for i in range(3)))
            hi = Vector(tuple(max(p[i] for p in points) for i in range(3)))
            center, size = (lo + hi) / 2, hi - lo
            summary['previewBounds'] = {'center': [center.x, center.z, -center.y],
                                        'size': [size.x, size.z, size.y]}
        render(output,parts)
    bpy.ops.wm.save_as_mainfile(filepath=str(output/'model.blend'))
    baseline_path = source.parent/'checks-baseline.json'
    baseline = {} if accept_checks or not baseline_path.is_file() else json.loads(baseline_path.read_text())
    report = checks.run_checks(parts, rig, [root] if root else [], summary['animations'],
                               feet_override=getattr(module, 'FEET', None), motion=motion_checks,
                               clash_level=getattr(module, 'CLASHES', None), baseline=baseline)
    if accept_checks:
        baseline_path.write_text(json.dumps(checks.baseline_from(report), indent=2)+'\n')
        report['warnings'] = []
        print(f'Accepted current check findings as known: {baseline_path}')
    lengths = checks.clip_lengths(rig, [root] if root else [], summary['animations'])
    errors, imported = checks.reimport(output/'model.glb', {'parts': len(parts), 'bones': summary['bones'], 'clips': lengths})
    report.update(reimport=imported, errors=errors)
    checks.write(output, report)
    summary['checks'] = {'errors': len(errors), 'warnings': len(report['warnings']), 'triangles': imported['triangles'],
                         'clashes': sum(c['warn'] for c in report['clashes']),
                         'acceptedClashes': sum(not c['warn'] for c in report['clashes']),
                         'clashLevel': report.get('clashLevel'),
                         'maxSlip': max((s['slip'] for s in report['slip']), default=0)}
    (output/'manifest.json').write_text(json.dumps(summary,indent=2)+'\n')
    print(json.dumps(summary,indent=2))
    for line in report['warnings']:
        print('WARNING', line)
    for line in errors:
        print('ERROR', line)
    if errors or (strict and report['warnings']):
        raise SystemExit(f'Checks failed: {len(errors)} errors, {len(report["warnings"])} warnings (see {output/"checks.json"})')
