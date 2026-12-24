import datetime
import functools
import json
import struct
from typing import Any

import browse
import model
from hxbit.core import HXSFile, Obj
from core import (
    DLC_MAP,
    FEATURE_FLAG_MAP,
    HXBIT_CHUNK_BITS,
    SAVE_CONTENT_MAP,
    build_save_bytes,
    parse_save_bytes,
    verify_save_checksum_bytes,
)

_catalog: dict[str, Any] = {}
# Other saves picked for merging, restoring a run or converting, by purpose.
_others: dict[str, bytes] = {}


def _blank_state(raw: bytes) -> dict[str, Any]:
    header, chunks = parse_save_bytes(raw)
    return {
        "raw": raw,
        "header": header,
        "chunks": chunks,
        "hxs": {},
        "errors": {},
        "dlc_unknown_bits": {},
        "header_edit": None,
        # Advanced edits as (function, arguments, description), replayed onto a fresh parse to write or undo.
        "history": [],
        # What a value held before the first edit, by (id of its container, key).
        "originals": {},
        # Shortest paths per chunk, rebuilt after elements are added or removed.
        "paths": {},
    }


_state: dict[str, Any] = {}


def _open(raw: bytes) -> dict[str, Any]:
    state = _blank_state(raw)
    for bit, chunk in state["chunks"].items():
        if bit in HXBIT_CHUNK_BITS:
            try:
                state["hxs"][bit] = HXSFile.from_bytes(chunk, shims="deadcells")
            except Exception as e:
                state["errors"][bit] = str(e)
        elif bit == 8:
            known = sum(1 << b for b in DLC_MAP)
            state["dlc_unknown_bits"][bit] = struct.unpack("<I", chunk)[0] & ~known
    return state


def _recorded(edit):
    """Remembers a successful Advanced edit, which returns its description."""
    @functools.wraps(edit)
    def wrapper(*args):
        text = edit(*args)
        _state["history"].append((edit, args, text))
    return wrapper


def _hex_preview(data: bytes, limit: int = 4096) -> str:
    preview = data[:limit]
    lines = [
        f"{off:08x}  {preview[off:off + 16].hex(' ')}"
        for off in range(0, len(preview), 16)
    ]
    if len(data) > len(preview):
        lines.append(f"… {len(data) - len(preview)} more bytes")
    return "\n".join(lines)


def set_catalog(text: str) -> None:
    _catalog.clear()
    _catalog.update(json.loads(text))


def _require_readable(state: dict[str, Any]) -> None:
    """The screens rewrite whole chunks, which needs every one of them fully parsed."""
    for bit, error in state["errors"].items():
        raise ValueError(f"{SAVE_CONTENT_MAP[bit]} could not be read: {error}")
    for bit, hxs in state["hxs"].items():
        if hxs.object_parse_error is not None:
            raise ValueError(f"{SAVE_CONTENT_MAP[bit]} could not be read completely: {hxs.object_parse_error}")


def _friendly(state: dict[str, Any]) -> dict[str, Any]:
    """The model the screens edit, or why this save cannot be shown in them."""
    try:
        _require_readable(state)
        mask = state["chunks"].get(8)
        info = model.describe(state["hxs"], _catalog, struct.unpack("<I", mask)[0] if mask else None)
        return {
            "model": model.extract(state["hxs"], _catalog),
            "info": {**info, "platform": state["header"]["platform"]},
        }
    except Exception as e:
        return {"error": str(e)}


def current_model() -> str:
    return json.dumps(_friendly(_state))


def read_other(purpose: str, data: bytes) -> str:
    """Opens a second save to take something from."""
    raw = bytes(data)
    result = _friendly(_open(raw))
    if "error" not in result:
        _others[purpose] = raw
    return json.dumps(result)


def load(data: bytes) -> str:
    global _state
    raw = bytes(data)
    state = _open(raw)
    is_valid, stored, calculated = verify_save_checksum_bytes(raw)
    _state = state
    _others.clear()
    header, chunks = state["header"], state["chunks"]

    return json.dumps({
        **_file_info(state),
        "checksum_ok": is_valid,
        "stored_checksum": stored.hex(),
        "calculated_checksum": calculated.hex(),
        "friendly": _friendly(state),
    })


