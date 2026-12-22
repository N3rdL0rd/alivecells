"use strict";

/* The Advanced screen: file-level values, and a tree over each chunk's objects (py/browse.py). */

const CHUNK_TABS = { 0: "Profile", 1: "Live level", 2: "Level checkpoint" };
const PAGE_SIZE = 200;
const CONTAINERS = ["object", "list", "map", "struct"];

// open: per chunk, the paths unfolded. pages: pages shown, by chunk and path. found: the tree a search narrows to.
const adv = { info: null, tab: "file", open: {}, pages: {}, search: "", found: null, flash: null, options: {}, moves: [] };
// `moves` holds, for each edit in the history, how it shifted list elements, so that undoing it can shift them back.
// Editors on screen, by path, and counter for their picker ids.
const cells = new Map();
let pickerCount = 0;

/* Fills the Advanced screen from what `load` returned. */
function loadAdvanced(info) {
  Object.assign(adv, { info, tab: "file", open: {}, pages: {}, search: "", found: null, flash: null, moves: [] });
  $("#advanced-content").innerHTML = "";
}

/* Records that an edit was made: the other screens reread the save when next shown. */
function advancedChanged() {
  state.history = JSON.parse(state.api.history());
  state.stale = true;
}

function editAdvanced(run, move = null) {
  let done = true;
  try {
    run();
    adv.moves.push(move);
    advancedChanged();
    // Reverting the latest edit shortens the history.
    adv.moves.length = state.history.length;
    if (move) shift(...move);
  } catch (error) {
    status(errorText(error), "error");
    done = false;
  }
  // A change event fires before focus moves on: redraw once it has, and keep it there.
  setTimeout(() => {
    renderAdvanced();
    if (done) renderChangeBar();
  });
  return done;
}

const bit = () => Number(adv.tab);
const short = (cls) => cls.split(".").at(-1);
const json = (value) => esc(JSON.stringify(value));

/* What the game calls an id: an item, an affix or a level. */
function knownId(value) {
  if (typeof value !== "string" || !value) return null;
  const { catalog } = state;
  if (catalog.items[value]) return { kind: "item", name: catalog.items[value].name, icon: catalog.items[value].icon };
  if (catalog.affixes[value]) return { kind: "affix", name: value };
  const level = catalog.levels.find((l) => l.id === value);
  return level ? { kind: "level", name: level.name, icon: level.icon } : null;
}

function idOptions(kind) {
  const { catalog } = state;
  return (adv.options[kind] ??= kind === "item" ? Object.values(catalog.items).map((i) => ({ value: i.id, name: i.name, icon: i.icon, desc: i.id }))
    : kind === "level" ? catalog.levels.map((l) => ({ value: l.id, name: l.name, icon: l.icon, desc: l.id }))
      : Object.values(catalog.affixes).map((a) => ({ value: a.id, name: a.id, desc: a.desc })));
}

/* A picker that swaps one known id for another. */
const idPicker = (value, kind, label, choose) => picker(`ob${pickerCount++}`, label, idOptions(kind), value, choose);

function containerText(slot) {
  if (slot.type === "list" || slot.type === "map") return `<span class="muted">${slot.null ? "Empty" : plural(slot.count, "entry", "entries")}</span>`;
  const known = knownId(slot.ident);
  const name = slot.ident === undefined || slot.ident === null ? "" : `${gi(known?.icon, "ic")}${esc(known?.name ?? slot.ident)} `;
  return `${name}<span class="muted">${esc(slot.type === "struct" ? "record" : short(slot.cls))}</span>`;
}

