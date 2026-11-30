"""Machine checks after every build, before anyone looks at the model.

Hard rules fail the build. Clashes (parts passing through each other in a clip, not already touching at rest) and
foot slip are warnings, written to outputs/checks.json; --strict turns them into failures. The GLB is re-imported
into an empty scene and compared with what was built.
"""
import json
from mathutils.bvhtree import BVHTree
import bpy
import numpy as np
from studio import check_math as cm

SLIP_RATIO = 0.01         # slip warning above 1% of model height (1.8 cm on a 1.8 m figure)...
SLIP_MIN = 0.01           # ...but never below 1 cm
CONTACT_RATIO = 0.01      # a foot counts as planted within 1% of model height of its lowest point
FOOT_POINTS = 24          # lowest rest vertices followed per foot
REPORTED = 20             # clashes listed in checks.json


def assert_rules(parts, rig):
    """Rules every build must keep; a broken one fails the build."""
    for obj in parts:
        assert len(obj.data.vertices) and len(obj.data.polygons), f'{obj.name}: empty mesh'
        assert all(abs(v) > 1e-9 for v in obj.matrix_world.to_scale()), f'{obj.name}: zero scale'
    if rig:
        clash = {o.name for o in parts} & {b.name for b in rig.data.bones}
        assert not clash, f'Mesh names equal bone names (glTF importers mix them up): {sorted(clash)}'


class Part:
    def __init__(self, obj):
        mesh = obj.data
        co = np.empty(len(mesh.vertices) * 3)
        mesh.vertices.foreach_get('co', co)
        world = np.array(obj.matrix_world)
        self.name = obj.name
        self.bone = obj.get('bone')
        self.points = cm.transform(co.reshape(-1, 3), world)
        self.polygons = [tuple(p.vertices) for p in mesh.polygons]
        self.rest_world = world

    def tree(self, matrix):
        return BVHTree.FromPolygons(cm.transform(self.points, matrix).tolist(), self.polygons)


def deform_matrices(parts, rig):
    """Per part, the 4x4 that takes its rest world position to the current frame."""
    if rig:
        world = np.array(rig.matrix_world)
        inverse = np.linalg.inv(world)
        per_bone = {pb.name: world @ np.array(pb.matrix) @ np.linalg.inv(np.array(pb.bone.matrix_local)) @ inverse
                    for pb in rig.pose.bones}
        return {p.name: per_bone[p.bone] for p in parts}
    return {p.name: np.array(bpy.data.objects[p.name].matrix_world) @ np.linalg.inv(p.rest_world) for p in parts}


def clips(rig, roots, names):
    """(name, start, end, activate) for every exported clip; activate() poses the scene for it."""
    if rig:
        def play(action):
            def activate():
                rig.animation_data_create()
                for track in rig.animation_data.nla_tracks:
                    track.mute = True
                rig.animation_data.action = action
                if getattr(action, 'slots', None):
                    rig.animation_data.action_slot = action.slots[0]
            return activate
        for name in names:
            action = bpy.data.actions.get(name)
            if action:
                yield name, *action.frame_range, play(action)
        return
    animated = [o for o in hierarchy(roots) if o.animation_data and o.animation_data.nla_tracks]
    for name in names:
        strips = [s for o in animated for t in o.animation_data.nla_tracks if t.name == name for s in t.strips]
        if not strips:
            continue

        def activate(track_name=name):
            for obj in animated:
                for track in obj.animation_data.nla_tracks:
                    track.mute = track.name != track_name
        yield name, min(s.frame_start for s in strips), max(s.frame_end for s in strips), activate


def hierarchy(roots):
    return [o for root in roots for o in (root, *root.children_recursive)]


def rest_pose(rig, roots):
    if rig:
        if rig.animation_data:
            rig.animation_data.action = None
            for track in rig.animation_data.nla_tracks:
                track.mute = True
        for bone in rig.pose.bones:
            bone.matrix_basis.identity()
    else:
        for obj in hierarchy(roots):
            if obj.animation_data:
                for track in obj.animation_data.nla_tracks:
                    track.mute = True


