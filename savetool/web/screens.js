"use strict";

/* Every screen except the loadout (loadout.js) and Advanced (advanced.js). */

const STATE_LABELS = { locked: "Locked", collector: "At Collector", unlocked: "Unlocked" };
const TIERS = { flask: "Health flask", money: "Gold reserves", recycling: "Recycling" };
const FORGE = ["+ gear", "++ gear", "S gear"];
const RUN_PARTS = [["collection", "Collection", "all"], ["upgrades", "Upgrades", "forge"],
  ["runes", "Runes and boss cells", "rune"], ["run", "Current run", "time"]];

/* Choices on the Save tools screen; the changes they make are in `state.applied`. */
const toolChoices = { part: "collection" };

const option = (id, extra = {}) => ({ value: id, name: item(id).name, icon: item(id).icon, desc: item(id).desc, ...extra });
const biome = (level) => state.catalog.levels.find((l) => l.id === level) ?? { id: level, name: level };
const number = (action, id, value, label, { icon, max, min = 0 } = {}) =>
  `<label><span>${icon ? pix(icon) : ""}${label}</span><input type="number" inputmode="numeric" min="${min}" ${max === undefined ? "" : `max="${max}"`} value="${value}" data-action="${action}" data-id="${esc(id)}"></label>`;
const clampNumber = (el) => {
  const value = Math.round(Number(el.value) || 0);
  return Math.min(el.max === "" ? Number.MAX_SAFE_INTEGER : Number(el.max), Math.max(Number(el.min), value));
};

/* Bulk edits shared by several screens. */

function collectionIds() {
  return state.catalog.categories.flatMap((c) => c.items).filter((id) => `item:${id}` in state.original && dlcOwned(id));
}

const tierLevel = (key, value = (id) => itemState(id)) => state.catalog.tiers[key].filter((id) => value(id) === "unlocked").length;

/* Unlocking sets the state; taking it back restores what the file had. */
function setUnlocked(id, on) {
  const was = state.original[`item:${id}`];
  set(`item:${id}`, on ? "unlocked" : was === "unlocked" ? "locked" : was);
}

function setTier(key, level) {
  state.catalog.tiers[key].forEach((id, i) => setUnlocked(id, i < level));
}

const unlockOn = (id) => (id === "TrainingUnlock" ? get("permanent:TrainingUnlock") : itemState(id) === "unlocked");
const setUnlock = (id, on) => (id === "TrainingUnlock" ? set("permanent:TrainingUnlock", on) : setUnlocked(id, on));

function setBossCells(count) {
  set("bossCells", count);
  set("bossActive", Math.min(get("bossActive"), count));
}

const QUICK = {
  unlockAll: () => collectionIds().forEach((id) => set(`item:${id}`, "unlocked")),
  finishCollector: () => collectionIds().forEach((id) => itemState(id) === "collector" && set(`item:${id}`, "unlocked")),
  maxUpgrades() {
    for (const key of Object.keys(state.catalog.tiers)) setTier(key, state.catalog.tiers[key].length);
    state.catalog.unlocks.forEach((id) => dlcOwned(id) && setUnlock(id, true));
    state.catalog.forge.costs.forEach((cost, i) => set(`forge:${i + 1}`, cost));
  },
  allRunes() {
    state.catalog.runes.forEach((id) => dlcOwned(id) && set(`permanent:${id}`, true));
    setBossCells(5);
  },
  clearNew: () => set("do:clearNew", state.info.newBadges > 0),
  everything() {
    QUICK.unlockAll();
    QUICK.maxUpgrades();
    QUICK.allRunes();
  },
  heal: () => set("run.life", state.info.run.maxLife),
  refill: () => set("run.flasks", Math.max(state.original["run.flasks"], tierLevel("flask"))),
  uncurse: () => set("run.curse", 0),
  cure: () => set("run.malaise", 0),
  payDebt: () => set("run.debt", 0),
  resetTimer: () => set("run.time", 0),
};

/* Screens */

