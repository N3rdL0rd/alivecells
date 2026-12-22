"""The object graph of one chunk, as the Advanced screen browses and edits it.

Every value is addressed by a path from the chunk's list of root objects: field
names for objects, positions for lists, maps and anonymous records. What a value
is, and so how it is edited, comes from the type the file declares for its slot.
"""

from collections import deque
from typing import Any

from hxbit.core import HXSFile, MapDef, NameDef, Obj, ObjDef, PropType, PropTypeDesc, TypeDef

K = PropTypeDesc.Kind
PAGE = 200
MAX_COLUMNS = 6
MAX_RESULTS = 100
SCALARS = {K.PInt: "int", K.PFlags: "int", K.PInt64: "int", K.PFloat: "float", K.PBool: "bool", K.PString: "string"}
CONTAINERS = {K.PArray: "list", K.PVector: "list", K.PMap: "map", K.PObj: "struct",
              K.PSerializable: "object", K.PSerInterface: "object"}
# Fields that say which one of its kind an object is, best first.
IDENTIFIERS = ("itemId", "id", "name", "kind", "idx", "uid")


def roots(hxs: HXSFile) -> list[Obj]:
    return list(hxs.roots or ([hxs.obj] if hxs.obj is not None else []))


def class_name(value: Any) -> str:
    return value.schema.classdef.name.value if isinstance(value, Obj) and value.schema.classdef else ""


# ---------------------------------------------------------------- types

def unwrap(ptype: PropType | None) -> tuple[PropType | None, bool]:
    """The type behind aliases, and whether the slot may hold null."""
    nullable = False
    while ptype is not None and ptype.kind is not None and isinstance(ptype.defn, TypeDef) \
            and ptype.kind.kind in (K.PNull, K.PAlias, K.PAliasCDB, K.PNoSave):
        nullable = nullable or ptype.kind.kind == K.PNull
        ptype = ptype.defn.type
    return ptype, nullable


def type_name(ptype: PropType | None) -> str:
    ptype, _ = unwrap(ptype)
    if ptype is None or ptype.kind is None:
        return "readonly"
    kind = ptype.kind.kind
    if kind == K.PEnum and isinstance(ptype.defn, NameDef):
        return "enum"
    return SCALARS.get(kind) or CONTAINERS.get(kind) or "readonly"


def field_types(obj: Obj) -> dict[str, PropType]:
    schema = obj.schema
    return {name.value: schema.shimmed_types.get(i, schema.field_types[i]) for i, name in enumerate(schema.field_names)}


def child_type(value: Any, ptype: PropType | None, key: Any) -> PropType | None:
    """The declared type of `value[key]`, where `ptype` is the declared type of `value`."""
    if isinstance(value, Obj):
        return field_types(value).get(key)
    inner, _ = unwrap(ptype)
    if inner is None:
        return None
    if isinstance(value, list) and isinstance(inner.defn, TypeDef):
        return inner.defn.type
    if isinstance(inner.defn, MapDef):
        return inner.defn.value_type
    if isinstance(inner.defn, ObjDef):
        return next((f.type for f in inner.defn.fields if f.name and f.name.value == key), None)
    return None


def enum_constructors(hxs: HXSFile, ptype: PropType) -> tuple[str, list]:
    inner, _ = unwrap(ptype)
    name = inner.defn.name.value
    return name, hxs.enum_shims.get(name) or []


# ---------------------------------------------------------------- navigation

def children(value: Any, ptype: PropType | None) -> list[tuple[Any, str, Any, PropType | None]]:
    """(path element, name, value, declared type) for one level of a container."""
    if isinstance(value, Obj):
        types = field_types(value)
        return [(key, key, child, types.get(key)) for key, child in value.fields.items()]
    if isinstance(value, dict):
        return [(i, str(key), child, child_type(value, ptype, key)) for i, (key, child) in enumerate(value.items())]
    return [(i, str(i), child, child_type(value, ptype, i)) for i, child in enumerate(value or [])]


