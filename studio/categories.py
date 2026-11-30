"""Model categories. A model declares one in its source: CATEGORY = 'robot'."""
import ast
from pathlib import Path

# Slug -> label shown in the viewer, in display order.
CATEGORIES = {
    'robot': 'Robots',
    'hoofd': 'Hoofden',
    'lijf': 'Lijven',
    'arm': 'Armen',
    'wapen': 'Wapens',
    'personage': 'Personages',
    'overig': 'Overig',
    'scene': 'Godot-scènes',
    'afbeelding': 'Afbeeldingen',
}
FALLBACK = 'overig'


def read_category(source):
    """CATEGORY from a model.py without importing it (no Blender needed)."""
    path = Path(source)
    if not path.is_file():
        return FALLBACK
    try:
        tree = ast.parse(path.read_text(), filename=str(path))
    except (SyntaxError, UnicodeDecodeError, OSError):
        return FALLBACK
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'CATEGORY' for t in node.targets):
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                return node.value.value if node.value.value in CATEGORIES else FALLBACK
    return FALLBACK