/* The control for one plain value. `path` addresses it, `slot` describes it. */
function control(path, slot, label) {
  const key = JSON.stringify(path);
  cells.set(key, slot);
  const data = `data-path="${esc(key)}" aria-label="${esc(label)}"`;
  const set = (value) => editAdvanced(() => state.api.set_value(bit(), key, JSON.stringify(value)));
  const input = (action, type, value, extra = "") => `<input type="${type}" data-action="${action}" ${data} value="${esc(value)}" ${extra}
    style="width:${Math.min(Math.max(String(value).length + (type === "number" ? 3 : 2), 6), 40)}ch" spellcheck="false">`;

  if (CONTAINERS.includes(slot.type)) return `<span class="muted">null</span>`;
  if (slot.type === "readonly") return `<span class="muted">${esc(slot.value ?? "null")}</span>`;
  if (slot.type === "bool") return `<input type="checkbox" data-action="ob-value" ${data} ${slot.value ? "checked" : ""}>`;

  if (slot.type === "enum" && slot.options.length) {
    const index = slot.value?.index;
    const options = slot.options.map((o, i) => ({ value: i, name: o.name }));
    if (index !== undefined && !slot.options[index]) options.push({ value: index, name: `Constructor ${index}` });
    const choose = picker(`ob${pickerCount++}`, label, options, index, (value) => set({ index: value, args: [] }));
    const args = (slot.value?.args ?? []).map((arg, i) => {
      const known = knownId(arg);
      if (known) return idPicker(arg, known.kind, label, (value) => set({ index, args: slot.value.args.map((a, j) => (j === i ? value : a)) }));
      return input("ob-arg", slot.options[index].args[i] === "String" ? "text" : "number", arg ?? "", `data-index="${i}"`);
    }).join("");
    return choose + args;
  }

  const value = slot.type === "enum" ? slot.value?.index : slot.value;
  const extra = `placeholder="${slot.null ? "null" : ""}"`;
  if (slot.type === "string") {
    const known = knownId(value);
    return known ? idPicker(value, known.kind, label, set) : input("ob-value", "text", value ?? "", extra);
  }
  const clear = slot.nullable && !slot.null ? `<button data-action="ob-null" data-id="${esc(key)}" title="Set to null" aria-label="Set ${esc(label)} to null">∅</button>` : "";
  return input("ob-value", "number", value ?? "", `${extra} ${slot.type === "float" ? 'step="any"' : ""}`) + clear;
}

/* ---------- the tree ---------- */

const isNode = (slot) => CONTAINERS.includes(slot.type) && !(slot.null && (slot.type === "object" || slot.type === "struct"));
/* An object is unfolded only where it is first reachable, so that back references never pile up. */
const isRef = ({ slot, path }) => !!slot.path && JSON.stringify(slot.path) !== JSON.stringify(path);
const openSet = () => adv.found?.open ?? adv.open[adv.tab];

function marks(path, changed) {
  const key = JSON.stringify(path);
  return `${changed ? " changed" : ""}${adv.flash === key ? " flash" : ""}${adv.found?.hits.has(key) ? " hit" : ""}`;
}

/* One object, list, map or record, with every page of it asked for so far. */
function read(path) {
  const key = JSON.stringify(path);
  const only = JSON.stringify(adv.found?.only.get(key) ?? null);
  const page = (offset) => JSON.parse(state.api.view(bit(), key, offset, only));
  const view = page(0);
  for (let shown = 1; shown < (adv.pages[adv.tab + key] ?? 1) && view.next !== null; shown++) {
    const more = page(view.next);
    view.rows.push(...more.rows);
    view.next = more.next;
  }
  return view;
}

const tool = (action, id, value, symbol, label) =>
  `<button data-action="${action}" data-id="${id}" data-value="${value}" title="${esc(label)}" aria-label="${esc(label)}">${symbol}</button>`;

const revertTool = ({ path, changed, slot }) => (changed && !isNode(slot) ? tool("ob-revert", json(path), "", "↺", "Undo change") : "");

function rowTools(view, row) {
  let buttons = revertTool(row);
  // Positions move while a search is showing, so elements are copied and removed outside one.
  if (!adv.found && row.path.length > 1 && (view.kind === "list" || view.kind === "map")) {
    const parent = json(row.path.slice(0, -1));
    if (view.kind === "list") buttons += tool("ob-duplicate", parent, row.key, "⧉", `Duplicate ${row.name}`);
    buttons += tool("ob-remove", parent, row.key, "✕", `Remove ${row.name}`);
  }
  return buttons && `<span class="tools">${buttons}</span>`;
}

const fold = (path, open, content, label = "") =>
  `data-action="ob-fold" data-id="${json(path)}" data-value="${open ? 1 : ""}" aria-expanded="${open}"${label && ` aria-label="${esc(label)}"`}>${content}`;
const link = (slot, content = `${containerText(slot)} ↗`) =>
  `<button class="ob-ref" data-action="ob-reveal" data-id="${json(slot.path)}" title="Go to this object">${content}</button>`;

