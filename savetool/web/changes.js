"use strict";

/* The list of pending changes, its review dialog and the download. */

const NUMBER_LABELS = {
  streak: "Completion streak", runs: "Runs started", deathGold: "Retrievable gold",
  deathCells: "Retrievable cells", dailyWins: "Daily runs won",
};
const RUN_LABELS = {
  gold: "gold", cells: "cells", life: "health", flasks: "flask charges", debt: "bank debt", mutationResets: "mutation resets used",
  brutality: "Brutality scrolls", tactics: "Tactics scrolls", survival: "Survival scrolls", curse: "curse kills remaining",
  kills: "kills", time: "run time in seconds", seed: "seed", malaise: "Malaise level",
};
const ACTION_LABELS = {
  "do:clearNew": "Remove all \"new\" badges",
  "do:unlockStatues": "Unlock all statue parts",
  "do:resetTutorials": "Reset tutorials",
  "do:resetLore": "Reset lore rooms",
  "do:resetRecords": "Reset speedrun records",
  "do:resetDeaths": "Reset death statistics",
  "do:fillBestiary": "Mark all monsters as killed",
  "do:restart": "Restart level",
  "do:abandon": "Abandon run",
  "do:freshStart": "Reset progress, keep collection",
};
const AWARDING = /^(item:|permanent:|bossCells|do:fillBestiary)/;

function changes() {
  const out = [];
  const { catalog, original, edits } = state;
  if (!state.file) return out;
  const pending = new Set(Object.keys(edits));
  const add = (text, keys, extra) => {
    keys.forEach((k) => pending.delete(k));
    out.push({ text, undo: () => revert(...keys), award: keys.some((k) => AWARDING.test(k)), ...extra });
  };
  const changed = (...keys) => keys.filter((k) => pending.has(k));
  const name = (id) => item(id)?.name ?? id;

  for (const [key, ids] of Object.entries(catalog.tiers)) {
    const keys = changed(...ids.map((id) => `item:${id}`));
    if (keys.length) add(`${TIERS[key]}: level ${tierLevel(key, (id) => original[`item:${id}`])} to ${tierLevel(key)}`, keys);
  }
  for (const category of catalog.categories) {
    for (const [target, verb] of [["unlocked", "Unlock"], ["locked", "Lock"], ["collector", "Send to Collector:"]]) {
      const moved = category.items.filter((id) => pending.has(`item:${id}`) && edits[`item:${id}`] === target);
      if (!moved.length) continue;
      const what = moved.length > 3 ? `${moved.length} ${category.label.toLowerCase()}` : moved.map(name).join(", ");
      add(`${verb} ${what}`, moved.map((id) => `item:${id}`));
    }
  }
  for (const key of [...pending]) {
    const id = key.slice(key.indexOf(":") + 1);
    if (key.startsWith("item:")) {
      const verb = { unlocked: "Unlock", locked: "Lock", collector: "Send to Collector:" }[edits[key]];
      add(`${verb} ${name(id)}`, [key]);
    } else if (key.startsWith("paid:")) {
      add(`${name(id)}: cells paid ${original[key]} to ${edits[key]}`, [key]);
    } else if (key.startsWith("permanent:")) {
      add(`${edits[key] ? "Grant" : "Remove"} ${name(id)}`, [key]);
    } else if (key.startsWith("forge:")) {
      add(`${FORGE[id - 1]} forge bar: ${num(original[key])} to ${num(edits[key])} cells`, [key]);
    } else if (key.startsWith("bossRush:")) {
      add(`${edits[key] ? "Unlock" : "Lock"} Boss Rush mode ${Number(id) + 1}`, [key]);
    } else if (key === "bossCells" || key === "bossActive") {
      add(`Boss cells ${key === "bossCells" ? "found" : "active"}: ${original[key]} to ${edits[key]}`, [key]);
    } else if (key === "skin" || key === "head") {
      add(`${key === "skin" ? "Outfit" : "Head"}: ${name(original[key])} to ${name(edits[key])}`, [key]);
    } else if (key in NUMBER_LABELS) {
      add(`${NUMBER_LABELS[key]}: ${num(original[key])} to ${num(edits[key])}`, [key]);
    } else if (key === "dailyDate") {
      add("Reset daily run", [key]);
    } else if (key === "run.carried") {
      const kept = new Set(edits[key]);
      add(`This run, send to Collector: ${original[key].filter((b) => !kept.has(b)).map(name).join(", ")}`, [key]);
    } else if (key.startsWith("run.")) {
      add(`This run, ${RUN_LABELS[key.slice(4)]}: ${original[key]} to ${edits[key]}`, [key]);
    } else if (key === "gear.mutations") {
      add(`This run, mutations: ${edits[key].map((m) => name(m.id)).join(", ") || "none"}`, [key]);
    } else if (key.startsWith("gear.")) {
      const slot = key.slice(5);
      const was = original[key];
      const now = edits[key];
      const describe = (gear) => {
        const extra = gear.affixes.filter((a) => !HIDDEN_AFFIXES.has(a)).length;
        return `${fullName(gear)}${extra ? ` with ${plural(extra, "affix", "affixes")}` : ""}`;
      };
      const text = !was ? `add ${describe(now)}` : !now ? `remove ${fullName(was)}`
        : was.id === now.id ? `edit ${describe(now)}` : `${fullName(was)} to ${describe(now)}`;
      add(`This run, ${slotLabel(slot)}: ${text}`, [key]);
    } else if (key === "do:warp") {
      add(`Change biome to ${biome(edits[key]).name}`, [key]);
    } else {
      add(ACTION_LABELS[key] ?? key, [key]);
    }
  }
  const flag = (text, undo) => out.push({ text, undo });
  if (state.restore) flag(`Restore run from ${state.others.backup.name}`, () => (state.restore = false));
  if (state.convert) flag(`Convert into ${state.others.convert.name}`, () => (state.convert = false));
  if (state.slot !== "") flag(`Download as user_${state.slot}.dat (slot ${Number(state.slot) + 1})`, () => (state.slot = ""));
  // Advanced edits build on each other, so only the latest can be taken back.
  state.history.forEach((text, i) => out.push({ text, undo: i === state.history.length - 1 ? () => { undoAdvanced(); rereadSave(); } : null }));
  return out;
}

