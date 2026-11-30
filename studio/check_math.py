"""Pure geometry for the build checks (numpy only, no Blender), so it can be unit tested."""
import numpy as np

CLASH_SAMPLES = 16  # frames per clip checked for parts passing through each other


def sample_frames(start, end, count=CLASH_SAMPLES):
    """Evenly spread whole frames from start to end, both included."""
    start, end = int(round(start)), int(round(end))
    if end <= start:
        return [start]
    return sorted({int(round(f)) for f in np.linspace(start, end, min(count, end - start + 1))})


def transform(points, matrix):
    """Apply a 4x4 matrix to an (N, 3) array of points."""
    return points @ matrix[:3, :3].T + matrix[:3, 3]


def bounds(points):
    return points.min(axis=0), points.max(axis=0)


def moving_pairs(names, matrices, boxes, tolerance=1e-6, groups=None):
    """Pairs of parts in different groups whose boxes overlap.

    By default a group is a shared transform: parts on the same bone, or a rigid group, cannot newly clash. In the
    rest pose every transform is the identity, so the caller passes fixed groups (bone or object) instead."""
    if len(names) < 2:
        return []
    if groups is None:
        stacked = np.stack([np.asarray(matrices[n]).ravel() for n in names])
        groups = np.unique(np.round(stacked / tolerance), axis=0, return_inverse=True)[1].ravel()
    else:
        groups = np.unique([str(groups[n]) for n in names], return_inverse=True)[1].ravel()
    lo = np.stack([boxes[n][0] for n in names])
    hi = np.stack([boxes[n][1] for n in names])
    touch = np.all(lo[:, None] < hi[None], axis=2) & np.all(lo[None] < hi[:, None], axis=2)
    touch &= groups[:, None] != groups[None]
    rows, cols = np.nonzero(np.triu(touch, k=1))
    return [(names[i], names[j]) for i, j in zip(rows, cols)]


def contact_windows(heights, tolerance, min_length=2):
    """Runs of consecutive frames where a foot is within tolerance of its lowest height in the clip."""
    heights = np.asarray(heights, dtype=float)
    down = heights <= heights.min() + tolerance
    windows, start = [], None
    for i, d in enumerate(down):
        if d and start is None:
            start = i
        if not d and start is not None:
            windows.append((start, i))
            start = None
    if start is not None:
        windows.append((start, len(heights)))
    return [w for w in windows if w[1] - w[0] >= min_length]


def window_slip(path, in_place):
    """Horizontal slip of one planted contact point over a window of frames (an (F, 2) array).

    With root motion a planted foot must stand still: slip is the furthest it gets from where it landed.
    In place (a treadmill) it must move backwards at one steady speed: slip is the largest deviation
    from a straight, constant-speed line through the window."""
    path = np.asarray(path, dtype=float)
    if len(path) < 2:
        return 0.0
    if not in_place:
        return float(np.linalg.norm(path - path[0], axis=1).max())
    t = np.arange(len(path), dtype=float)
    design = np.stack([t, np.ones_like(t)], axis=1)
    coefficients, *_ = np.linalg.lstsq(design, path, rcond=None)
    return float(np.linalg.norm(path - design @ coefficients, axis=1).max())


def foot_slip(points_per_frame, tolerance, in_place):
    """Worst slip of one foot through a clip.

    points_per_frame: (F, V, 3) world positions of the foot's lowest rest vertices. In each contact window the
    vertex that is lowest in the middle of the window is followed, so a heel-to-toe roll is not counted as slip."""
    points = np.asarray(points_per_frame, dtype=float)
    heights = points[:, :, 2].min(axis=1)
    worst = 0.0
    for start, end in contact_windows(heights, tolerance):
        middle = (start + end - 1) // 2
        vertex = int(points[middle, :, 2].argmin())
        worst = max(worst, window_slip(points[start:end, vertex, :2], in_place))
    return worst


def clip_in_place(feet_points, height, travel_ratio=0.1):
    """A clip is in place when the feet end up roughly where they started (less than 10% of model height)."""
    centres = np.concatenate([np.asarray(p)[:, :, :2].mean(axis=1, keepdims=True) for p in feet_points], axis=1)
    travel = np.linalg.norm(centres[-1].mean(axis=0) - centres[0].mean(axis=0))
    return bool(travel < travel_ratio * height)


def neighbours(a, b, parents, hops=2):
    """True when bones a and b are at most `hops` steps apart in the hierarchy (parent, grandparent, sibling).

    Parts on neighbouring bones meet at a joint; overlap there is how most low-poly rigs bend."""
    def chain(bone):
        out = [bone]
        while len(out) <= hops and parents.get(out[-1]):
            out.append(parents[out[-1]])
        return out
    up_a, up_b = chain(a), chain(b)
    return any(x == y and i + j <= hops for i, x in enumerate(up_a) for j, y in enumerate(up_b))


def structural_pairs(clashes, clip_count, share=0.5):
    """Pairs that clash in at least `share` of all clips: part of how the model is built, not an animation fault."""
    counts = {}
    for clash in clashes:
        key = (clash['a'], clash['b'])
        counts[key] = counts.get(key, 0) + 1
    return {key for key, count in counts.items() if clip_count and count >= share * clip_count}


def baseline_key(clash):
    return f"{clash['clip']}|{clash['a']}|{clash['b']}"
