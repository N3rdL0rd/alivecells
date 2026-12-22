#!/usr/bin/env python3
"""Builds the web editor's game catalog and icon atlas from a Dead Cells install.

    uv run --extra gamedata python gamedata.py [--pak path/to/res.pak]

Writes web/data/catalog.json and web/data/icons.png. Run it again after a game update.
"""

import argparse
import io
import json
import re
import struct
from pathlib import Path

from PIL import Image

from savetool import DLC_MAP

HERE = Path(__file__).parent
DEFAULT_PAK = Path.home() / ".local/share/Steam/steamapps/common/Dead Cells/res.pak"
CELL = 24  # every icon occupies one square of the atlas
COLUMNS = 28

CATEGORIES = [
    ("melee", "Melee", ["Melee"]),
    ("ranged", "Ranged", ["Ranged"]),
    ("shields", "Shields", ["Shield"]),
    ("skills", "Skills", ["DeployedTrap", "Grenade", "Power"]),
    ("mutations", "Mutations", ["Perk"]),
    ("outfits", "Outfits", ["Skin"]),
    ("heads", "Heads", ["Head"]),
    ("aspects", "Aspects", ["Aspect"]),
]
TIERS = {"flask": ["Flask1", "Flask2", "Flask3", "Flask4"], "money": ["Money1", "Money2", "Money3", "Money4", "Money5"],
         "recycling": ["Recycling1", "Recycling2"]}
UNLOCKS = ["ForgeRefine1", "BackpackUnlock", "ArmoryUnlock", "RandomCC", "RandomBow", "RandomShield",
           "ShopRerolls", "ShopCategories", "PokebombUnlock", "MirrorUnlock", "BankUnlock"]
# Stored as permanent items instead of blueprint progress.
RUNES = ["LadderKey", "TeleportKey", "BreakableGroundKey", "WallJumpKey", "ScoringKey", "CustomKey", "ExploKey",
         "HomKey", "BackPackKey"]
PERMANENT = RUNES + ["TrainingUnlock"]
BOSS_RUNES = [f"BossRune{i}" for i in range(1, 6)]
AMULETS = ["PrisonerCloth", "Talisman1", "Talisman2", "Talisman3", "Talisman4", "Talisman5"]
SCROLLS = {"brutality": "BrutalityUp", "tactics": "TacticUp", "survival": "SurvivalUp"}
# Never offered as loot, but the game has code for them.
HIDDEN = ["AdminWeapon", "Pistol", "BulletKiller", "TimeDistorsion", "Chicken", "SpeedRunner", "Map", "ComboMult",
          "DarknessLantern", "Immortality"]
NON_FUNCTIONAL = ["Immortality"]
# Levels that start a different game mode, swap the hero or set a run up from scratch.
UNWARPABLE = {"PrisonStart", "RichterCastle", "TrainingDojo", "BossRushHUB"}


class Pak:
    def __init__(self, path: Path):
        self.f = path.open("rb")
        magic, version, self.header, _ = struct.unpack("<3sBii", self.f.read(12))
        if magic != b"PAK":
            raise ValueError(f"{path} is not a PAK archive")
        if version >= 1:
            self.f.read(64)
        self.files: dict[str, tuple[int, int]] = {}
        self._entry("")

    def _entry(self, prefix: str) -> None:
        name = self.f.read(self.f.read(1)[0]).decode()
        flags = self.f.read(1)[0]
        path = f"{prefix}/{name}" if prefix else name
        if flags & 1:
            for _ in range(struct.unpack("<i", self.f.read(4))[0]):
                self._entry(path)
        else:
            position = struct.unpack("<q", self.f.read(8))[0] if flags & 2 else struct.unpack("<i", self.f.read(4))[0]
            size, _ = struct.unpack("<ii", self.f.read(8))
            self.files[path] = (position, size)

    def read(self, path: str) -> bytes:
        position, size = self.files[path]
        self.f.seek(self.header + position)
        return self.f.read(size)


def translations(data: bytes) -> dict[str, str]:
    count, originals, translated = struct.unpack("<III", data[8:20])
    out = {}
    for i in range(count):
        length, offset = struct.unpack_from("<II", data, originals + 8 * i)
        t_length, t_offset = struct.unpack_from("<II", data, translated + 8 * i)
        out[data[offset:offset + length].decode()] = data[t_offset:t_offset + t_length].decode()
    return out


