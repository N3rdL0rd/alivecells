"use strict";

/* Shared state. The screens edit a flat model of the save (see py/model.py):
   `original` is what the file holds, `edits` the keys that differ from it. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n) => Number(n).toLocaleString("en-US");
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

const state = {
  api: null,
  catalog: null,
  file: null, // { name, bytes } of the open save
  original: {},
  edits: {},
  info: null,
  error: null, // why the screens cannot show this save
  history: [], // edits made on the Advanced screen, described
  stale: false, // `original` predates the latest Advanced edit
  others: {}, // second saves picked on Save tools, by purpose
  applied: {}, // what each copy from another save set, to take it back
  restore: false, // replace the run with the backup's
  convert: false, // write into the other platform's save
  slot: "", // download under another slot's name
};
const ui = { screen: "overview", category: "melee", search: "", filter: "all" };
const screens = {}; // name -> () => HTML
const actions = {}; // data-action of a button -> (id, value)
const inputs = {}; // data-action of a form control -> (element)

/* Icons live in one atlas, addressed by cell. */
function gi(index, size = "icon") {
  if (index === undefined || index === null) return "";
  const { columns } = state.catalog.atlas;
  return `<i class="gi ${size}" style="--c:${index % columns};--r:${Math.floor(index / columns)}" aria-hidden="true"></i>`;
}
const pix = (key) => gi(state.catalog.ui[key], "ic");
const item = (id) => state.catalog.items[id];

/* Model access. */

const get = (key) => (key in state.edits ? state.edits[key] : state.original[key]);

/* Comparable form of a model value: the order of an item's affixes carries no meaning. */
function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort()
      .map((k) => `${k}:${canon(k === "affixes" ? [...value[k]].sort() : value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function set(key, value) {
  const unchanged = key.startsWith("do:") ? !value : canon(value) === canon(state.original[key]);
  if (unchanged) delete state.edits[key];
  else state.edits[key] = value;
}

const revert = (...keys) => keys.forEach((key) => delete state.edits[key]);

const hasRun = () => !!state.info?.run;
const itemState = (id) => get(`item:${id}`) ?? "free";
const owns = (id) => ["unlocked", "free"].includes(itemState(id));
const dlcOwned = (id) => !item(id).dlc || state.info.dlc.includes(item(id).dlc);
const category = (key = ui.category) => state.catalog.categories.find((c) => c.key === key);

/* Markup helpers. */

function seg(action, id, options, current) {
  return `<span class="seg" role="group">${options.map(([value, label]) =>
    `<button data-action="${action}" data-id="${esc(id)}" data-value="${value}" data-state="${value}" aria-pressed="${value == current}">${label}</button>`)
    .join("")}</span>`;
}

const checkbox = (action, id, on, label, disabled = false) =>
  `<input type="checkbox" data-action="${action}" data-id="${esc(id)}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""} aria-label="${esc(label)}">`;

const toggle = (action, id, pressed, label = "Add to changes", disabled = false) =>
  `<button data-action="${action}" data-id="${esc(id)}" aria-pressed="${pressed}" ${disabled ? "disabled" : ""}>${pressed ? "Undo" : label}</button>`;

const row = (iconIndex, title, detail, control) =>
  `<div class="row">${gi(iconIndex)}<div class="what"><p>${title}</p>${detail ? `<p class="desc">${detail}</p>` : ""}</div>${control}</div>`;

const quick = (entries) => `<div class="bar">${entries.map(([id, label, iconKey]) =>
  `<button data-action="quick" data-id="${id}">${pix(iconKey)}${label}</button>`).join("")}</div>`;

/* Page. */

const SCREENS = [
  ["overview", "Overview"],
  ["collection", "Collection"],
  ["upgrades", "Upgrades"],
  ["runes", "Runes and cells"],
  ["loadout", "Loadout"],
  ["run", "Current run"],
  ["story", "Story and stats"],
  ["tools", "Save tools"],
  ["advanced", "Advanced"],
];

function status(text, cls = "") {
  const bar = $("#status");
  bar.textContent = text;
  bar.className = cls;
}

function renderChangeBar() {
  const count = changes().length;
  status(count ? `${plural(count, "unsaved change")}` : "No changes");
  $("#review").disabled = !count;
}

function render() {
  if (!state.file) return;
  $("#nav").hidden = false;
  $("#menu").hidden = false;
  $("#nav").innerHTML = SCREENS.map(([id, label]) =>
    `<button data-action="screen" data-id="${id}" ${id === ui.screen ? 'aria-current="page"' : ""}>${label}</button>`).join("");
  const advanced = ui.screen === "advanced";
  const main = $("main");
  const scroll = main.scrollTop;
  const screen = $("#screen");
  $("#advanced").hidden = !advanced;
  screen.hidden = advanced;
  if (advanced) {
    screen.innerHTML = "";
    renderAdvanced();
  }
  else if (state.error) screen.innerHTML = `<h2>Editable on the Advanced screen only</h2><p>${esc(state.error)}</p>`;
  else screen.innerHTML = screens[ui.screen]();
  main.scrollTop = scroll;
  renderChangeBar();
}