screens.overview = () => {
  const { catalog, info } = state;
  const rows = catalog.categories.map((c) => {
    const have = c.items.filter(owns).length;
    return `<tr><td><button data-action="open-category" data-id="${c.key}">${gi(item(c.items[0]).icon, "ic")}${c.label}</button></td>
      <td><progress max="${c.items.length}" value="${have}"></progress></td><td class="num">${have} of ${c.items.length}</td></tr>`;
  });
  const look = (key, label, ids, extra = []) => {
    const current = get(key);
    const options = [...ids.filter((id) => owns(id) || id === current).map((id) => option(id)), ...extra];
    if (!options.some((o) => o.value === current)) options.unshift({ value: current, name: item(current)?.name ?? current });
    return `<div>${label}${picker(key, label, options, current, (id) => { set(key, id); render(); })}</div>`;
  };
  const hidden = catalog.hiddenOutfits.map((id) => option(id, { group: "Unused in the game" }));
  const runes = catalog.runes.filter((id) => get(`permanent:${id}`)).length;
  return `<h2>Overview</h2>
    <p class="muted">${plural(info.runs, "run")}, ${pix("cells")}${num(info.cellsEarned)} cells and ${pix("gold")}${num(info.goldEarned)} gold earned.
    ${pix("rune")}${runes} of ${catalog.runes.length} runes. ${pix("bossCell")}${get("bossCells")} of 5 boss cells.</p>
    <h3>Bulk actions</h3>
    ${quick([["unlockAll", "Unlock all items", "all"], ["finishCollector", "Unlock items at Collector", "cells"],
      ["maxUpgrades", "Max all upgrades", "forge"], ["allRunes", "Unlock all runes and boss cells", "rune"],
      ["clearNew", "Remove \"new\" badges", "star"], ["everything", "Unlock everything", "legendary"]])}
    <h3>Appearance</h3>
    <div class="fields">
      ${look("skin", "Outfit", category("outfits").items, hidden)}
      ${look("head", "Head", category("heads").items)}
    </div>
    <h3>Collection</h3>
    <table><tbody>${rows.join("")}</tbody></table>`;
};

function shownItems() {
  const query = ui.search.trim().toLowerCase();
  return category().items.filter((id) => (!query || item(id).name.toLowerCase().includes(query))
    && (ui.filter === "all" || (ui.filter === "unlocked" ? owns(id) : itemState(id) === ui.filter)));
}

function results() {
  const ids = shownItems();
  if (!ids.length) return `<p class="muted">No matches.</p>`;
  return ids.map((id) => {
    const def = item(id);
    const current = itemState(id);
    const facts = def.cost ? `${def.cost} cells` : "";
    const dlc = def.dlc ? `<span class="tag">${esc(state.catalog.dlc[def.dlc]?.name ?? def.dlc)}${dlcOwned(id) ? "" : " (DLC not owned)"}</span>` : "";
    const control = current === "free" ? `<span class="muted">Always owned</span>` : seg("state", id, Object.entries(STATE_LABELS), current);
    const paid = current === "collector" && def.cost
      ? `<label class="paid">Cells paid <input type="number" min="0" max="${def.cost - 1}" value="${get(`paid:${id}`)}" data-action="model" data-id="paid:${id}"></label>` : "";
    return `<div class="row">${gi(def.icon)}<div class="what"><p>${esc(def.name)}${dlc}</p><p class="desc">${esc([facts, def.desc].filter(Boolean).join(". "))}</p></div>${paid}${control}</div>`;
  }).join("");
}

screens.collection = () => {
  const current = category();
  const tabs = state.catalog.categories.map((c) =>
    `<button data-action="category" data-id="${c.key}" aria-pressed="${c.key === ui.category}">${gi(item(c.items[0]).icon, "ic")}${c.label}</button>`).join("");
  const filters = [["all", "All states"], ...Object.entries(STATE_LABELS)].map(([value, name]) => ({ value, name }));
  return `<h2>Collection</h2>
    <div class="tabs">${tabs}</div>
    <div class="bar">
      <input class="grow" type="search" id="search" placeholder="Search by name" value="${esc(ui.search)}" aria-label="Search by name">
      ${picker("filter", "Filter by state", filters, ui.filter, (value) => { ui.filter = value; render(); })}
    </div>
    <div class="bar">
      <span class="grow">${current.items.filter(owns).length} of ${current.items.length} ${current.label.toLowerCase()} unlocked</span>
      <button data-action="bulk" data-id="unlocked">Unlock all shown</button>
      <button data-action="bulk" data-id="collector">Send all shown to Collector</button>
      <button data-action="bulk" data-id="locked">Lock all shown</button>
    </div>
    <div id="results">${results()}</div>`;
};