/* A container on a line of its own: its name, then what it is. */
function line(row, depth, view, title = row.name) {
  const ref = isRef(row);
  const open = !ref && openSet().has(JSON.stringify(row.path));
  const name = `<span class="twist">${ref ? "" : open ? "▾" : "▸"}</span><span class="k" title="${esc(title)}">${esc(title)}</span>`;
  const head = ref ? `<span class="ob-head">${name}</span>` : `<button class="ob-head" ${fold(row.path, open, name)}</button>`;
  return `<div class="line${depth ? "" : " root"}${marks(row.path, row.changed)}" style="--d:${depth}">${head}
    <span class="v">${ref ? link(row.slot) : containerText(row.slot)}</span>${rowTools(view, row)}</div>${open ? body(row.path, depth + 1) : ""}`;
}

/* Plain values side by side, on the grid. */
function flow(view, rows, adder) {
  const list = view.kind === "list";
  const pairs = rows.map((row) => {
    const { slot } = row;
    const wide = slot.value?.args?.length || (slot.type === "string" && slot.value?.length > 18 && !knownId(slot.value));
    const name = list ? "" : `<span class="k" title="${esc(row.name)}">${esc(row.name)}</span>`;
    return `<span class="pair${wide ? " wide" : ""}${marks(row.path, row.changed)}">${name}<span class="cell">${control(row.path, slot, row.name)}${rowTools(view, row)}</span></span>`;
  }).join("");
  return pairs || adder ? `<div class="flow${list ? " list" : ""}">${pairs}${adder}</div>` : "";
}

/* What appends to a list, or adds a map entry. */
function adder(path, kind) {
  if (adv.found) return "";
  const id = `ob-key${pickerCount++}`;
  const key = kind === "map" ? `<span class="k"><input type="text" id="${id}" placeholder="New key" aria-label="New key"></span>` : "";
  return `<span class="pair">${key}<span class="cell"><button class="ob-add" data-action="ob-add" data-id="${json(path)}" data-value="${kind === "map" ? id : ""}">+ add</button></span></span>`;
}

const indented = (depth, content, cls = "") => (content ? `<div class="ob-indent${cls}" style="--d:${depth}">${content}</div>` : "");

const more = (path, view, depth) => (view.next === null ? "" : indented(depth,
  `<div class="line"><button data-action="ob-more" data-id="${json(path)}">Show more (${num(view.matching - view.rows.length)} left)</button></div>`));

/* Everything inside an unfolded container. */
function body(path, depth) {
  const view = read(path);
  if (view.columns.length && view.rows.length) return table(view, depth) + more(path, view, depth);
  const add = view.kind === "list" || view.kind === "map" ? adder(path, view.kind) : "";
  const nodes = view.rows.filter((row) => isNode(row.slot));
  const plain = view.rows.filter((row) => !isNode(row.slot));
  const values = indented(depth, flow(view, plain, nodes.length ? "" : add));
  const lines = nodes.map((row) => line(row, depth, view)).join("");
  const below = nodes.length && add ? indented(depth, `<div class="flow${view.kind === "list" ? " list" : ""}">${add}</div>`) : "";
  return values + lines + below + more(path, view, depth) || indented(depth, `<div class="line muted">Empty</div>`);
}

/* Records of one kind: a line per element, a column per field. */
function table(view, depth) {
  const names = [...view.columns, ...view.nested];
  const head = names.map((name) => `<th title="${esc(name)}">${esc(name)}</th>`).join("");
  const rest = names.length > 1 ? `repeat(${names.length - 1}, var(--unit))` : "0px";
  return `<div class="ob-indent" style="--d:${depth};--td:${depth};--rest:${rest}"><table class="ob-grid">
    <thead><tr><th>#</th>${head}<th></th></tr></thead><tbody>${view.rows.map((row) => record(view, row, depth)).join("")}</tbody></table></div>`;
}

