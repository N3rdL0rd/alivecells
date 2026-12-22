"use strict";

/* Loadout screen and item editor. Affix eligibility mirrors tool.InventItem.canReceiveAffix. */

const WEAPON_GROUPS = ["Melee", "Ranged", "Shield"];
const SKILL_GROUPS = ["DeployedTrap", "Grenade", "SideKick", "Power"];
const SLOT_LABELS = { w1: "Weapon 1", w2: "Weapon 2", backpack: "Backpack", s1: "Skill 1", s2: "Skill 2", amulet: "Amulet", aspect: "Aspect" };
const TAG_NEEDS = {
  HeavyWeapon: "a heavy weapon", Shield: "a shield", Ranged: "a ranged item", HasBullets: "an item that shoots",
  LimitedAmmo: "limited ammo", VeryFewAmmo: "very little ammo", Deployable: "a deployable trap", NoDamage: "a skill that deals no damage",
  Ice: "a freezing item", Stun: "a stunning item", Bleed: "a bleeding item", Explosive: "an explosive item",
  NeedPower: "a powered trap", HasDuration: "an effect with a duration", TransformOnUse: "an item that transforms",
};
const STATS = [["BrutalityUp", "Brutality"], ["TacticUp", "Tactics"], ["SurvivalUp", "Survival"], ["ColorlessUp", "Colorless"]];
// Bookkeeping the game manages itself; kept on the item but never offered.
const HIDDEN_AFFIXES = new Set(["StartItem", "Equipped", "CantBeSold", "InfectedFood", "CleanFood", "CursedFood", "BlueprintOnPick",
  "CantPutInBackpack", "Rerolled", "ForgeRefined", "ShopRerolled", "GenericCounter", "Legendary", "QualityUp", ...STATS.map(([id]) => id)]);

const editor = { slot: null, item: null, tab: "fits", search: "", anything: false, hidden: false };

/* The catalog leaves out empty fields; fill them in once. */
function prepareCatalog(catalog) {
  for (const [id, def] of Object.entries(catalog.items)) Object.assign(def, { id, tags: def.tags ?? [], legend: def.legend ?? [] });
  for (const [id, affix] of Object.entries(catalog.affixes)) {
    for (const key of ["need", "forbidTags", "forbid", "forbidItems", "bonusItems"]) affix[key] ??= [];
    Object.assign(affix, { id, desc: affix.desc ?? "" });
  }
}

const definition = (id) => item(id) ?? { id, name: id, desc: "", tags: [], legend: [], group: "" };
const affixInfo = (id) => state.catalog.affixes[id];

function kindOf(def) {
  if (WEAPON_GROUPS.includes(def.group)) return "weapon";
  if (SKILL_GROUPS.includes(def.group)) return "skill";
  return { Talisman: "amulet", Perk: "mutation", Aspect: "aspect" }[def.group];
}

const slotKind = (slot) => ({ w1: "weapon", w2: "weapon", backpack: "weapon", s1: "skill", s2: "skill", amulet: "amulet", aspect: "aspect" }[slot] ?? "mutation");
const slotLabel = (slot) => SLOT_LABELS[slot] ?? `Mutation ${slot.slice(1)}`;

function slotNames() {
  const mutations = Math.max(3, get("gear.mutations").length);
  return ["w1", "w2", "backpack", "s1", "s2", "amulet", ...Array.from({ length: mutations }, (_, i) => `m${i + 1}`), "aspect"];
}

/* The gear in every slot, empty ones left out. */
function loadout(read = get) {
  const gear = {};
  for (const slot of Object.keys(SLOT_LABELS)) if (read(`gear.${slot}`)) gear[slot] = read(`gear.${slot}`);
  read("gear.mutations").forEach((mutation, i) => (gear[`m${i + 1}`] = mutation));
  return gear;
}

function setSlot(slot, gear) {
  if (slotKind(slot) !== "mutation") return set(`gear.${slot}`, gear);
  const list = [...get("gear.mutations")];
  const at = Number(slot.slice(1)) - 1;
  if (gear) list[Math.min(at, list.length)] = gear;
  else list.splice(at, 1);
  set("gear.mutations", list);
}

function choicesFor(kind) {
  const ids = kind === "weapon" ? ["melee", "ranged", "shields"].flatMap((k) => category(k).items)
    : kind === "amulet" ? state.catalog.amulets
    : category({ skill: "skills", mutation: "mutations", aspect: "aspects" }[kind]).items;
  return ids.map(definition);
}

const takesAffixes = (def) => ["weapon", "skill", "amulet"].includes(kindOf(def)) && !def.tags.includes("NoAffix");