screens.upgrades = () => {
  const { catalog } = state;
  const tierRows = Object.entries(catalog.tiers).map(([key, ids]) => {
    const level = tierLevel(key);
    const effect = key === "money" ? `${num(level ? item(ids[level - 1]).money : 0)} gold kept on death`
      : key === "flask" ? plural(level, "charge") : `Level ${level} of ${ids.length}`;
    const options = Array.from({ length: ids.length + 1 }, (_, i) => [i, i]);
    return row(item(ids[0]).icon, TIERS[key], effect, seg("tier", key, options, level));
  });
  const unlockRows = catalog.unlocks.map((id) =>
    row(item(id).icon, esc(item(id).name), esc(item(id).desc), checkbox("unlock", id, unlockOn(id), item(id).name)));
  const caps = catalog.forge.caps[get("bossActive")];
  const bars = FORGE.map((label, i) => {
    const cost = catalog.forge.costs[i];
    const percent = Math.round((get(`forge:${i + 1}`) / cost) * 100);
    return row(catalog.ui.forge, label, `${percent}% of ${num(cost)} cells. Capped at ${caps[i] * 100}% on the active difficulty.`,
      `<input type="range" min="0" max="100" step="1" value="${percent}" data-action="forge" data-id="${i + 1}" aria-label="${label} forge bar">`);
  });
  return `<h2>Upgrades</h2>
    ${quick([["maxUpgrades", "Max all upgrades", "forge"]])}
    ${tierRows.join("")}<h3>Unlocks</h3>${unlockRows.join("")}<h3>Legendary Forge</h3>${bars.join("")}`;
};

screens.runes = () => {
  const { catalog } = state;
  const rows = catalog.runes.map((id) =>
    row(item(id).icon, esc(item(id).name), esc(item(id).desc), checkbox("rune", id, get(`permanent:${id}`), item(id).name)));
  const count = (max) => Array.from({ length: max + 1 }, (_, i) => [i, i]);
  return `<h2>Runes and cells</h2>
    ${quick([["allRunes", "Unlock all runes and boss cells", "rune"]])}
    ${rows.join("")}
    <h3>Boss cells</h3>
    ${row(catalog.ui.bossCell, "Boss cells found", "", seg("cells-owned", "owned", count(5), get("bossCells")))}
    ${row(catalog.ui.bossCell, "Active boss cells", "", seg("cells-active", "active", count(get("bossCells")), get("bossActive")))}`;
};

/* What a queued save tool does to the run, or null if the run is left alone. */
function runNotice() {
  if (get("do:abandon") || get("do:freshStart")) return "A pending change on Save tools removes this run.";
  if (state.restore) return "A pending restore replaces this run.";
  if (state.convert) return "A pending platform conversion removes this run.";
  return null;
}

screens.run = () => {
  if (!hasRun()) return `<h2>Current run</h2><p>No run in progress.</p>`;
  const notice = runNotice();
  if (notice) return `<h2>Current run</h2><p>${esc(notice)}</p>`;
  const { info } = state;
  const field = (key, label, icon, options) => number("model", `run.${key}`, get(`run.${key}`), label, { icon, ...options });
  const carried = get("run.carried").map((id) => row(item(id)?.icon, esc(item(id)?.name ?? id), "",
    `<button data-action="hand-in" data-id="${esc(id)}" ${`item:${id}` in state.original ? "" : "disabled"}>Send to Collector</button>`)).join("");
  return `<h2>Current run</h2>
    <p class="muted">Run ${info.run.number}, ${esc(biome(get("do:warp") ?? info.run.level).name)}, ${(get("run.time") / 60).toFixed(1)} minutes in.</p>
    ${quick([["heal", "Restore health", "life"], ["refill", "Refill flasks", "flasks"], ["uncurse", "Remove active curse", "curse"],
      ["cure", "Remove Malaise", "malaise"], ["payDebt", "Remove bank debt", "debt"], ["resetTimer", "Reset run timer", "time"]])}
    <h3>Resources</h3>
    <div class="fields">
      ${field("gold", "Gold", "gold")}${field("cells", "Cells", "cells")}${field("life", `Health (of ${num(info.run.maxLife)})`, "life", { min: 1, max: info.run.maxLife })}
      ${field("flasks", "Flask charges", "flasks", { max: 9 })}${field("debt", "Bank debt", "debt")}${field("mutationResets", "Mutation resets used", "star")}
    </div>
    <h3>Scrolls</h3>
    <div class="fields">${field("brutality", "Brutality", "brutality", { max: 99 })}${field("tactics", "Tactics", "tactics", { max: 99 })}${field("survival", "Survival", "survival", { max: 99 })}</div>
    <h3>Run state</h3>
    <div class="fields">
      ${field("curse", "Curse: kills remaining", "curse")}${field("kills", "Kills", "kills")}${field("time", "Run time in seconds", "time")}
      ${field("seed", "Seed", "lore")}
      <div>${pix("malaise")}Malaise level ${get("run.malaise")}</div>
    </div>
    <h3>Carried blueprints</h3>
    ${carried || `<p class="muted">None.</p>`}`;
};

