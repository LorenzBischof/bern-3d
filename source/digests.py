"""Digests of the code that something is made with, by which source/make.py and source/ground_cache.py tell what to make again."""
import ast, functools, hashlib
from collections import defaultdict
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
KEEPING = {'digests.py', 'ground_cache.py'}   # they keep what is made, and have no part in it


class Module:
    """A script's statements outside functions, by the names they define."""

    def __init__(self, file):
        tree = ast.parse((SOURCE / file).read_text())
        for node in ast.walk(tree):   # what it says about itself doesn't count
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and ast.get_docstring(node, clean=False) is not None:
                node.body[0].value.value = ''
        self.defined, self.imported = defaultdict(list), {}   # {name: statements}, {name: (module, name there or None)}
        self.run, self.guarded = [], []   # what defines no name, and what only runs in the script that is started
        for node in tree.body:
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                self.imported |= imports(node)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                self.defined[node.name].append(node)
            elif isinstance(node, (ast.Assign, ast.AnnAssign)) and (names := bound(node)):
                for name in names:
                    self.defined[name].append(node)
            elif isinstance(node, ast.If) and '__name__' in {n.id for n in ast.walk(node.test) if isinstance(n, ast.Name)}:
                self.guarded.append(node)
            elif not (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)):
                self.run.append(node)


def bound(node):
    """The names an assignment defines, none if it also changes something else (`a[0] = 1`)."""
    targets = [t for target in (node.targets if isinstance(node, ast.Assign) else [node.target])
               for t in (target.elts if isinstance(target, (ast.Tuple, ast.List)) else [target])]
    return [t.id for t in targets] if all(isinstance(t, ast.Name) for t in targets) else []


def imports(node):
    """{name: (module, the name there, None for the module itself)} of an import."""
    if isinstance(node, ast.Import):
        return {a.asname or a.name.split('.')[0]: (a.name, None) for a in node.names}
    return {a.asname or a.name: (node.module, a.name) for a in node.names}


def ours(module):
    return (SOURCE / f'{module}.py').is_file() and f'{module}.py' not in KEEPING


@functools.cache
def code(script, *names):
    """The digests of a script, or of only these names in it, and of all that they use of the modules here, {'file:name': digest}.
    Of a module only the functions, classes and constants count that are used, whole; comments and docstrings don't. What can't be
    told (a module passed on as a whole) counts whole."""
    modules, found, pending = {}, {}, []

    def module(file):
        if file not in modules:
            modules[file] = Module(file)
            pending.extend((file, None, node) for node in modules[file].run)
            for name, there in modules[file].imported.items():   # what these do when they are imported
                if ours(there[0]):
                    module(f'{there[0]}.py')
        return modules[file]

    def use(file, name=None):
        """A name of a module, or without it all of them."""
        here = module(file)
        if name is None or name not in here.defined and name not in here.imported:
            for each in here.defined:
                use(file, each)
        elif name in here.defined:
            if f'{file}:{name}' not in found:
                found[f'{file}:{name}'] = digest(here.defined[name])
                pending.extend((file, name, node) for node in here.defined[name])
        else:
            follow(*here.imported[name], file, name)

    def follow(where, name, file, alias):
        if ours(where):
            use(f'{where}.py', name if name != '*' else None)
        elif f'{where}.py' not in KEEPING:
            found[f'{file}:{alias}'] = f'{where} {name}'

    if names:
        for name in names:
            if name not in module(script).defined:
                raise ValueError(f'{script} has no {name}')
            use(script, name)
    else:
        use(script)
        pending.extend((script, None, node) for node in module(script).guarded)
    while pending:
        file, name, node = pending.pop()
        here = modules[file]
        if name is None:
            found[f'{file}: {digest([node])}'] = ''
        known = dict(here.imported)
        for inner in ast.walk(node):   # also those within a function
            if isinstance(inner, (ast.Import, ast.ImportFrom)):
                known |= imports(inner)
        attributes = set()
        for inner in ast.walk(node):
            if isinstance(inner, ast.Attribute) and isinstance(inner.value, ast.Name) and known.get(inner.value.id, (0, 0))[1] is None:
                where = known[inner.value.id][0]
                attributes.add(id(inner.value))
                follow(where, inner.attr if ours(where) else None, file, inner.value.id)
        for inner in ast.walk(node):
            if isinstance(inner, ast.Name) and id(inner) not in attributes:
                if inner.id in known:
                    follow(*known[inner.id], file, inner.id)
                elif inner.id in here.defined:
                    use(file, inner.id)
    return found


def digest(nodes):
    return hashlib.sha256('\n'.join(map(ast.dump, nodes)).encode()).hexdigest()
