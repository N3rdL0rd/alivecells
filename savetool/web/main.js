"use strict";

/* Starts Pyodide, opens saves and routes events to the screens. */

const PY_HOME = "/home/pyodide/savetool";
const PY_FILES = {
  "py/core.py": "core.py",
  "py/js_api.py": "js_api.py",
  "py/model.py": "model.py",
  "py/browse.py": "browse.py",
  "py/hxbit/init.py": "hxbit/__init__.py",
  "py/hxbit/core.py": "hxbit/core.py",
  "py/hxbit/debug.py": "hxbit/debug.py",
  "py/hxbit/shims/init.py": "hxbit/shims/__init__.py",
  "py/hxbit/shims/deadcells.py": "hxbit/shims/deadcells.py",
};

async function fetchText(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Could not load ${path}: ${response.status}`);
  return response.text();
}

async function start() {
  const [catalog, pyodide, ...sources] = await Promise.all([
    fetchText("data/catalog.json"),
    loadPyodide({ stdout: () => {}, stderr: () => {} }),
    ...Object.keys(PY_FILES).map(fetchText),
  ]);
  state.catalog = JSON.parse(catalog);
  prepareCatalog(state.catalog);
  document.documentElement.style.setProperty("--atlas-columns", state.catalog.atlas.columns);
  pyodide.FS.mkdirTree(`${PY_HOME}/hxbit/shims`);
  Object.values(PY_FILES).forEach((target, i) => pyodide.FS.writeFile(`${PY_HOME}/${target}`, sources[i]));
  pyodide.runPython(`import sys\nsys.path.insert(0, "${PY_HOME}")`);
  state.api = pyodide.pyimport("js_api");
  state.api.set_catalog(catalog);
  $("#file-input").disabled = false;
  status("Open a save file");
}

/* The last line of a Python traceback, without the exception class. */
function errorText(error) {
  return String(error.message ?? error).trim().split("\n").at(-1).replace(/^\w+(\.\w+)*(Error|Exception): /, "");
}

function useModel(friendly) {
  state.original = friendly.model ?? {};
  state.info = friendly.info ?? null;
  state.error = friendly.error ?? null;
}

async function openFile(file) {
  if (!state.api) return;
  status(`Reading ${file.name}`);
  // Parsing blocks the page: let the message show first.
  await new Promise((resolve) => setTimeout(resolve, 30));
  const bytes = new Uint8Array(await file.arrayBuffer());
  let info;
  try {
    info = JSON.parse(state.api.load(bytes));
  } catch (error) {
    status(`${file.name}: ${errorText(error)}`, "error");
    return;
  }
  Object.assign(state, { file: { name: file.name, bytes }, edits: {}, others: {}, applied: {}, restore: false, convert: false, slot: "", history: [], stale: false });
  useModel(info.friendly);
  delete toolChoices.warp;
  ui.screen = state.error ? "advanced" : "overview";
  ui.search = "";
  $("#file-name").textContent = file.name;
  loadAdvanced(info);
  render();
  if (!info.checksum_ok) status("Checksum mismatch: file modified outside the game or damaged", "error");
}

async function openOther(purpose, file) {
  status(`Reading ${file.name}`);
  await new Promise((resolve) => setTimeout(resolve, 30));
  let result;
  try {
    result = JSON.parse(state.api.read_other(purpose, new Uint8Array(await file.arrayBuffer())));
  } catch (error) {
    result = { error: errorText(error) };
  }
  if (result.error) {
    status(`${file.name}: ${result.error}`, "error");
    return;
  }
  // Changes made from the previous file no longer describe it.
  if (purpose === "merge" && state.applied.merge) undoRecorded("merge");
  if (purpose === "backup") {
    Object.keys(state.applied).filter((n) => n.startsWith("backup-")).forEach(undoRecorded);
    state.restore = false;
  }
  state.others[purpose] = { name: file.name, ...result };
  render();
}

/* Advanced edits change what the other screens show. */
function rereadSave() {
  if (!state.stale) return;
  state.stale = false;
  useModel(JSON.parse(state.api.current_model()));
  for (const [key, value] of Object.entries(state.edits)) set(key, value);
}

function closeMenu() {
  $("#nav").classList.remove("open");
  $("#menu").setAttribute("aria-expanded", "false");
}

const plainScreen = actions.screen;
actions.screen = (id) => {
  if (id !== "advanced") rereadSave();
  plainScreen(id);
};

document.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (button) actions[button.dataset.action](button.dataset.id, button.dataset.value);
});
document.addEventListener("change", (event) => {
  const { action, id } = event.target.dataset;
  if (action === "other") {
    if (event.target.files[0]) openOther(id, event.target.files[0]);
    return;
  }
  if (!inputs[action]) return;
  inputs[action](event.target);
  // The Advanced screen reports its own result, which may be an error.
  if (!$("#editor").open && !$("#advanced").contains(event.target)) renderChangeBar();
});
document.addEventListener("input", (event) => {
  if (event.target.id !== "search") return;
  ui.search = event.target.value;
  $("#results").innerHTML = results();
});
$("#file-input").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) openFile(file);
  event.target.value = "";
});
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("drop", (event) => {
  event.preventDefault();
  const [file] = event.dataTransfer.files;
  if (file) openFile(file);
});
window.addEventListener("beforeunload", (event) => {
  if (state.file && (Object.keys(state.edits).length || state.history.length)) event.preventDefault();
});
$("#menu").addEventListener("click", () => {
  const open = $("#nav").classList.toggle("open");
  $("#menu").setAttribute("aria-expanded", String(open));
});
$("#review").addEventListener("click", () => {
  renderReview();
  $("#review-dialog").showModal();
});

start().catch((error) => {
  console.error(error);
  status(`Could not start: ${errorText(error)}`, "error");
});