def _file_info(state: dict[str, Any]) -> dict[str, Any]:
    """The header and the chunks, with the values Advanced edits have given them."""
    header, chunks = state["header"], state["chunks"]
    edited = state["header_edit"] or {}
    flags = edited.get("feature_flags") or {bit: bool(header["flags"] >> bit & 1) for bit in FEATURE_FLAG_MAP}
    chunk_infos = []
    for bit in sorted(chunks):
        info: dict[str, Any] = {"bit": bit, "name": SAVE_CONTENT_MAP[bit]}
        if bit in HXBIT_CHUNK_BITS:
            info["type"] = "hxbit"
            if bit in state["errors"]:
                info["error"] = state["errors"][bit]
            elif state["hxs"][bit].object_parse_error is not None:
                info["error"] = str(state["hxs"][bit].object_parse_error)
        elif bit == 3:
            info["type"] = "date"
            timestamp = struct.unpack("<d", chunks[bit])[0]
            info["value"] = datetime.datetime.fromtimestamp(timestamp).strftime("%Y-%m-%d %H:%M:%S")
        elif bit == 7:
            info["type"] = "version"
            info["value"] = f"{struct.unpack('<f', chunks[bit])[0]:g}"
        elif bit == 8:
            info["type"] = "dlc"
            mask = struct.unpack("<I", chunks[bit])[0]
            info["owned"] = {str(b): bool(mask >> b & 1) for b in DLC_MAP}
        chunk_infos.append(info)
    return {
        "header": {
            "version": edited.get("version", header["version"]),
            "git_hash": edited.get("git_hash", header["git_hash"]).hex(),
            "build_date": edited.get("build_date", header["build_date"]),
            "feature_flags": {str(bit): flags[bit] for bit in FEATURE_FLAG_MAP},
        },
        "feature_flag_names": {str(bit): name for bit, name in FEATURE_FLAG_MAP.items()},
        "dlc_names": {str(bit): name for bit, name in DLC_MAP.items()},
        "chunks": chunk_infos,
    }


def file_info() -> str:
    return json.dumps(_file_info(_state))


def _paths(bit: int) -> dict[int, list]:
    if bit not in _state["paths"]:
        _state["paths"][bit] = browse.index(_state["hxs"][bit])
    return _state["paths"][bit]


def view(bit: int, path_json: str, offset: int = 0, only_json: str = "null") -> str:
    return json.dumps(browse.view(_state["hxs"][bit], _paths(bit), json.loads(path_json), offset, _state["originals"],
                                  json.loads(only_json)))


def search(bit: int, query: str, terms_json: str) -> str:
    return json.dumps(browse.search(_state["hxs"][bit], _paths(bit), query, json.loads(terms_json)))


def _describe(bit: int, path: list) -> str:
    return f"{SAVE_CONTENT_MAP[bit]}: " + ".".join(step["label"] for step in browse.trail(_state["hxs"][bit], path))


def _shown(value: Any) -> str:
    if isinstance(value, dict) and "__enum__" in value:
        return " ".join([value["name"], *map(str, value["args"])])
    if isinstance(value, str) and value.startswith("Enum<"):
        return value[value.index(">") + 1:].strip("()")
    text = json.dumps(value)
    return text if len(text) <= 60 else text[:60] + "…"


@_recorded
def set_value(bit: int, path_json: str, value_json: str) -> str:
    hxs = _state["hxs"][bit]
    path = json.loads(path_json)
    container, key, before, ptype = browse.resolve(hxs, path)[-1]
    if ptype is None:
        raise ValueError("This value cannot be edited.")
    value = browse.coerce(hxs, ptype, json.loads(value_json))
    _state["originals"].setdefault((id(container), key), before)
    target = container.fields if isinstance(container, Obj) else container
    target[key] = value
    return f"{_describe(bit, path)}: {_shown(before)} to {_shown(value)}"