def overlapping(parts, matrices, cache, groups=None):
    """{(a, b): triangle pairs} for parts that move relative to each other (or sit in different groups) and intersect."""
    names = [p.name for p in parts]
    by_name = {p.name: p for p in parts}
    boxes = {n: cm.bounds(cm.transform(by_name[n].points, matrices[n])) for n in names}
    found = {}
    for a, b in cm.moving_pairs(names, matrices, boxes, groups=groups):
        for n in (a, b):
            if n not in cache:
                cache[n] = by_name[n].tree(matrices[n])
        hits = len(cache[a].overlap(cache[b]))
        if hits:
            found[(a, b)] = hits
    return found


def find_feet(parts, rig, override):
    """Bones whose parts reach the ground at rest (or the model's FEET list)."""
    if not rig:
        return {}
    if override:
        names = set(override)
    else:
        ground = min(p.points[:, 2].min() for p in parts)
        height = max(p.points[:, 2].max() for p in parts) - ground
        names = {p.bone for p in parts if p.points[:, 2].min() <= ground + 0.02 * height}
    feet = {}
    for name in sorted(names):
        points = np.concatenate([p.points for p in parts if p.bone == name])
        feet[name] = points[np.argsort(points[:, 2])[:FOOT_POINTS]]
    return feet


def run_checks(parts_objects, rig, roots, clip_names, feet_override=None, motion=True, clash_level=None,
               baseline=None):
    """Clash and foot-slip checks through every clip. Leaves the scene in its rest pose.

    clash_level: 'warn' or 'info'. Default 'warn' with a rig; 'info' without one, where moving parts are usually
    effects (flames, sparks) that may pass through each other. A hinged prop sets CLASHES = 'warn'."""
    parts = [Part(o) for o in parts_objects]
    scene = bpy.context.scene
    lo = np.min([p.points.min(axis=0) for p in parts], axis=0)
    hi = np.max([p.points.max(axis=0) for p in parts], axis=0)
    height = float(hi[2] - lo[2]) or float(max(hi - lo))
    report = {'parts': len(parts), 'height': round(height, 4), 'clips': {}, 'clashes': [], 'slip': [], 'warnings': []}
    if not motion:
        report['skipped'] = 'motion checks (--no-checks)'
        return report
    disabled = [m for o in parts_objects for m in o.modifiers if m.type == 'ARMATURE' and m.show_viewport]
    for modifier in disabled:  # only bone/object matrices are needed: skip deforming every mesh each frame
        modifier.show_viewport = False
    try:
        rest_pose(rig, roots)
        scene.frame_set(scene.frame_start)
        groups = {p.name: p.bone if rig else p.name for p in parts}
        resting = set(overlapping(parts, deform_matrices(parts, rig), {}, groups=groups))
        report['restingPairs'] = len(resting)
        feet = find_feet(parts, rig, feet_override)
        report['feet'] = sorted(feet)
        for name, start, end, activate in clips(rig, roots, clip_names):
            activate()
            report['clips'][name] = {'frames': [int(start), int(end)]}
            clashes = {}
            for frame in cm.sample_frames(start, end):
                scene.frame_set(frame)
                for pair, hits in overlapping(parts, deform_matrices(parts, rig), {}).items():
                    if pair in resting:
                        continue
                    entry = clashes.setdefault(pair, {'clip': name, 'a': pair[0], 'b': pair[1], 'frames': [], 'triangles': 0})
                    entry['frames'].append(frame)
                    entry['triangles'] = max(entry['triangles'], hits)
            report['clashes'].extend(clashes.values())
            if feet:
                report['slip'].extend(clip_slip(name, start, end, feet, rig, height))
    finally:
        for modifier in disabled:
            modifier.show_viewport = True
        rest_pose(rig, roots)
        scene.frame_set(scene.frame_start)
    return classify(report, parts, rig, clash_level, baseline or {})