const quality = (gear) => (gear.affixes.includes("Legendary") ? "L" : Math.min(3, gear.affixes.filter((a) => a === "QualityUp").length));

const roman = (n) => ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"][n] ?? String(n);

function fullName(gear) {
  const def = definition(gear.id);
  if (!takesAffixes(def) || kindOf(def) === "amulet") return def.name;
  const suffix = { 0: "", 1: "+", 2: "++", 3: "S", L: "L" }[quality(gear)];
  return `${def.name} ${roman(gear.level)}${suffix}`;
}

/* Why `affix` cannot go on this item next to the affixes it already has, or null if it can. */
function blocked(def, affixes, affix) {
  if (!takesAffixes(def)) return "This item cannot have affixes";
  const others = affixes.filter((id) => id !== affix.id);
  const clash = others.find((id) => affix.forbid.includes(id) || affixInfo(id)?.forbid.includes(affix.id));
  if (clash) return `Cannot be combined with "${affixInfo(clash)?.desc || clash}"`;
  if (affix.bonusItems.includes(def.id)) return null;
  const kind = kindOf(def);
  const allowed = { 0: ["weapon"], 1: ["skill"], 2: ["weapon", "skill"], 3: ["amulet"] }[affix.restriction];
  if (allowed && !allowed.includes(kind)) return `Only for ${allowed.map((k) => `${k}s`).join(" and ")}`;
  if (affix.forbidItems.includes(def.id) || affix.forbidTags.some((t) => def.tags.includes(t))) return "Not available on this item";
  const missing = affix.need.find((t) => !def.tags.includes(t));
  if (missing) return `Requires ${TAG_NEEDS[missing] ?? missing}`;
  if (affix.damage && others.filter((id) => affixInfo(id)?.damage).length >= 2) return "Maximum of 2 damage bonuses";
  return null;
}

/* Screen */

screens.loadout = () => {
  if (!hasRun()) return `<h2>Loadout</h2><p>No run in progress.</p>`;
  const notice = runNotice();
  if (notice) return `<h2>Loadout</h2><p>${esc(notice)}</p>`;
  const gear = loadout();
  const backpack = unlockOn("BackpackUnlock") || gear.backpack;
  const rows = slotNames().filter((slot) => slot !== "backpack" || backpack).map((slot) => {
    const current = gear[slot];
    const label = slotLabel(slot);
    if (!current) {
      const ghost = gi(choicesFor(slotKind(slot))[0].icon, "icon ghost");
      return `<div class="row empty">${ghost}<div class="what"><p class="muted">${label}: empty</p></div>
        <button data-action="edit-slot" data-id="${slot}">${slot === "amulet" ? "Add amulet" : "Add"}</button></div>`;
    }
    const def = definition(current.id);
    const chips = current.affixes.map(affixInfo).filter((a) => a && !HIDDEN_AFFIXES.has(a.id) && a.desc)
      .map((a) => `<span class="chip">${esc(a.desc)}</span>`).join("");
    const stats = STATS.map(([id, name]) => [current.affixes.filter((a) => a === id).length, name]).filter(([n]) => n)
      .map(([n, name]) => `<span class="chip">${pix(name.toLowerCase())}+${n} ${name}</span>`).join("");
    return `<div class="row">${gi(def.icon)}<div class="what"><p><span class="muted">${label}</span> ${esc(fullName(current))}</p>
      <p class="chips">${stats}${chips || `<span class="desc">${esc(def.desc)}</span>`}</p></div>
      <button data-action="edit-slot" data-id="${slot}">${current.id === "PrisonerCloth" ? "Replace amulet" : "Edit"}</button>
      <button data-action="remove-slot" data-id="${slot}">Remove</button></div>`;
  });

  return `<h2>Loadout</h2>
    ${rows.join("")}
    <h3>All gear</h3>
    <div class="bar"><label>Level <input type="number" id="all-level" min="1" max="12" value="${Math.max(1, ...Object.values(gear).map((g) => g.level))}"></label>
      <button data-action="max-gear">Set level and S quality</button></div>`;
};

/* Editor */

function openEditor(slot) {
  const kind = slotKind(slot);
  const current = loadout()[slot];
  const taken = new Set(get("gear.mutations").map((m) => m.id));
  const free = choicesFor(kind).filter((d) => dlcOwned(d.id) && !(kind === "mutation" && taken.has(d.id)));
  const fallback = free.find((d) => d.id === "Talisman1") ?? free.find((d) => owns(d.id)) ?? free[0];
  editor.slot = slot;
  editor.item = current ? structuredClone(current) : { id: fallback.id, level: 1, affixes: [] };
  // Upgrading the starting collar starts from a real amulet.
  if (current?.id === "PrisonerCloth") editor.item = { id: "Talisman1", level: current.level, affixes: [] };
  editor.tab = "fits";
  editor.search = "";
  renderEditor();
  $("#editor").showModal();
}