def revert_value(bit: int, path_json: str) -> None:
    """Puts a value back to what the file holds."""
    history = _state["history"]

    def set_it(entry: tuple) -> bool:
        return entry[0] is set_value.__wrapped__ and entry[1][:2] == (bit, path_json)

    # Taking back the latest edits leaves no trace of them; an older one is undone by a further edit.
    kept = len(history)
    while kept and set_it(history[kept - 1]):
        kept -= 1
    if kept < len(history):
        _replay(history[:kept])
    else:
        _write_original(bit, path_json)


@_recorded
def _write_original(bit: int, path_json: str) -> str:
    hxs = _state["hxs"][bit]
    path = json.loads(path_json)
    container, key, current, _ = browse.resolve(hxs, path)[-1]
    before = _state["originals"].pop((id(container), key))
    target = container.fields if isinstance(container, Obj) else container
    target[key] = before
    return f"{_describe(bit, path)}: {_shown(current)} back to {_shown(before)}"


def _collection(bit: int, path: list) -> tuple[Any, Any, Any, Any]:
    """The list or map at `path`, with its container, key and declared type."""
    if not path:
        raise ValueError("The root list cannot be modified.")
    container, key, value, ptype = browse.resolve(_state["hxs"][bit], path)[-1]
    if ptype is None or browse.type_name(ptype) not in ("list", "map"):
        raise ValueError("This is not a list.")
    return container, key, value, ptype


@_recorded
def add_item(bit: int, path_json: str, key_json: str) -> str:
    """Appends to a list (a copy of the last element, or a blank value) or adds a map entry."""
    hxs = _state["hxs"][bit]
    path = json.loads(path_json)
    container, key, value, ptype = _collection(bit, path)
    target = container.fields if isinstance(container, Obj) else container
    if value is None:
        value = target[key] = [] if browse.type_name(ptype) == "list" else {}
    definition = browse.unwrap(ptype)[0].defn
    if isinstance(value, list):
        element_type = definition.type
        last = value[-1] if value else None
        value.append(browse.duplicate_of(hxs, last) if value else browse.default(hxs, element_type))
        added = len(value) - 1
    else:
        added = browse.coerce(hxs, definition.key_type, json.loads(key_json))
        if added in value:
            raise ValueError("That key is already in the map.")
        last = next(reversed(value.values()), None)
        value[added] = browse.duplicate_of(hxs, last) if isinstance(last, (Obj, dict, list)) else browse.default(hxs, definition.value_type)
    _state["paths"].pop(bit, None)
    return f"{_describe(bit, path)}: added {added}"


@_recorded
def duplicate_item(bit: int, path_json: str, position: int) -> str:
    path = json.loads(path_json)
    _, _, value, _ = _collection(bit, path)
    if not isinstance(value, list) or not 0 <= position < len(value):
        raise ValueError("There is no such element to copy.")
    value.insert(position + 1, browse.duplicate_of(_state["hxs"][bit], value[position]))
    _state["paths"].pop(bit, None)
    return f"{_describe(bit, path)}: duplicated element {position}"


@_recorded
def remove_item(bit: int, path_json: str, position: int) -> str:
    path = json.loads(path_json)
    _, _, value, _ = _collection(bit, path)
    if value is None or not 0 <= position < len(value):
        raise ValueError("There is no such element.")
    if isinstance(value, dict):
        name = list(value)[position]
        del value[name]
    else:
        name = position
        del value[position]
    _state["paths"].pop(bit, None)
    return f"{_describe(bit, path)}: removed {name}"


def history() -> str:
    return json.dumps([text for _, _, text in _state["history"]])


def undo_edit(everything: bool = False) -> None:
    """Takes back the last Advanced edit, or all of them."""
    _replay([] if everything else _state["history"][:-1])


def _replay(kept: list) -> None:
    """Reopens the file and applies just these edits."""
    global _state
    fresh = _open(_state["raw"])
    _state = fresh
    for edit, args, _ in kept:
        edit(*args)
    # Replaying does not record: the log stays the one just replayed.
    _state["history"] = kept