screens.story = () => {
  const { catalog, info, original } = state;
  const flag = (key, title, detail, icon, disabled = false) =>
    row(catalog.ui[icon], title, detail, checkbox("flag", key, get(key), title, disabled));
  const modes = "bossRush:0" in original
    ? [0, 1, 2, 3, 4].map((i) => row(catalog.ui.boss, `Boss Rush mode ${i + 1}`, "",
      checkbox("flag", `bossRush:${i}`, get(`bossRush:${i}`), `Boss Rush mode ${i + 1}`))).join("")
      + flag("do:unlockStatues", "Unlock all statue parts", `${info.statues[0]} of ${info.statues[1]} unlocked`, "boss", info.statues[0] === info.statues[1])
    : `<p class="muted">No Boss Rush data.</p>`;
  const rewards = catalog.dailyRewards.map((r) => `${gi(item(r.item).icon, "ic")}${esc(item(r.item).name)} at ${r.wins}`).join(", ");
  const field = (key, label, icon) => number("model", key, get(key), label, { icon });
  return `<h2>Story and stats</h2>
    <h3>Story</h3>
    ${flag("do:resetTutorials", "Reset tutorials", `${plural(info.tutorials, "tutorial")} seen`, "tutorial", !info.tutorials)}
    ${flag("do:resetLore", "Reset lore rooms", `${plural(info.loreRooms, "room")} visited`, "lore", !info.loreRooms)}
    <h3>Daily run</h3>
    <div class="fields">${field("dailyWins", "Daily runs won", "star")}</div>
    <p class="muted">Rewards: ${rewards}. Last win: ${esc(original.dailyDate || "none")}.</p>
    ${row(catalog.ui.time, "Reset daily run", "Removes the last win date.",
      checkbox("replay-daily", "daily", "dailyDate" in state.edits, "Reset daily run", !original.dailyDate))}
    <h3>Boss Rush</h3>${modes}
    <h3>Retrievable from last death</h3>
    <div class="fields">${field("deathGold", "Gold", "gold")}${field("deathCells", "Cells", "cells")}</div>
    <h3>Records</h3>
    <p class="muted">${plural(info.kills, "kill")}, ${plural(info.monsters, "monster type")}, ${plural(info.deaths, "environmental death")}.</p>
    <div class="fields">${field("runs", "Runs started", "kills")}${field("streak", "Completion streak", "legendary")}</div>
    ${flag("do:resetRecords", "Reset speedrun records", "Best times per level and per run.", "time")}
    ${flag("do:resetDeaths", "Reset death statistics", "Trap, fall, Malaise and self-inflicted death counters.", "kills")}
    ${flag("do:fillBestiary", "Mark all monsters as killed", info.canFillBestiary ? "Can award achievements." : "Requires at least one recorded kill.",
      "bestiary", !info.canFillBestiary)}`;
};

/* Save tools */

function warpTargets() {
  const seen = new Set(state.info.biomes);
  return state.catalog.levels.filter((l) => l.warpable && seen.has(l.id) && l.id !== state.info.run.level
    && (!l.dlc || state.info.dlc.includes(l.dlc)));
}

function exportText() {
  return state.catalog.categories.map((c) => `${c.label}: ${c.items.filter(owns).map((id) => item(id).name).join(", ")}`).join("\n");
}

