"""Digests of what a layer is made with, by which source/make.py and source/swissground.py tell what to make again."""
import ast, functools, hashlib
from pathlib import Path

SOURCE = Path(__file__).resolve().parent


@functools.cache
def code(name):
    """The digests of a script and of the modules here that it imports, {file: digest}. Comments don't count."""
    found = {}
    pending = {name}
    while pending:
        script = pending.pop()
        if script in found or not (SOURCE / script).is_file():
            continue
        tree = ast.parse((SOURCE / script).read_text())
        found[script] = hashlib.sha256(ast.dump(tree).encode()).hexdigest()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                pending.update(f'{alias.name}.py' for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                pending.add(f'{node.module}.py')
    return found