function record(view, row, depth) {
  const key = JSON.stringify(row.path);
  const ref = isRef(row);
  // A search matching only what the columns show needs no unfolding.
  const columns = new Set([...(row.cells ?? []), ...Object.values(row.nested ?? {})].map((cell) => cell?.path.at(-1)));
  const open = !ref && openSet().has(key) && !adv.found?.only.get(key)?.every((step) => columns.has(step));
  const number = ref ? link(row.slot, `↗${row.key}`)
    : `<button ${fold(row.path, open, `${open ? "▾" : "▸"}${row.key}`, `Element ${row.key}`)}</button>`;
  const values = view.columns.map((name, i) => {
    const cell = row.cells?.[i];
    if (!cell) return `<td class="muted">${i || row.cells ? "" : "null"}</td>`;
    const tools = revertTool(cell);
    return `<td class="${marks(cell.path, cell.changed)}">${control(cell.path, cell.slot, `${name} of element ${row.key}`)}${tools && `<span class="tools">${tools}</span>`}</td>`;
  }).join("");
  let unfolded = "";
  const chips = view.nested.map((name) => {
    const inner = row.nested?.[name];
    if (!inner || !isNode(inner.slot)) return `<td class="muted">${inner ? "null" : ""}</td>`;
    if (isRef(inner)) return `<td>${link(inner.slot)}</td>`;
    const shown = openSet().has(JSON.stringify(inner.path));
    if (shown && !open) unfolded += below(nested(name, inner, depth + 1));
    const text = inner.slot.type === "list" || inner.slot.type === "map" ? num(inner.slot.count ?? 0) : containerText(inner.slot);
    return `<td><button ${fold(inner.path, shown, `${shown ? "▾" : "▸"} ${text}`, `${name} of element ${row.key}`)}</button></td>`;
  }).join("");
  return `<tr class="${marks(row.path, row.changed)}"><th>${number}</th>${values}${chips}<td>${rowTools(view, row)}</td></tr>
    ${open ? below(body(row.path, depth + 1)) : ""}${unfolded}`;
}

const below = (content) => `<tr class="below"><td>${content}</td></tr>`;

/* A container inside a table row: a list of plain values fits on its own line. */
function nested(name, { path, slot }, depth) {
  const view = read(path);
  if (view.kind === "list" && !view.columns.length && !view.rows.some((row) => isNode(row.slot))) {
    return indented(depth, `<span class="k">${esc(name)}</span>${flow(view, view.rows, adder(path, "list")) || "<span></span>"}`, " ob-inline")
      + more(path, view, depth);
  }
  return line({ name, path, slot, changed: false }, depth, { kind: "object" });
}

const searching = () => adv.search.trim().length > 1 || /^\d$/.test(adv.search.trim());

/* Narrows the tree to the matches and the branches leading to them. */
function find() {
  adv.found = null;
  if (!searching()) return;
  const query = adv.search.trim().toLowerCase();
  // Searching for an item by name finds its id.
  const terms = Object.values(state.catalog.items).filter((i) => i.name.toLowerCase().includes(query)).map((i) => i.id);
  const { paths, total } = JSON.parse(state.api.search(bit(), query, JSON.stringify(terms)));
  const only = new Map();
  const open = new Set();
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      const key = JSON.stringify(path.slice(0, i));
      if (!only.has(key)) only.set(key, new Set());
      only.get(key).add(path[i]);
      if (i) open.add(key);
    }
  }
  for (const [key, steps] of only) only.set(key, [...steps]);
  adv.found = { only, open, hits: new Set(paths.map((path) => JSON.stringify(path))), total, shown: paths.length };
}

function renderTree() {
  cells.clear();
  pickerCount = 0;
  const top = read([]);
  adv.open[adv.tab] ??= new Set(top.rows.map((row) => JSON.stringify(row.path)));
  const roots = adv.found?.total === 0 ? "" : top.rows.map((row) => line(row, 0, top, top.total === 1 ? CHUNK_TABS[adv.tab] : short(row.slot.cls))).join("");
  $("#ob-body").innerHTML = roots ? `<div class="ob-tree">${roots}</div>` : `<p class="muted">${adv.found ? "No matches." : "Empty."}</p>`;
  const found = adv.found;
  $("#ob-count").textContent = !found ? "" : found.total > found.shown ? `First ${found.shown} of ${num(found.total)} matches` : plural(found.total, "match", "matches");
}

/* Unfolds the way to `path` and shows it. */
function reveal(path) {
  Object.assign(adv, { search: "", found: null, flash: JSON.stringify(path) });
  const open = openSet();
  for (let i = 1; i <= path.length; i++) {
    open.add(JSON.stringify(path.slice(0, i)));
    const step = path[i - 1];
    if (typeof step === "number") adv.pages[adv.tab + JSON.stringify(path.slice(0, i - 1))] = Math.floor(step / PAGE_SIZE) + 1;
  }
  renderAdvanced();
  $("#ob-body .flash")?.scrollIntoView({ block: "center" });
}