screens.tools = () => {
  const { info } = state;
  const line = (title, detail, control) => row(null, title, detail, control);
  // Each platform's run data is unreadable by the other.
  const backupInfo = state.others.backup?.info;
  const foreignRun = toolChoices.part === "run" && !!backupInfo && backupInfo.platform !== info.platform;
  const file = (purpose, label) => {
    const other = state.others[purpose];
    return `<label class="file-button">${other ? esc(other.name) : label}<input type="file" accept=".dat" data-action="other" data-id="${purpose}" aria-label="${label}"></label>`;
  };
  const gone = get("do:abandon") || get("do:freshStart");
  const run = info.run;
  let fix = `<p class="muted">No run in progress.</p>`;
  if (run) {
    const targets = warpTargets();
    const warp = get("do:warp") ?? toolChoices.warp ?? targets[0]?.id;
    const picked = picker("warp", "Biome", targets.map((l) => ({ value: l.id, name: l.name, icon: l.icon })), warp, (id) => {
      toolChoices.warp = id;
      if (get("do:warp")) set("do:warp", id);
      render();
    });
    const blocked = gone || state.restore || state.convert;
    fix = line("Restart level", run.live ? "Reloads the level from its entry checkpoint, with the gear held at entry. For stuck or crashing runs."
      : "The run already resumes at the start of the level.",
      toggle("flag-button", "do:restart", get("do:restart"), "Add to changes", blocked || !run.live || !run.checkpoint))
      + line("Change biome", "Resumes the run in another visited biome.",
        `${picked}${toggle("warp", "do:warp", !!get("do:warp"), "Add to changes", blocked || !run.checkpoint || !targets.length)}`)
      + line("Abandon run", "Removes the run. Gold is retained as on death. Unlocks are kept.",
        toggle("abandon", "do:abandon", get("do:abandon"), "Add to changes", state.restore || state.convert));
  }
  const parts = RUN_PARTS.map(([value, name, icon]) => ({ value, name, icon: state.catalog.ui[icon] }));
  const part = picker("part", "Part", parts, toolChoices.part, (value) => { toolChoices.part = value; render(); });
  const slots = [{ value: "", name: "Current slot" }, ...[0, 1, 2, 3, 4, 5, 6].map((n) => ({ value: `${n}`, name: `Slot ${n + 1} (user_${n}.dat)` }))];
  return `<h2>Save tools</h2>
    <h3>Run repair</h3>${fix}
    <h3>Transfer</h3>
    ${line("Merge save", "Adds the unlocks from a second save.",
      `${file("merge", "Choose save")}${toggle("apply", "merge", !!state.applied.merge, "Add to changes", !state.others.merge)}`)}
    ${line("Restore from backup", `Restores one part from an older save.${foreignRun ? " A run cannot move between PC and mobile." : ""}`,
      `${file("backup", "Choose backup")}${part}${toggle("apply", "backup",
        toolChoices.part === "run" ? state.restore : !!state.applied[`backup-${toolChoices.part}`], "Add to changes",
        !backupInfo || foreignRun || (toolChoices.part === "run" && !backupInfo.run))}`)}
    ${line("Change save slot", "Sets the slot of the downloaded file.",
      picker("slot", "Save slot", slots, state.slot, (value) => { state.slot = value; render(); }))}
    ${line("Convert platform", "Transfers progress into a save from the target platform. The current run is not transferred.",
      `${file("convert", "Choose target save")}${toggle("convert", "convert", state.convert, "Add to changes", !state.others.convert)}`)}
    ${line("Reset progress, keep collection", "Resets statistics, story and the current run. Keeps unlocks, runes and upgrades.",
      toggle("fresh-start", "do:freshStart", get("do:freshStart"), "Add to changes", state.restore || state.convert))}
    <details><summary>Export collection list</summary><textarea rows="10" readonly>${esc(exportText())}</textarea></details>`;
};

/* Copying progress from another save: each use records what it set, so it can be taken back. */

function recordEdits(name, apply) {
  const before = { ...state.edits };
  apply();
  const keys = new Set([...Object.keys(before), ...Object.keys(state.edits)]);
  state.applied[name] = [...keys].filter((k) => canon(before[k]) !== canon(state.edits[k])).map((k) => [k, before[k]]);
}

function undoRecorded(name) {
  for (const [key, value] of state.applied[name]) {
    if (value === undefined) revert(key);
    else set(key, value);
  }
  delete state.applied[name];
}

const RANK = { locked: 0, collector: 1, unlocked: 2 };