def atlas_sprites(data: bytes) -> dict[str, tuple[str, int, int, int, int]]:
    """Parses a Heaps binary atlas into {name: (page, x, y, width, height)}, first frame of each."""
    f = io.BytesIO(data)
    if f.read(4) != b"BATL":
        raise ValueError("Not a binary atlas")

    def string() -> str:
        length = f.read(1)[0]
        if length == 0xFF:
            length = struct.unpack("<H", f.read(2))[0]
        return f.read(length).decode()

    out: dict[str, tuple[str, int, int, int, int]] = {}
    while page := string():
        while name := string():
            _, x, y, width, height, *_ = struct.unpack("<9H", f.read(18))
            out.setdefault(name, (page, x, y, width, height))
    return out


class Icons:
    """Collects the icons in use and packs them into one atlas. An icon is referred to by its cell index."""

    def __init__(self, pak: Pak):
        self.pak = pak
        self.sheets: dict[str, Image.Image] = {}
        self.index: dict[tuple, int] = {}
        self.cells: list[Image.Image] = []

    def crop(self, sheet: str, x: int, y: int, width: int, height: int) -> int:
        key = (sheet, x, y, width, height)
        if key not in self.index:
            if sheet not in self.sheets:
                self.sheets[sheet] = Image.open(io.BytesIO(self.pak.read(sheet))).convert("RGBA")
            image = self.sheets[sheet].crop((x, y, x + width, y + height))
            if image.width > CELL or image.height > CELL:
                image.thumbnail((CELL, CELL), Image.Resampling.NEAREST)
            cell = Image.new("RGBA", (CELL, CELL))
            cell.paste(image, ((CELL - image.width) // 2, (CELL - image.height) // 2))
            self.index[key] = len(self.cells)
            self.cells.append(cell)
        return self.index[key]

    def tile(self, tile: dict) -> int:
        size = tile["size"]
        return self.crop(tile["file"], tile["x"] * size, tile["y"] * size,
                         size * (tile.get("width") or 1), size * (tile.get("height") or 1))

    def save(self, path: Path) -> None:
        rows = (len(self.cells) + COLUMNS - 1) // COLUMNS
        sheet = Image.new("RGBA", (COLUMNS * CELL, rows * CELL))
        for index, cell in enumerate(self.cells):
            sheet.paste(cell, (index % COLUMNS * CELL, index // COLUMNS * CELL))
        sheet.save(path, optimize=True)


def tags(line: dict) -> list[str]:
    return [t.get("tag") if isinstance(t, dict) else t for t in line.get("tags") or []]


def build(pak: Pak) -> tuple[dict, Icons]:
    db = json.loads(pak.read("data.cdb"))
    tr = translations(pak.read("lang/main.en.mo"))
    sheets = {s["name"]: s for s in db["sheets"]}
    items = {line["id"]: line for line in sheets["item"]["lines"]}
    icons = Icons(pak)

    titles = sheets["item"]["props"]["separatorTitles"]
    starts = sheets["item"]["separators"]
    group_of = {line["id"]: titles[sum(1 for s in starts if s <= i) - 1] for i, line in enumerate(sheets["item"]["lines"])}

    def text(source: str | None, props: dict | None = None) -> str:
        """Translated game text with placeholders and markup resolved."""
        if not source:
            return ""
        out = tr.get(source, source)

        def fill(match: re.Match) -> str:
            value = (props or {}).get(match.group(1))
            if isinstance(value, list):
                value = value[0]
            if value is None:
                return "\0"
            # Ratios are stored as fractions: ::prct:: of 0.4 reads "40%".
            if isinstance(value, (int, float)) and value < 10 and match.group(1).startswith("prct"):
                value *= 100
            return f"{value:g}" if isinstance(value, (int, float)) else str(value)

        out = re.sub(r"::\W?(\w+)::", fill, out)
        # Some values are engine constants rather than item data: leave those sentences out.
        out = " ".join(s for s in re.split(r"(?<=\.)\s+", out) if "\0" not in s)
        out = re.sub(r"\{([^@{}]*)@img\}", lambda m: "gold" if "Coin" in m.group(1) else "", out)
        out = re.sub(r"\{([^@{}]*)@[^{}]*\}", r"\1", out)
        return " ".join(out.split())

    used: dict[str, dict] = {}

    def item(item_id: str) -> str:
        """Adds an item to the catalog and returns its id."""
        if item_id not in used:
            line = items[item_id]
            props = {**(line.get("commonProps") or {}), **(line.get("props") or {})}
            description = line.get("gameplayDesc")
            entry = {
                "name": text(line["name"]) or item_id,
                "desc": text(description, props) if description in tr else "",
                "group": group_of[item_id],
                "icon": icons.tile(line["icon"]),
            }
            optional = {
                "cost": line.get("cellCost", 0),
                "manual": "NeedManualUnlock" in tags(line),
                "dlc": line.get("dlc"),
                "tags": tags(line),
                "legend": [a["affix"] for a in line.get("legendAffixes") or [] if a.get("affix")],
                "ammo": props.get("ammo"),
                "money": props.get("power") if item_id.startswith("Money") else None,
            }
            entry.update({key: value for key, value in optional.items() if value})
            used[item_id] = entry
        return item_id

    categories = []
    for key, label, groups in CATEGORIES:
        ids = []
        for item_id, group in group_of.items():
            line = items[item_id]
            if group not in groups or {"NotRealItem", "DualWeaponOffhand"} & set(tags(line)):
                continue
            if text(line["name"]) in ("DEPRECATED", "") or re.match(r"U\d+_|ADMIN", text(line["name"])):
                continue
            ids.append(item(item_id))
        categories.append({"key": key, "label": label, "items": ids})

    # Every item a save can already be holding in a gear slot, so it always has a name and icon.
    gear_groups = {"DeployedTrap", "Grenade", "SideKick", "Power", "Melee", "Ranged", "Shield", "Talisman", "Perk", "Aspect"}
    for item_id, group in group_of.items():
        if group in gear_groups and items[item_id].get("icon"):
            item(item_id)

    for item_id in [*UNLOCKS, *PERMANENT, *BOSS_RUNES, *AMULETS, *HIDDEN, *SCROLLS.values(),
                    *(i for ids in TIERS.values() for i in ids)]:
        item(item_id)

    hidden_outfits = [item(s["item"]) for s in sheets["skin"]["lines"]
                      if s["group"] == 1 and "NotRealItem" in tags(items[s["item"]])]
    for item_id in hidden_outfits:
        # Both are named alike in the game data; the mask is what tells them apart.
        used[item_id]["name"] += f" ({item_id.removeprefix('HotlineMiami').lower()} mask)"

    affixes = {}
    for line in sheets["affix"]["lines"]:
        values = {**(line.get("commonProps") or {}), **(line.get("props") or {})}
        entry = {
            "desc": text(line["desc"], values) if line.get("desc") in tr else "",
            "restriction": line.get("itemRestriction"),
            "rollable": line.get("chance", 0) > 0,
            "damage": bool((line.get("commonProps") or {}).get("isDmgAffix")),
            "stack": bool(line.get("allowStacking")),
            "need": [t["tag"] for t in line.get("requiredTags") or [] if t.get("tag")],
            "forbidTags": [t["tag"] for t in line.get("forbiddenTags") or [] if t.get("tag")],
            "forbid": [a["affix"] for a in line.get("forbiddenAffixes") or [] if a.get("affix")],
            "forbidItems": [i["item"] for i in line.get("forbiddenItem") or [] if i.get("item")],
            "bonusItems": [i["item"] for i in line.get("bonusItem") or [] if i.get("item")],
        }
        affixes[line["id"]] = {key: value for key, value in entry.items() if value not in (False, [], None, "")}

    levels = []
    seen_names = set()
    for line in sheets["level"]["lines"]:
        name = line.get("name")
        if name not in tr:
            continue
        name = text(name)
        # Several ids share one name; the first in database order is the biome itself.
        warpable = name not in seen_names and line["id"] not in UNWARPABLE and line.get("group") != 4
        seen_names.add(name)
        entry = {"id": line["id"], "name": name, "warpable": warpable}
        if line.get("icon"):
            entry["icon"] = icons.tile(line["icon"])
        if line.get("dlc"):
            entry["dlc"] = line["dlc"]
        levels.append(entry)

    hud = atlas_sprites(pak.read("atlas/ui.atlas"))

    def sprite(name: str) -> int:
        page, x, y, width, height = hud[f"ui/{name}"]
        return icons.crop(f"atlas/{page}", x, y, width, height)

    affix_lines = {line["id"]: line for line in sheets["affix"]["lines"]}
    heart = sprite("affixes/iconAffectLeech18")
    ui = {
        "gold": sprite("iconCoin18"), "cells": sprite("iconCell"), "life": heart, "flasks": used["Flask1"]["icon"],
        "debt": used["BankUnlock"]["icon"], "curse": sprite("iconCursed18"),
        "malaise": icons.tile(sheets["infectionRule"]["lines"][0]["icon"]),
        **{key: icons.tile(affix_lines[affix]["icon"]) for key, affix in
           [("brutality", "BrutalityUp"), ("tactics", "TacticUp"), ("survival", "SurvivalUp"), ("colorless", "ColorlessUp")]},
        "kills": sprite("leaderboardDeath"), "time": sprite("leaderboardTime"), "star": sprite("leaderboardStar"),
        "legendary": sprite("affixes/iconAffectLegendary18"), "all": sprite("collectorTabIconAll"),
        "forge": sprite("iconForge18"), "boss": sprite("worldMapBoss"), "bossCell": used["BossRune1"]["icon"],
        "rune": used["LadderKey"]["icon"], "lore": used["ExploKey"]["icon"], "tutorial": used["TrainingUnlock"]["icon"],
        "bestiary": icons.tile(sheets["mob"]["lines"][0]["icon"]),
    }

    forge_costs = next(l for l in sheets["truelle"]["lines"] if l.get("id") == "ForgeCellCosts")["value0"]
    boss_rush = [{"length": stage["longModeLength"], "bosses": [b["level"] for b in stage["bosses"]]}
                 for stage in sheets["bossRush"]["lines"]]
    level_dlc = {line["id"]: line["dlc"] for line in sheets["level"]["lines"] if line.get("dlc")}
    catalog = {
        "atlas": {"columns": COLUMNS},
        "ui": ui,
        "items": used,
        "categories": categories,
        "tiers": TIERS,
        "unlocks": [*UNLOCKS, "TrainingUnlock"],
        "runes": RUNES,
        "permanent": PERMANENT,
        "amulets": AMULETS,
        "scrolls": SCROLLS,
        "hidden": HIDDEN,
        "nonFunctional": NON_FUNCTIONAL,
        "hiddenOutfits": hidden_outfits,
        "affixes": affixes,
        "levels": levels,
        "forge": {"costs": forge_costs, "caps": [d["forgeCaps"] for d in sheets["difficulty"]["lines"]]},
        "dailyRewards": [{"wins": r["step"], "item": item(r["item"])} for r in sheets["dailyReward"]["lines"]],
        "bossRush": boss_rush,
        "levelDlc": level_dlc,
        # Monsters that drop blueprints: having seen them is what the game checks.
        "mobs": [m["id"] for m in sheets["mob"]["lines"] if m.get("blueprints")],
        # DLC ids as the game data spells them, mapped to their bit in the save's DLC mask.
        "dlc": {key: {"bit": bit, "name": DLC_MAP[bit]} for bit, key in
                enumerate(["RiseOfTheGiant", "TheBadSeed", "FatalFalls", "TheQueenAndTheSea", "Purple"])},
    }
    return catalog, icons


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pak", type=Path, default=DEFAULT_PAK, help=f"game archive (default: {DEFAULT_PAK})")
    args = parser.parse_args()
    catalog, icons = build(Pak(args.pak))
    out = HERE / "web" / "data"
    out.mkdir(parents=True, exist_ok=True)
    (out / "catalog.json").write_text(json.dumps(catalog, separators=(",", ":"), ensure_ascii=False) + "\n")
    icons.save(out / "icons.png")
    print(f"{len(catalog['items'])} items, {len(catalog['affixes'])} affixes, {len(icons.cells)} icons -> {out}")


if __name__ == "__main__":
    main()