def is_container(value: Any, ptype: PropType | None) -> bool:
    if ptype is None:
        return isinstance(value, Obj)
    return value is not None and type_name(ptype) in ("object", "list", "map", "struct")


def resolve(hxs: HXSFile, path: list) -> list[tuple[Any, Any, Any, PropType | None]]:
    """The steps along `path` as (container, key, value, declared type), starting at the root list."""
    steps = [(None, None, roots(hxs), None)]
    for element in path:
        _, _, value, ptype = steps[-1]
        if isinstance(value, Obj):
            key = element
        elif isinstance(value, dict):
            key = list(value)[element]
        else:
            key = element
        declared = None if len(steps) == 1 else child_type(value, ptype, key)
        steps.append((value, key, value.fields[key] if isinstance(value, Obj) else value[key], declared))
    return steps


def index(hxs: HXSFile) -> dict[int, list]:
    """The shortest path to every container, so that a reference never leads in circles."""
    top = roots(hxs)
    paths = {id(top): []}
    queue = deque([(top, None)])
    while queue:
        value, ptype = queue.popleft()
        base = paths[id(value)]
        for element, _, child, declared in children(value, ptype):
            if is_container(child, declared) and id(child) not in paths:
                paths[id(child)] = [*base, element]
                queue.append((child, declared))
    return paths


# ---------------------------------------------------------------- description

def identifier(value: Any) -> str | None:
    """A word telling one object or record apart from its neighbours."""
    fields = value.fields if isinstance(value, Obj) else value if isinstance(value, dict) else {}
    for key in IDENTIFIERS:
        found = fields.get(key)
        if isinstance(found, dict) and "__enum__" in found:
            found = found["args"][0] if found["args"] else found["name"]
        if isinstance(found, (str, int)) and not isinstance(found, bool) and found != "":
            return str(found)
    return None


def enum_value(value: Any) -> dict | None:
    if value is None:
        return None
    if isinstance(value, dict):
        return {"index": value["constructor"], "args": value["args"]}
    return {"index": int(value[value.rindex("(") + 1:-1]), "args": []}


def slot(hxs: HXSFile, paths: dict, value: Any, ptype: PropType | None) -> dict:
    """How to show one value, and what an editor for it needs."""
    kind = type_name(ptype) if ptype is not None else ("object" if isinstance(value, Obj) else "readonly")
    out = {"type": kind, "nullable": unwrap(ptype)[1] or kind == "string", "null": value is None}
    if kind in ("int", "float", "bool", "string"):
        out["value"] = value
    elif kind == "enum":
        name, constructors = enum_constructors(hxs, ptype)
        out.update(enum=name, value=enum_value(value),
                   options=[{"name": c["name"], "args": [a.get("type", "") for a in c["args"]]} for c in constructors])
    elif kind == "readonly":
        out["value"] = None if value is None else repr(value)[:200]
    elif value is not None:
        out["path"] = paths.get(id(value))
        if isinstance(value, Obj):
            out.update(cls=class_name(value), ident=identifier(value))
        elif kind == "struct":
            out.update(ident=identifier(value), count=len(value))
        else:
            out["count"] = len(value)
    return out


def step_label(container: Any, key: Any, value: Any, position: int) -> str:
    if isinstance(value, Obj):
        name = class_name(value) if position == 0 else str(key)
        if isinstance(container, list) and position:
            name = identifier(value) or f"{class_name(value)} {key}"
        return name
    if isinstance(container, list):
        return (identifier(value) if isinstance(value, dict) else None) or str(key)
    return str(key)


def trail(hxs: HXSFile, path: list) -> list[dict]:
    steps = resolve(hxs, path)
    return [{"label": step_label(container, key, value, i), "path": path[:i + 1]}
            for i, (container, key, value, _) in enumerate(steps[1:])]


