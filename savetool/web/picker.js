"use strict";

/* Dropdown with icons and descriptions, in place of <select>.
   An option is { value, name, icon?, desc?, note?, group? }. */

const pickers = new Map(); // key -> { label, options, value, choose }

function picker(key, label, options, value, choose) {
  pickers.set(key, { label, options, value, choose });
  const current = options.find((o) => o.value === value);
  return `<span class="picker"><button type="button" popovertarget="menu-${key}" aria-haspopup="listbox" aria-expanded="false"
    aria-label="${esc(label)}: ${esc(current?.name ?? "")}">${gi(current?.icon, "ic")}<span>${esc(current?.name ?? "Choose")}</span></button>
    <div popover id="menu-${key}" class="menu" data-key="${key}"></div></span>`;
}

function menuRows({ options, value }, query) {
  let group;
  const rows = options.map((o, index) => {
    if (query && !`${o.name} ${o.desc ?? ""}`.toLowerCase().includes(query)) return "";
    const heading = o.group !== group && o.group ? `<h4>${esc(o.group)}</h4>` : "";
    group = o.group;
    return `${heading}<button type="button" role="option" aria-selected="${o.value === value}" data-index="${index}">${gi(o.icon)}<span>
      ${esc(o.name)}${o.note ? `<span class="tag">${esc(o.note)}</span>` : ""}${o.desc ? `<span class="desc">${esc(o.desc)}</span>` : ""}</span></button>`;
  }).join("");
  return rows || `<p class="muted">Nothing matches.</p>`;
}

function placeMenu(menu, button) {
  const box = button.getBoundingClientRect();
  const width = Math.min(Math.max(box.width, 380), innerWidth - 16);
  const below = innerHeight - box.bottom - 12;
  const above = box.top - 12;
  const down = below >= 320 || below >= above;
  Object.assign(menu.style, {
    width: `${width}px`,
    left: `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`,
    top: down ? `${box.bottom + 4}px` : "auto",
    bottom: down ? "auto" : `${innerHeight - box.top + 4}px`,
    maxHeight: `${Math.min(down ? below : above, 440)}px`,
  });
}

// `beforetoggle` and `toggle` do not bubble, so both are caught on the way down.
document.addEventListener("beforetoggle", (event) => {
  const menu = event.target;
  if (!menu.matches?.(".menu") || event.newState !== "open") return;
  const config = pickers.get(menu.dataset.key);
  const search = config.options.length > 8 ? `<input type="search" placeholder="Search" aria-label="Search ${esc(config.label)}">` : "";
  menu.innerHTML = `${search}<div role="listbox" aria-label="${esc(config.label)}">${menuRows(config, "")}</div>`;
  placeMenu(menu, menu.previousElementSibling);
}, true);

document.addEventListener("toggle", (event) => {
  const menu = event.target;
  if (!menu.matches?.(".menu")) return;
  const open = event.newState === "open";
  menu.previousElementSibling.setAttribute("aria-expanded", String(open));
  if (!open) return;
  const selected = menu.querySelector('[aria-selected="true"]');
  selected?.scrollIntoView({ block: "center" });
  (menu.querySelector("input") ?? selected ?? menu.querySelector('[role="option"]'))?.focus({ preventScroll: true });
}, true);

document.addEventListener("click", (event) => {
  const option = event.target.closest('.menu [role="option"]');
  if (!option) return;
  const menu = option.closest(".menu");
  const { key } = menu.dataset;
  const { options, choose } = pickers.get(key);
  menu.hidePopover();
  choose(options[option.dataset.index].value);
  // Choosing redraws the screen: hand focus to the new button.
  document.querySelector(`[popovertarget="menu-${key}"]`)?.focus({ preventScroll: true });
});

document.addEventListener("input", (event) => {
  const menu = event.target.closest(".menu");
  if (!menu) return;
  menu.querySelector('[role="listbox"]').innerHTML = menuRows(pickers.get(menu.dataset.key), event.target.value.trim().toLowerCase());
});

document.addEventListener("keydown", (event) => {
  const menu = event.target.closest?.(".menu");
  if (!menu) return;
  const rows = [...menu.querySelectorAll('[role="option"]')];
  const at = rows.indexOf(event.target);
  if (event.key === "Enter" && at < 0) rows[0]?.click();
  else if (event.key === "ArrowDown") rows[at + 1]?.focus();
  else if (event.key === "ArrowUp") (at > 0 ? rows[at - 1] : menu.querySelector("input"))?.focus();
  else return;
  event.preventDefault();
});