def schemas_text(bit: int) -> str:
    hxs = _state["hxs"][bit]
    return hxs.pprint_classdefs() + "\n\n" + hxs.pprint_schemas()


@_recorded
def set_header(version: str, git_hash_hex: str, build_date: str, feature_flags_json: str) -> str:
    git_hash = bytes.fromhex(git_hash_hex.strip())
    if len(git_hash) != 20:
        raise ValueError("Git hash must be exactly 20 bytes (40 hex characters).")
    feature_flags = json.loads(feature_flags_json)
    _state["header_edit"] = {
        "version": int(version),
        "git_hash": git_hash,
        "build_date": build_date.strip(),
        "feature_flags": {int(bit): bool(enabled) for bit, enabled in feature_flags.items()},
    }
    return "Header changed"


@_recorded
def set_date(bit: int, date_str: str) -> str:
    parsed = datetime.datetime.strptime(date_str.strip(), '%Y-%m-%d %H:%M:%S')
    _state["chunks"][bit] = struct.pack('<d', parsed.timestamp())
    return f"Save date: {date_str.strip()}"


@_recorded
def set_version(bit: int, value: str) -> str:
    _state["chunks"][bit] = struct.pack('<f', float(value))
    return f"Game version: {value.strip()}"


@_recorded
def set_dlc(bit: int, owned_json: str) -> str:
    owned = json.loads(owned_json)
    mask = _state["dlc_unknown_bits"].get(bit, 0)
    for dlc_bit, is_owned in owned.items():
        if is_owned:
            mask |= 1 << int(dlc_bit)
    _state["chunks"][bit] = struct.pack('<I', mask)
    return "Owned DLC changed"


def _pack(state: dict[str, Any], chunks: dict[int, bytes]) -> bytes:
    base_header = state["header"]
    header_edit = state["header_edit"] or {}

    known = sum(1 << b for b in SAVE_CONTENT_MAP) | sum(1 << b for b in FEATURE_FLAG_MAP)
    flags = base_header["flags"] & ~known
    for bit in chunks:
        flags |= 1 << bit

    feature_flags = header_edit.get("feature_flags")
    if feature_flags is None:
        feature_flags = {bit: bool((base_header["flags"] >> bit) & 1) for bit in FEATURE_FLAG_MAP}
    for bit, enabled in feature_flags.items():
        if enabled:
            flags |= 1 << bit
        else:
            flags &= ~(1 << bit)

    version = header_edit.get("version", base_header["version"])
    git_hash = header_edit.get("git_hash", base_header["git_hash"])
    build_date = header_edit.get("build_date", base_header["build_date"])

    return build_save_bytes(base_header["platform"], version, git_hash, build_date, flags, chunks)


def serialise(edits_json: str = "{}", options_json: str = "{}") -> bytes:
    """The edited save. Starts from the file as loaded, so undone edits leave no trace."""
    global _state
    live = _state
    edits = json.loads(edits_json)
    options = json.loads(options_json)
    _state = _open(live["raw"])
    try:
        for edit, args, _ in live["history"]:
            edit(*args)
        files, chunks = _state["hxs"], _state["chunks"]
        restore = options.get("restoreRun")
        if edits or restore or options.get("convert"):
            _require_readable(_state)
        if edits:
            model.apply(files, chunks, _catalog, edits)
        if restore:
            other = _open(_others["backup"])
            _require_readable(other)
            if other["header"]["platform"] != _state["header"]["platform"]:
                raise ValueError("A run cannot move between PC and mobile saves.")
            model.restore_run(files, chunks, other["hxs"], other["chunks"])
        for bit, hxs in files.items():
            chunks[bit] = hxs.serialise()
        if not options.get("convert"):
            return _pack(_state, chunks)
        # Permanent progress moves into the other platform's save; its run cannot come along.
        target = _open(_others["convert"])
        converted = {bit: chunk for bit, chunk in target["chunks"].items() if bit not in model.RUN_CHUNKS}
        converted[model.USER] = model.user_chunk(files)
        return _pack(target, converted)
    finally:
        _state = live