def columns_for(items: list) -> list[str]:
    """Fields to lay a list of like records out as a table, or none."""
    if not items:
        return []
    first = items[0][2]
    if isinstance(first, Obj):
        if any(class_name(child) != class_name(first) for _, _, child, _ in items):
            return []
        declared = field_types(first)
        names = [n for n in first.fields if type_name(declared.get(n)) in ("int", "float", "bool", "string", "enum")]
    else:
        inner, _ = unwrap(items[0][3])
        if inner is None or not isinstance(inner.defn, ObjDef):
            return []
        names = [f.name.value for f in inner.defn.fields if f.name and type_name(f.type) in ("int", "float", "bool", "string", "enum")]
    names.sort(key=lambda n: IDENTIFIERS.index(n) if n in IDENTIFIERS else len(IDENTIFIERS))
    return names[:MAX_COLUMNS]


def view(hxs: HXSFile, paths: dict, path: list, offset: int, originals: dict, only: list | None) -> dict:
    """One object, list, map or record: a page of its contents, or of the elements in `only`."""
    _, _, value, ptype = resolve(hxs, path)[-1]
    kind = "object" if isinstance(value, Obj) else type_name(ptype) if ptype is not None else "list"
    everything = children(value, ptype)
    wanted = None if only is None else set(only)
    matching = everything if wanted is None else [c for c in everything if c[0] in wanted]
    columns = columns_for(everything) if kind == "list" else []
    # The containers inside the records of a table, shown beside its columns.
    nested = []
    if columns:
        for _, _, child, declared in everything:
            for _, name, inner, inner_type in children(child, declared):
                if name not in nested and is_container(inner, inner_type):
                    nested.append(name)

    def changed(container: Any, key: Any, current: Any) -> bool:
        return (id(container), key) in originals and originals[(id(container), key)] != current

    keys = list(value) if isinstance(value, dict) else None
    rows = []
    for element, name, child, declared in matching[offset:offset + PAGE]:
        key = keys[element] if keys is not None else element
        row = {"key": element, "name": name, "path": [*path, element], "changed": changed(value, key, child),
               **{"slot": slot(hxs, paths, child, declared)}}
        if columns and child is not None:
            cells = []
            record = child.fields if isinstance(child, Obj) else child
            record_keys = None if isinstance(child, Obj) else list(child)
            for column in columns:
                if column not in record:
                    cells.append(None)
                    continue
                step = column if record_keys is None else record_keys.index(column)
                cells.append({"path": [*path, element, step], "changed": changed(child, column, record[column]),
                              "slot": slot(hxs, paths, record[column], child_type(child, declared, column))})
            row["cells"] = cells
            keys_in_child = list(child) if isinstance(child, dict) else None
            row["nested"] = {
                name: {"path": [*path, element, part if keys_in_child is None else keys_in_child.index(name)],
                       "slot": slot(hxs, paths, inner, inner_type)}
                for part, name, inner, inner_type in children(child, declared) if name in nested}
        rows.append(row)

    end = offset + PAGE
    return {"kind": kind, "total": len(everything), "matching": len(matching), "next": end if end < len(matching) else None,
            "columns": columns, "nested": nested, "rows": rows}


def search(hxs: HXSFile, paths: dict, query: str, terms: list[str]) -> dict:
    """Paths to the names, classes and values matching `query`; `terms` are further exact values to look for."""
    query = query.strip().lower()
    exact = set(terms)
    top = roots(hxs)
    found, total = [], 0

    def matches(value: Any) -> bool:
        if value is None:
            return False
        word = str(value)
        # A number matches only as a whole.
        number = isinstance(value, (int, float)) and not isinstance(value, bool)
        return (word.lower() == query if number else query in word.lower()) or word in exact

    queue = deque([(top, None)])
    seen = {id(top)}
    while queue:
        value, ptype = queue.popleft()
        for element, name, child, declared in children(value, ptype):
            if is_container(child, declared):
                hit = query in name.lower() or query in class_name(child).lower()
                if id(child) not in seen:
                    seen.add(id(child))
                    queue.append((child, declared))
            else:
                words = [child["name"], *child["args"]] if isinstance(child, dict) and "__enum__" in child else [child]
                hit = query in name.lower() or any(matches(word) for word in words)
            if not hit:
                continue
            total += 1
            if len(found) < MAX_RESULTS:
                found.append([*paths[id(value)], element])
    return {"paths": found, "total": total}