function renderReview(error = "") {
  const list = changes();
  const rows = list.map((c, i) => `<div class="row"><div class="what">${esc(c.text)}</div>${c.undo ? `<button data-action="undo" data-id="${i}">Undo</button>` : ""}</div>`).join("");
  $("#review-dialog").innerHTML = `<h2>Review changes</h2>
    ${rows || `<p class="muted">No changes.</p>`}
    ${list.some((c) => c.award) ? `<div class="note warn">Unlocks and runes can trigger Steam achievements on the next level load.</div>` : ""}
    <div class="note">Close Dead Cells and disable Steam Cloud before replacing the save. The original downloads as a backup.</div>
    ${error ? `<div class="note error" role="alert">${esc(error)}</div>` : ""}
    <div class="bar"><button data-action="close">Cancel</button><button class="primary" data-action="download" ${rows ? "" : "disabled"}>Download save</button></div>`;
}

function saveFile(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function download() {
  let bytes;
  try {
    const result = state.api.serialise(JSON.stringify(state.edits), JSON.stringify({ restoreRun: state.restore, convert: state.convert }));
    // Pyodide hands `bytes` back as a proxy.
    bytes = result.toJs();
    result.destroy();
  } catch (error) {
    renderReview(errorText(error));
    return;
  }
  saveFile(state.file.bytes, `${state.file.name}.bak`);
  saveFile(bytes, state.slot === "" ? state.file.name : `user_${state.slot}.dat`);
  $("#review-dialog").close();
  status("Save downloaded", "ok");
}

Object.assign(actions, {
  undo(id) { changes()[Number(id)].undo(); render(); renderReview(); },
  close() { $("#review-dialog").close(); },
  download,
});