/* Removing or copying an element moves those after it: keeps the same ones unfolded. */
function shift(tab, list, from, by) {
  const parent = JSON.parse(list);
  adv.open[tab] = new Set([...adv.open[tab]].flatMap((key) => {
    const path = JSON.parse(key);
    if (path.length <= parent.length || parent.some((step, i) => path[i] !== step) || path[parent.length] < from) return [key];
    if (by < 0 && path[parent.length] === from) return [];
    path[parent.length] += by;
    return [JSON.stringify(path)];
  }));
}

function fileTab() {
  const { info } = adv;
  const file = JSON.parse(state.api.file_info());
  const { header } = file;
  const chunk = (type) => file.chunks.find((c) => c.type === type);
  const flags = Object.entries(file.feature_flag_names).map(([flag, name]) =>
    `<label class="inline"><input type="checkbox" data-action="file-header" data-flag="${flag}" ${header.feature_flags[flag] ? "checked" : ""}> <span>${name.slice(2).replace(/(?<=[a-z])(?=[A-Z])/g, " ")}</span></label>`).join("");
  const dlc = chunk("dlc") && Object.entries(file.dlc_names).map(([flag, name]) =>
    `<label class="inline"><input type="checkbox" data-action="file-dlc" data-dlc="${flag}" ${chunk("dlc").owned[flag] ? "checked" : ""}> <span>${name}</span></label>`).join("");
  const text = (action, id, label, value) => `<label>${label}<input type="text" data-action="${action}" id="${id}" value="${esc(value)}" spellcheck="false"></label>`;
  return `<p class="${info.checksum_ok ? "ok-text" : "error-text"}">Checksum ${info.checksum_ok ? "valid" : "invalid"}: <code>${info.stored_checksum}</code></p>
    <div class="fields">
      ${text("file-header", "hdr-version", "Format version", header.version)}
      ${text("file-header", "hdr-hash", "Game build (commit hash)", header.git_hash)}
      ${text("file-header", "hdr-date", "Build date", header.build_date)}
      ${chunk("date") ? text("file-date", "file-date", "Save date (local time)", chunk("date").value) : ""}
      ${chunk("version") ? text("file-version", "file-version", "Game version", chunk("version").value) : ""}
      <div>Feature flags ${flags}</div>
      ${dlc ? `<div>Owned DLC ${dlc}</div>` : ""}
    </div>`;
}

/* Redraws the current tab, keeping the scroll position and the focused control. */
function renderAdvanced() {
  if (!adv.info || ui.screen !== "advanced") return;
  const content = $("#advanced-content");
  const active = content.contains(document.activeElement) ? document.activeElement : null;
  const main = $("main");
  const { scrollTop, scrollLeft } = main;
  const bits = adv.info.chunks.filter((c) => c.type === "hxbit").map((c) => c.bit);
  const tabs = [["file", "File"], ...bits.map((b) => [String(b), CHUNK_TABS[b]])]
    .map(([id, name]) => `<button data-action="ob-tab" data-id="${id}" aria-pressed="${adv.tab === id}">${name}</button>`).join("");
  const problem = adv.info.chunks.find((c) => String(c.bit) === adv.tab)?.error;
  const chunk = `<div class="ob-bar">
      <input type="search" id="ob-search" placeholder="Search names and values (Ctrl+K)" value="${esc(adv.search)}" aria-label="Search this chunk">
      <span id="ob-count" class="muted"></span><span class="grow"></span>
      <button data-action="ob-schemas">Schemas</button>
    </div>
    ${problem ? `<p class="error-text">${esc(problem)}</p>` : ""}
    <div id="ob-body"></div>`;
  content.innerHTML = `<div class="bar">
      <div class="tabs grow">${tabs}</div>
      <button data-action="ob-undo" ${state.history.length ? "" : "disabled"} title="${esc(state.history.at(-1) ?? "")}">Undo last edit</button>
    </div>${adv.tab === "file" ? fileTab() : chunk}`;
  if (adv.tab !== "file") renderTree();
  Object.assign(main, { scrollTop, scrollLeft });
  adv.flash = null;
  restoreFocus(content, active);
}

function restoreFocus(content, active) {
  if (!active) return;
  const { action, path, index, id, value } = active.dataset;
  const target = active.getAttribute("popovertarget");
  // A fold button's value says whether it is open, which using it changes.
  const match = target ? `[popovertarget="${target}"]` : active.id ? `#${active.id}`
    : [["action", action], ["path", path], ["index", index], ["id", id], ["value", action === "ob-fold" ? undefined : value]]
      .filter(([, v]) => v !== undefined).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join("");
  if (match) content.querySelector(match)?.focus({ preventScroll: true });
}