function changeItem(id) {
  editor.item.id = id;
  const def = definition(id);
  // Keep only what the new item can still carry.
  const kept = [];
  for (const affix of editor.item.affixes) {
    if (affix === "StartItem") continue;
    const info = affixInfo(affix);
    if (HIDDEN_AFFIXES.has(affix) || !info || editor.anything || !blocked(def, kept, info)) kept.push(affix);
  }
  editor.item.affixes = takesAffixes(def) ? kept : [];
}

function setQuality(value) {
  const def = definition(editor.item.id);
  const legend = new Set([...def.legend, "Colorless"]);
  const wasLegendary = editor.item.affixes.includes("Legendary");
  editor.item.affixes = editor.item.affixes.filter((a) => a !== "QualityUp" && a !== "Legendary" && !(wasLegendary && legend.has(a)));
  if (value === "L") {
    editor.item.affixes.push("Legendary");
    for (const id of def.legend) if (!editor.item.affixes.includes(id)) editor.item.affixes.push(id);
    const colorless = affixInfo("Colorless");
    if (colorless && !editor.item.affixes.includes("Colorless") && !blocked(def, editor.item.affixes, colorless)) editor.item.affixes.push("Colorless");
  } else {
    for (let i = 0; i < Number(value); i++) editor.item.affixes.push("QualityUp");
  }
}

function affixList() {
  const def = definition(editor.item.id);
  const query = editor.search.trim().toLowerCase();
  const entries = Object.values(state.catalog.affixes)
    .filter((a) => a.desc && !HIDDEN_AFFIXES.has(a.id))
    .map((a) => {
      const on = editor.item.affixes.includes(a.id);
      return { a, on, why: on ? null : blocked(def, editor.item.affixes, a) };
    })
    .filter(({ a, on, why }) => {
      if (query) return a.desc.toLowerCase().includes(query);
      // What is already on the item stays visible in every tab, so it can be seen and removed.
      if (on) return true;
      if (editor.tab === "chosen") return false;
      if (editor.tab === "fits") return a.rollable && !why;
      if (editor.tab === "special") return !a.rollable && !why;
      return true;
    })
    // Order must not depend on what is ticked, or rows jump away from under the pointer.
    .sort((x, y) => x.a.desc.localeCompare(y.a.desc));
  if (!entries.length) return `<p class="muted">No matching affixes.</p>`;
  return entries.map(({ a, on, why }) => {
    const disabled = why && !editor.anything;
    const note = [why ? `<span class="tag">${esc(why)}</span>` : "",
      !a.rollable && editor.tab !== "special" ? `<span class="desc">Not in random rolls</span>` : ""].filter(Boolean).join(" ");
    return `<label class="affix ${disabled ? "off" : ""}"><input type="checkbox" data-action="affix" data-id="${a.id}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span>${esc(a.desc)}<br>${note}</span></label>`;
  }).join("");
}