function mergeSave(other) {
  const theirs = other.model;
  for (const key of Object.keys(state.original)) {
    if (!(key in theirs)) continue;
    const mine = get(key);
    const value = theirs[key];
    if (key.startsWith("item:")) {
      if (RANK[value] > RANK[mine]) set(key, value);
    } else if (key.startsWith("paid:") || key.startsWith("forge:") || ["bossCells", "dailyWins"].includes(key)) {
      if (value > mine) set(key, value);
    } else if ((key.startsWith("permanent:") || key.startsWith("bossRush:")) && value) {
      set(key, true);
    }
  }
}

/* Model keys making up one part of a save. */
function partKeys(part) {
  const tiers = new Set(Object.values(state.catalog.tiers).flat().concat(state.catalog.unlocks));
  const isUpgrade = (key) => key.startsWith("forge:") || key === "permanent:TrainingUnlock"
    || ((key.startsWith("item:") || key.startsWith("paid:")) && tiers.has(key.slice(5)));
  const belongs = {
    upgrades: isUpgrade,
    runes: (key) => (key.startsWith("permanent:") && !isUpgrade(key)) || key === "bossCells" || key === "bossActive",
    collection: (key) => ((key.startsWith("item:") || key.startsWith("paid:")) && !isUpgrade(key)) || key === "skin" || key === "head",
  }[part];
  return Object.keys(state.original).filter(belongs);
}

function restorePart(other, part) {
  for (const key of partKeys(part)) if (key in other.model) set(key, other.model[key]);
}

function dropRunEdits() {
  revert(...Object.keys(state.edits).filter((k) => k.startsWith("run.") || k.startsWith("gear.")), "do:restart", "do:warp");
}

/* Wiring */

Object.assign(actions, {
  screen(id) { ui.screen = id; closeMenu(); render(); $("main").scrollTop = 0; },
  "open-category"(id) { ui.category = id; actions.screen("collection"); },
  category(id) { ui.category = id; ui.search = ""; render(); },
  state(id, value) { set(`item:${id}`, value); render(); },
  bulk(value) {
    for (const id of shownItems()) if (`item:${id}` in state.original && dlcOwned(id)) set(`item:${id}`, value);
    render();
  },
  quick(id) { QUICK[id](); render(); },
  tier(id, value) { setTier(id, Number(value)); render(); },
  "cells-owned"(_, value) { setBossCells(Number(value)); render(); },
  "cells-active"(_, value) { set("bossActive", Number(value)); render(); },
  "hand-in"(id) {
    set("run.carried", get("run.carried").filter((other) => other !== id));
    if (itemState(id) === "locked") set(`item:${id}`, "collector");
    render();
  },
  "flag-button"(id) { set(id, !get(id)); render(); },
  warp() {
    set("do:warp", get("do:warp") ? undefined : toolChoices.warp ?? warpTargets()[0].id);
    render();
  },
  abandon() {
    const on = !get("do:abandon");
    if (on) dropRunEdits();
    set("do:abandon", on);
    render();
  },
  "fresh-start"() {
    const on = !get("do:freshStart");
    if (on) dropRunEdits();
    set("do:freshStart", on);
    render();
  },
  convert() {
    state.convert = !state.convert;
    if (state.convert) {
      dropRunEdits();
      revert("do:abandon");
      state.restore = false;
    }
    render();
  },
  apply(purpose) {
    const other = state.others[purpose];
    if (purpose === "merge") {
      if (state.applied.merge) undoRecorded("merge");
      else recordEdits("merge", () => mergeSave(other));
    } else if (toolChoices.part === "run") {
      state.restore = !state.restore;
      if (state.restore) {
        dropRunEdits();
        revert("do:abandon", "do:freshStart");
        state.convert = false;
      }
    } else {
      const name = `backup-${toolChoices.part}`;
      if (state.applied[name]) undoRecorded(name);
      else recordEdits(name, () => restorePart(other, toolChoices.part));
    }
    render();
  },
});

Object.assign(inputs, {
  model(el) {
    set(el.dataset.id, clampNumber(el));
    el.value = get(el.dataset.id);
  },
  unlock(el) { setUnlock(el.dataset.id, el.checked); },
  rune(el) { set(`permanent:${el.dataset.id}`, el.checked); },
  flag(el) { set(el.dataset.id, el.checked); },
  "replay-daily"(el) { set("dailyDate", el.checked ? "" : state.original.dailyDate); },
  forge(el) {
    const level = Number(el.dataset.id);
    set(`forge:${level}`, Math.round((state.catalog.forge.costs[level - 1] * el.value) / 100));
    render();
  },
});