function showSchemas() {
  const dialog = $("#review-dialog");
  dialog.innerHTML = `<h2>Schemas</h2><pre class="ob-schemas">${esc(state.api.schemas_text(bit()))}</pre>
    <div class="bar end"><button data-action="close">Close</button></div>`;
  dialog.showModal();
}

function undoAdvanced() {
  state.api.undo_edit();
  advancedChanged();
  const move = adv.moves.pop();
  if (move) shift(move[0], move[1], move[2], -move[3]);
  if (adv.tab !== "file") find();
  renderAdvanced();
  renderChangeBar();
}

Object.assign(actions, {
  "ob-tab"(id) {
    Object.assign(adv, { tab: id, search: "", found: null });
    renderAdvanced();
  },
  "ob-fold"(path, open) {
    if (open) openSet().delete(path);
    else {
      openSet().add(path);
      // Unfolding something a search narrowed shows all of it.
      adv.found?.only.delete(path);
    }
    renderAdvanced();
  },
  "ob-reveal"(path) { reveal(JSON.parse(path)); },
  "ob-more"(path) {
    adv.pages[adv.tab + path] = (adv.pages[adv.tab + path] ?? 1) + 1;
    renderAdvanced();
  },
  "ob-add"(path, keyInput) {
    const key = keyInput ? $(`#${keyInput}`).value : null;
    if (key === "") status("New key required", "error");
    else if (editAdvanced(() => state.api.add_item(bit(), path, JSON.stringify(key)))) {
      // Show the new last element.
      const { total } = JSON.parse(state.api.view(bit(), path, 0, "null"));
      adv.pages[adv.tab + path] = Math.ceil(total / PAGE_SIZE);
    }
  },
  "ob-duplicate"(path, position) {
    editAdvanced(() => state.api.duplicate_item(bit(), path, Number(position)), [adv.tab, path, Number(position) + 1, 1]);
  },
  "ob-remove"(path, position) {
    editAdvanced(() => state.api.remove_item(bit(), path, Number(position)), [adv.tab, path, Number(position), -1]);
  },
  "ob-null"(path) { editAdvanced(() => state.api.set_value(bit(), path, "null")); },
  "ob-revert"(path) { editAdvanced(() => state.api.revert_value(bit(), path)); },
  "ob-undo": undoAdvanced,
  "ob-schemas": showSchemas,
});

Object.assign(inputs, {
  "ob-value"(el) {
    const slot = cells.get(el.dataset.path);
    let value = el.type === "checkbox" ? el.checked : el.value;
    if (el.type === "number") value = el.value === "" ? null : Number(el.value);
    if (slot.type === "enum") value = { index: value, args: [] };
    editAdvanced(() => state.api.set_value(bit(), el.dataset.path, JSON.stringify(value)));
  },
  "ob-arg"(el) {
    const { value } = cells.get(el.dataset.path);
    const args = [...value.args];
    args[el.dataset.index] = el.type === "number" ? Number(el.value) : el.value;
    editAdvanced(() => state.api.set_value(bit(), el.dataset.path, JSON.stringify({ index: value.index, args })));
  },
  "file-header"() {
    const flags = Object.fromEntries($$('[data-action="file-header"][data-flag]').map((box) => [box.dataset.flag, box.checked]));
    editAdvanced(() => state.api.set_header($("#hdr-version").value, $("#hdr-hash").value, $("#hdr-date").value, JSON.stringify(flags)));
  },
  "file-date"(el) {
    editAdvanced(() => state.api.set_date(adv.info.chunks.find((c) => c.type === "date").bit, el.value));
  },
  "file-version"(el) {
    editAdvanced(() => state.api.set_version(adv.info.chunks.find((c) => c.type === "version").bit, el.value));
  },
  "file-dlc"() {
    const owned = Object.fromEntries($$('[data-action="file-dlc"]').map((box) => [box.dataset.dlc, box.checked]));
    editAdvanced(() => state.api.set_dlc(adv.info.chunks.find((c) => c.type === "dlc").bit, JSON.stringify(owned)));
  },
});

let searchTimer;
document.addEventListener("input", (event) => {
  if (event.target.id !== "ob-search") return;
  adv.search = event.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    find();
    renderTree();
  }, 250);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "k" || !(event.ctrlKey || event.metaKey) || ui.screen !== "advanced" || !$("#ob-search")) return;
  event.preventDefault();
  $("#ob-search").select();
});