function renderEditor() {
  const { catalog } = state;
  const label = slotLabel(editor.slot);
  const kind = slotKind(editor.slot);
  const def = definition(editor.item.id);
  const broken = (id) => catalog.nonFunctional.includes(id);
  const entry = (d, group = "", note = "") => ({ value: d.id, name: d.name, icon: d.icon, desc: d.desc, group, note });
  // A mutation cannot be picked twice.
  const taken = new Set(kind === "mutation" ? get("gear.mutations").filter((_, i) => `m${i + 1}` !== editor.slot).map((m) => m.id) : []);
  const hidden = catalog.hidden.map(definition).filter((d) => kindOf(d) === kind);
  const choices = choicesFor(kind).filter((d) => d.id === editor.item.id || (dlcOwned(d.id) && !taken.has(d.id)));
  if (![...choices, ...hidden].some((d) => d.id === editor.item.id)) choices.unshift(def);
  const options = [
    ...choices.map((d) => entry(d, "", owns(d.id) ? "" : "Not unlocked")),
    ...hidden.filter((d) => editor.hidden || d.id === editor.item.id).map((d) => entry(d, "Developer and unused", broken(d.id) ? "Non-functional" : "")),
  ];
  const itemPicker = picker("item", "Item", options, editor.item.id, (value) => { changeItem(value); renderEditor(); });
  const graded = kind === "weapon" || kind === "skill";
  const affixable = takesAffixes(def);
  const stats = STATS.map(([id, name]) => `<label><span>${pix(name.toLowerCase())}${name}</span><input type="number" min="0" max="9" value="${editor.item.affixes.filter((a) => a === id).length}" data-action="stat" data-id="${id}"></label>`).join("");
  const tabs = [["chosen", "On this item"], ["fits", "Can roll"], ["special", "Special"], ["all", "All"]]
    .map(([id, name]) => `<button data-action="affix-tab" data-id="${id}" aria-pressed="${!editor.search && editor.tab === id}">${name}</button>`).join("");
  const dialog = $("#editor");
  const scroll = dialog.querySelector(".affixes")?.scrollTop ?? 0;
  const { action, id } = dialog.contains(document.activeElement) ? document.activeElement.dataset : {};
  dialog.innerHTML = `
    <div class="editor-head">${gi(def.icon)}<div><h2>${esc(fullName(editor.item))}</h2><p class="muted">${label}</p></div></div>
    <div class="editor-body ${affixable ? "" : "single"}">
      <section>
        <div class="stack">Item ${itemPicker}</div>
        ${hidden.length ? `<label class="inline"><input type="checkbox" data-action="show-hidden" ${editor.hidden ? "checked" : ""}> <span>Show developer and unused items</span></label>` : ""}
        ${broken(def.id) ? `<p class="tag flush">Non-functional</p>` : ""}
        <p class="desc">${esc(def.desc)}</p>
        ${graded ? `<label class="stack">Level <input type="number" min="1" max="12" value="${editor.item.level}" data-action="level"></label>
          <div class="stack">Quality ${seg("quality", "quality", [[0, "Base"], [1, "+"], [2, "++"], [3, "S"], ["L", "Legendary"]], quality(editor.item))}</div>` : ""}
        ${affixable ? `<fieldset><legend>Stat bonuses</legend><div class="stats">${stats}</div></fieldset>
          <label class="inline"><input type="checkbox" data-action="anything" ${editor.anything ? "checked" : ""}> <span>Allow invalid combinations</span></label>` : ""}
      </section>
      ${affixable ? `<section>
        <input type="search" id="affix-search" placeholder="Search affixes" value="${esc(editor.search)}" aria-label="Search affixes">
        <div class="tabs">${tabs}</div>
        <div class="affixes">${affixList()}</div>
      </section>` : ""}
    </div>
    <div class="bar end"><button data-action="editor-cancel">Cancel</button><button class="primary" data-action="editor-save">Apply</button></div>`;
  const list = dialog.querySelector(".affixes");
  if (list) list.scrollTop = scroll;
  // Rebuilding replaced the focused control: give focus back for keyboard use.
  if (action) dialog.querySelector(`[data-action="${action}"]${id ? `[data-id="${id}"]` : ""}`)?.focus({ preventScroll: true });
}

/* Wiring */

Object.assign(actions, {
  "edit-slot": openEditor,
  "remove-slot"(slot) { setSlot(slot, null); render(); },
  "max-gear"() {
    const level = Math.max(1, Number($("#all-level").value) || 1);
    for (const [slot, worn] of Object.entries(loadout())) {
      const def = definition(worn.id);
      if (!["weapon", "skill"].includes(kindOf(def))) continue;
      const next = { ...worn, level };
      if (!worn.affixes.includes("Legendary") && takesAffixes(def)) {
        next.affixes = [...worn.affixes.filter((a) => a !== "QualityUp"), "QualityUp", "QualityUp", "QualityUp"];
      }
      setSlot(slot, next);
    }
    render();
  },
  quality(_, value) { setQuality(value); renderEditor(); },
  "affix-tab"(tab) { editor.tab = tab; editor.search = ""; renderEditor(); },
  "editor-cancel"() { $("#editor").close(); },
  "editor-save"() { setSlot(editor.slot, editor.item); $("#editor").close(); render(); },
});

Object.assign(inputs, {
  level(el) { editor.item.level = Math.min(12, Math.max(1, Math.round(Number(el.value)) || 1)); renderEditor(); },
  anything(el) { editor.anything = el.checked; renderEditor(); },
  "show-hidden"(el) { editor.hidden = el.checked; renderEditor(); },
  affix(el) {
    editor.item.affixes = el.checked ? [...editor.item.affixes, el.dataset.id] : editor.item.affixes.filter((a) => a !== el.dataset.id);
    renderEditor();
  },
  stat(el) {
    const others = editor.item.affixes.filter((a) => a !== el.dataset.id);
    editor.item.affixes = [...others, ...Array(Math.min(9, Math.max(0, Math.round(Number(el.value)) || 0))).fill(el.dataset.id)];
  },
});

document.addEventListener("input", (event) => {
  if (event.target.id !== "affix-search") return;
  editor.search = event.target.value;
  $("#editor .affixes").innerHTML = affixList();
});