def classify(report, parts, rig, clash_level, baseline):
    """Split findings into warnings and info.

    Info: overlap where neighbouring bones meet, pairs that overlap in at least half of the clips (how the model
    is built), every clash when the level is 'info', and anything recorded in checks-baseline.json."""
    bones = {p.name: p.bone for p in parts}
    parents = {b.name: b.parent.name if b.parent else None for b in rig.data.bones} if rig else {}
    level = clash_level or ('warn' if rig else 'info')
    assert level in {'warn', 'info'}, f"CLASHES must be 'warn' or 'info', not {level!r}"
    report['clashLevel'] = level
    structural = cm.structural_pairs(report['clashes'], len(report['clips']))
    known = set(baseline.get('clashes', []))
    for clash in report['clashes']:
        clash['joint'] = bool(rig) and cm.neighbours(bones[clash['a']], bones[clash['b']], parents)
        clash['structural'] = (clash['a'], clash['b']) in structural
        clash['known'] = cm.baseline_key(clash) in known
        clash['warn'] = level == 'warn' and not (clash['joint'] or clash['structural'] or clash['known'])
    report['clashes'].sort(key=lambda c: (not c['warn'], -len(c['frames']), -c['triangles']))
    serious = [c for c in report['clashes'] if c['warn']]
    for clash in serious[:REPORTED]:
        report['warnings'].append(f"clash in {clash['clip']}: {clash['a']} / {clash['b']} at frames {clash['frames']}")
    if len(serious) > REPORTED:
        report['warnings'].append(f"... and {len(serious) - REPORTED} more clashes (see checks.json)")
    limit = max(SLIP_MIN, SLIP_RATIO * report['height'])
    known_slip = baseline.get('slip', {})
    for slip in report['slip']:
        allowed = known_slip.get(f"{slip['clip']}|{slip['foot']}", 0) + SLIP_MIN / 2
        slip['warn'] = slip['slip'] > max(limit, allowed)
        if slip['warn']:
            report['warnings'].append(f"foot slip in {slip['clip']}: {slip['foot']} slides {slip['slip'] * 1000:.0f} mm")
    return report


def baseline_from(report):
    """What --accept-checks records: today's warnings become known, so later builds only flag new ones."""
    return {'clashes': sorted(cm.baseline_key(c) for c in report['clashes'] if c['warn'] or c['known']),
            'slip': {f"{s['clip']}|{s['foot']}": s['slip'] for s in report['slip']
                     if s['slip'] > max(SLIP_MIN, SLIP_RATIO * report['height'])}}


def clip_slip(name, start, end, feet, rig, height):
    """Slip per foot through every frame of one clip."""
    scene = bpy.context.scene
    world = np.array(rig.matrix_world)
    inverse = np.linalg.inv(world)
    tracks = {foot: [] for foot in feet}
    for frame in range(int(start), int(end) + 1):
        scene.frame_set(frame)
        for foot, points in feet.items():
            pb = rig.pose.bones[foot]
            matrix = world @ np.array(pb.matrix) @ np.linalg.inv(np.array(pb.bone.matrix_local)) @ inverse
            tracks[foot].append(cm.transform(points, matrix))
    in_place = cm.clip_in_place([np.array(t) for t in tracks.values()], height)
    tolerance = CONTACT_RATIO * height
    return [{'clip': name, 'foot': foot, 'inPlace': in_place,
             'slip': round(cm.foot_slip(np.array(t), tolerance, in_place), 4)} for foot, t in tracks.items()]


def clip_lengths(rig, roots, names):
    """Clip lengths in seconds (the importer may use another frame rate)."""
    render = bpy.context.scene.render
    fps = render.fps / render.fps_base
    return {name: round((end - start) / fps, 4) for name, start, end, _ in clips(rig, roots, names)}


def reimport(path, expected):
    """Import the GLB into an empty scene and compare it with what was built. Returns a list of errors."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    errors = []
    rigs = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    shapes = {pb.custom_shape for r in rigs for pb in r.pose.bones if pb.custom_shape}  # importer's bone display
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o not in shapes]
    fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
    if len(meshes) != expected['parts']:
        errors.append(f"re-import: {len(meshes)} meshes, built {expected['parts']}")
    bones = max((len(r.data.bones) for r in rigs), default=0)
    if expected['bones'] and bones != expected['bones']:
        errors.append(f"re-import: {bones} bones, built {expected['bones']}")
    for name, seconds in expected['clips'].items():
        action = bpy.data.actions.get(name)
        if not action:
            errors.append(f're-import: clip {name} missing')
            continue
        imported = (action.frame_range[1] - action.frame_range[0]) / fps
        if abs(imported - seconds) > 1.01 / fps:
            errors.append(f're-import: clip {name} lasts {imported:.2f} s, built {seconds:.2f} s')
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
    return errors, {'meshes': len(meshes), 'bones': bones, 'triangles': tris}


def write(output, report):
    (output / 'checks.json').write_text(json.dumps(report, indent=2) + '\n')