# ---------------------------------------------------------------- editing

def coerce(hxs: HXSFile, ptype: PropType, raw: Any) -> Any:
    """Turns what an editor sent into a value the slot can hold."""
    kind, nullable = type_name(ptype), unwrap(ptype)[1]
    if raw is None:
        if nullable or kind == "string":
            return None
        raise ValueError("This value cannot be empty.")
    if kind == "bool":
        if not isinstance(raw, bool):
            raise ValueError("Expected true or false.")
        return raw
    if kind == "int":
        if isinstance(raw, float) and not raw.is_integer():
            raise ValueError("Expected a whole number.")
        number = int(raw)
        bits = 63 if unwrap(ptype)[0].kind.kind == K.PInt64 else 31
        if not -(1 << bits) <= number < 1 << bits:
            raise ValueError("The number is too large for this value.")
        return number
    if kind == "float":
        return float(raw)
    if kind == "string":
        return str(raw)
    if kind == "enum":
        name, constructors = enum_constructors(hxs, ptype)
        number = int(raw["index"])
        constructor = constructors[number] if 0 <= number < len(constructors) else None
        if constructor is None or not constructor["args"]:
            return f"Enum<{name}>({number})"
        args = list(raw.get("args") or [])
        args += [None] * (len(constructor["args"]) - len(args))
        types = [hxs._create_proptype_from_shim(a) for a in constructor["args"]]
        return {"__enum__": name, "constructor": number, "name": constructor["name"],
                "args": [default(hxs, t) if a is None else coerce(hxs, t, a) for t, a in zip(types, args)]}
    raise ValueError("This value cannot be edited.")


def default(hxs: HXSFile, ptype: PropType) -> Any:
    """A blank value for a new list element or map entry."""
    kind, nullable = type_name(ptype), unwrap(ptype)[1]
    if nullable:
        return None
    if kind in ("int", "float", "bool", "string"):
        return {"int": 0, "float": 0.0, "bool": False, "string": ""}[kind]
    if kind == "enum":
        return coerce(hxs, ptype, {"index": 0})
    if kind == "list":
        return []
    if kind == "map":
        return {}
    if kind == "struct":
        return {f.name.value: default(hxs, f.type) if f.type else "" for f in unwrap(ptype)[0].defn.fields if f.name}
    raise ValueError("There is nothing to copy, and a blank one cannot be made.")


def reachable_around(hxs: HXSFile, element: Any) -> set[int]:
    """ids of every container reachable from the roots without going through `element`."""
    seen: set[int] = set()
    stack: list[Any] = roots(hxs)
    while stack:
        value = stack.pop()
        if value is element or id(value) in seen or not isinstance(value, (Obj, dict, list)):
            continue
        seen.add(id(value))
        stack.extend(value.fields.values() if isinstance(value, Obj) else value.values() if isinstance(value, dict) else value)
    return seen


def clone(value: Any, shared: set[int], memo: dict[int, Any]) -> Any:
    """Copies a value from the object graph, sharing schema and context.

    Objects are identity-keyed when serialised, so each copy must be a distinct
    Obj; `memo` preserves sharing and cycles inside the copy. Anything in
    `shared` is referenced, not copied: following it would clone the level, the
    hero and so on along with the element that points at them.
    """
    if id(value) in shared or not isinstance(value, (Obj, list, dict)):
        return value
    if id(value) in memo:
        return memo[id(value)]
    if isinstance(value, Obj):
        copy = Obj(value.schema, value.context)
        memo[id(value)] = copy
        copy.fields = {k: clone(v, shared, memo) for k, v in value.fields.items()}
    elif isinstance(value, list):
        copy = []
        memo[id(value)] = copy
        copy.extend(clone(v, shared, memo) for v in value)
    else:
        copy = {}
        memo[id(value)] = copy
        for k, v in value.items():
            copy[k] = clone(v, shared, memo)
    return copy


def duplicate_of(hxs: HXSFile, element: Any) -> Any:
    return clone(element, reachable_around(hxs, element), {})
