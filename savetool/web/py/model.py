"""A flat, editable model of a Dead Cells save, and the writes that apply edits to it.

`extract` reads the values the game would load. `apply` takes only the values
that changed and writes each to every copy the game may read back:

* `S_User` and `S_UserAndGameData` each hold a `User`. With no `S_Game`, the
  game loads the second one and ignores the first.
* The run is held by the level-start checkpoint (`tool.GameData` in
  `S_UserAndGameData`) and, after "save and quit", by the live level
  (`pr.Game` and its hero in `S_Game`).

`catalog` is the parsed `data/catalog.json`.
"""

import struct

from hxbit.core import HXSFile, Obj, PropTypeDesc

USER, GAME, CHECKPOINT = 0, 1, 2
RUN_CHUNKS = (GAME, CHECKPOINT)
BOSS_RUNES = [f"BossRune{i}" for i in range(1, 6)]
STATUE_PARTS = ["basement", "cap", "pant", "skirt", "skull", "top", "weapon", "material"]
DEATH_COUNTERS = ["deathByTrap", "deathByTrapCL", "deathByFatalFall", "deathByInfection", "deathBySuicide", "cellsLost"]
SPEEDRUN_LISTS = ["bestAnchoredTimePerLevel", "bestTimePerLevel", "runTimePerLevel", "anchoredRunLevelDelta",
                  "runLevelDelta", "bestRunTime"]
LEVEL_BOUND_FIELDS = {"currentCursedLevel": None, "currentIncentivizedLevel": None, "bankEntranceLevel": None,
                      "bankReplacedLevel": None, "hasBankAppeared": False}
# `tool.InventItemKind` constructors, by the item group that uses them.
KINDS = {"Weapon": 0, "Active": 1, "Talisman": 2, "BagItem": 3, "Meta": 7, "Perk": 8, "Aspect": 11}
KIND_OF_GROUP = {"DeployedTrap": "Active", "Grenade": "Active", "SideKick": "Active", "Power": "Active",
                 "Melee": "Weapon", "Ranged": "Weapon", "Shield": "Weapon", "Talisman": "Talisman",
                 "BagItem": "BagItem", "Meta": "Meta", "Perk": "Perk", "Aspect": "Aspect"}
# Gear slots: the item kind each holds and, where it matters, its `posID`.
SLOTS = {"w1": ("Weapon", 0), "w2": ("Weapon", 1), "backpack": ("Weapon", 2), "s1": ("Active", 0),
         "s2": ("Active", 1), "amulet": ("Talisman", None), "aspect": ("Aspect", None)}


# ---------------------------------------------------------------- navigation

def _class(value) -> str:
    return value.schema.classdef.name.value if isinstance(value, Obj) else ""


def _root(hxs: HXSFile, name: str) -> Obj:
    for root in hxs.roots:
        if _class(root) == name:
            return root
    raise ValueError(f"This save has no {name} where one was expected.")


def _users(files: dict[int, HXSFile]) -> list[tuple[HXSFile, Obj]]:
    """Every `User`, the one the game loads first."""
    order = (USER, CHECKPOINT) if GAME in files or CHECKPOINT not in files else (CHECKPOINT, USER)
    return [(files[bit], _root(files[bit], "User")) for bit in order if bit in files]


class _Run:
    """The places one run is stored. `datas[0]` is the copy the game resumes from."""

    def __init__(self, files: dict[int, HXSFile]):
        self.datas: list[tuple[HXSFile, Obj]] = []
        self.checkpoint = None
        self.hero = None
        self.hero_file = None
        self.heal_board = None
        if GAME in files:
            game = _root(files[GAME], "pr.Game")
            self.datas.append((files[GAME], game.fields["data"]))
            self.hero = game.fields["hero"]
            self.hero_file = files[GAME]
            self.heal_board = next((o for o in files[GAME].objects.values()
                                    if _class(o).endswith("HealBlackBoard")), None)
        if CHECKPOINT in files:
            self.checkpoint = _root(files[CHECKPOINT], "tool.GameData")
            self.datas.append((files[CHECKPOINT], self.checkpoint))

    def __bool__(self) -> bool:
        return bool(self.datas)

    def owners(self) -> list[tuple[HXSFile, Obj]]:
        """Each object carrying an inventory and the values derived from it."""
        return ([(self.hero_file, self.hero)] if self.hero else []) + self.datas

    def items(self) -> list[Obj]:
        """The inventory the game resumes with."""
        return self.owners()[0][1].fields["inventory"].fields["items"]


def _schema(file: HXSFile, class_name: str):
    return next((s for s in file.schemas if s.classdef and s.classdef.name.value == class_name), None)


def _new(file: HXSFile, class_name: str, **values) -> Obj:
    """A new object of a class this chunk already describes."""
    schema = _schema(file, class_name)
    if schema is None:
        raise ValueError(f"This save does not describe {class_name} yet. Play until the game has stored one, "
                         "then try again.")
    obj = Obj(schema, file)
    defaults = {PropTypeDesc.Kind.PInt: 0, PropTypeDesc.Kind.PFloat: 0.0, PropTypeDesc.Kind.PBool: False,
                PropTypeDesc.Kind.PFlags: 0}
    for name, field_type in zip(schema.field_names, schema.field_types):
        obj.fields[name.value] = defaults.get(field_type.kind.kind)
    obj.fields.update(values)
    return obj


def _kind(item: Obj) -> tuple[str, str]:
    value = item.fields["kind"]
    return value["name"], value["args"][0]


# ---------------------------------------------------------------- extract

def collectible(catalog: dict) -> list[str]:
    """Items whose unlock state the save records as blueprint progress."""
    permanent = set(catalog["permanent"])
    return [item_id for item_id, item in catalog["items"].items()
            if (item.get("cost") or item.get("manual")) and item_id not in permanent]


def _gear(item: Obj) -> dict:
    return {"id": _kind(item)[1], "level": item.fields["_itemLevel"], "affixes": list(item.fields["affixes"] or [])}


def _find(items: list[Obj], slot: str) -> Obj | None:
    kind, position = SLOTS[slot]
    return next((i for i in items if _kind(i)[0] == kind and (position is None or i.fields["posID"] == position)), None)


def extract(files: dict[int, HXSFile], catalog: dict) -> dict:
    """The editable values of a save, keyed flat so that edits are just changed keys."""
    user = _users(files)[0][1].fields
    meta = user["itemMeta"].fields
    stats = user["userStats"].fields
    model = {}

    progress = {p.fields["itemId"]: p.fields for p in meta["itemProgress"] or []}
    for item_id in collectible(catalog):
        entry = progress.get(item_id)
        model[f"item:{item_id}"] = "locked" if entry is None else "unlocked" if entry["unlocked"] else "collector"
        if catalog["items"][item_id].get("cost"):
            model[f"paid:{item_id}"] = max(0, entry["investedCells"]) if entry else 0

    permanent = meta["permanentItems"] or []
    for item_id in catalog["permanent"]:
        model[f"permanent:{item_id}"] = item_id in permanent
    model["bossCells"] = sum(1 for rune in BOSS_RUNES if rune in permanent)
    model["bossActive"] = user["bossRuneActivated"]
    invested = meta["forgeInvestedCells"] or {}
    for level in (1, 2, 3):
        model[f"forge:{level}"] = invested.get(level, 0)

    model["skin"] = user["heroSkin"]
    model["head"] = user["heroHeadSkin"]
    model["streak"] = user["consecutiveCompletedRuns"]
    model["deathGold"] = user["deathMoney"]
    model["deathCells"] = user["deathCells"]
    model["runs"] = stats["runs"]
    model["dailyWins"] = stats["dailyRunWon"]
    model["dailyDate"] = stats["lastDailyRunWon"]

    boss_rush = stats["bossRushData"]
    if boss_rush:
        modes = {m["idx"]: m["unlock"] for m in boss_rush.fields["unlockedGameMode"] or []}
        for index in range(5):
            model[f"bossRush:{index}"] = modes.get(index, False)

    run = _Run(files)
    if run:
        model.update(_extract_run(run))
    return model


def _extract_run(run: _Run) -> dict:
    data = run.datas[0][1].fields
    hero = run.hero.fields if run.hero else None
    body = hero or data
    items = run.items()
    model = {
        "run.gold": data["money"],
        "run.cells": body["cells"],
        "run.life": body["life"],
        "run.flasks": run.heal_board.fields["healings"] if run.heal_board else data["healings"],
        "run.debt": data["debt"],
        "run.curse": body["curseCounter"],
        "run.malaise": data["infectionTier"],
        "run.kills": data["killCount"],
        "run.time": int(data["gameTimeS"]),
        "run.seed": data["gameSeed"],
        "run.mutationResets": data["perkResetCount"],
        "run.carried": list(body["blueprints"] or []),
    }
    for name, scroll in (("brutality", "BrutalityUp"), ("tactics", "TacticUp"), ("survival", "SurvivalUp")):
        model[f"run.{name}"] = sum(1 for i in items if _kind(i) == ("BagItem", scroll))
    for slot in SLOTS:
        item = _find(items, slot)
        model[f"gear.{slot}"] = _gear(item) if item else None
    model["gear.mutations"] = [_gear(i) for i in items if _kind(i)[0] == "Perk"]
    return model


def describe(files: dict[int, HXSFile], catalog: dict, dlc_mask: int | None) -> dict:
    """Read-only facts the screens show next to the editable values."""
    user = _users(files)[0][1].fields
    stats = user["userStats"].fields
    story = user["story"].fields
    meta = user["itemMeta"].fields
    boss_rush = stats["bossRushData"]
    statues = [e["unlock"] for part in STATUE_PARTS for e in (boss_rush.fields[f"{part}Unlock"] or [])] if boss_rush else []
    info = {
        "runs": stats["runs"],
        "cellsEarned": stats["cellsEarned"],
        "goldEarned": stats["goldEarned"],
        "tutorials": len(user["tutorial"].fields["dones"] or {}),
        "loreRooms": len(story["visitedLoreRooms"] or {}),
        "newBadges": sum(1 for p in meta["itemProgress"] or [] if p.fields["isNew"]),
        "kills": sum(m.fields["killed"] for m in stats["monsters"] or []),
        "monsters": len(stats["monsters"] or []),
        "deaths": sum(stats[k] for k in DEATH_COUNTERS if k != "cellsLost"),
        "statues": [sum(statues), len(statues)],
        # A save only describes the classes it has stored; new profiles cannot take monster entries yet.
        "canFillBestiary": all(_schema(file, "MonsterStat") for file, _ in _users(files)),
        "biomes": [b.fields["id"] for b in stats["biomes"] or []],
        # Saves without a DLC mask predate it, so nothing is known to be missing.
        "dlc": [key for key, dlc in catalog["dlc"].items() if dlc_mask is None or dlc_mask >> dlc["bit"] & 1],
        "run": None,
    }
    run = _Run(files)
    if run:
        data = run.datas[0][1].fields
        body = run.hero.fields if run.hero else data
        info["run"] = {"level": data["mainLevel"], "number": data["curRunId"], "maxLife": body["maxLife"],
                       "live": run.hero is not None, "checkpoint": run.checkpoint is not None}
    return info


# ---------------------------------------------------------------- apply

def apply(files: dict[int, HXSFile], chunks: dict[int, bytes], catalog: dict, edits: dict) -> None:
    """Writes `edits` (changed model keys and `do:` actions) into `files`, dropping run chunks as needed."""
    edits = dict(edits)
    fresh = edits.pop("do:freshStart", False)
    run = _Run(files)
    for file, user in _users(files):
        _apply_user(file, user, catalog, edits, chunks)
        if fresh:
            _fresh_start(user)
    if run:
        _apply_run(run, catalog, edits)
    elif any(key.startswith(("run.", "gear.")) for key in edits):
        raise ValueError("No run in progress.")

    if edits.get("do:abandon") or fresh:
        _abandon(files, chunks, catalog, fresh)
    elif edits.get("do:restart") or edits.get("do:warp"):
        _restart(files, chunks, run, edits.get("do:warp"))


def _apply_user(file: HXSFile, user: Obj, catalog: dict, edits: dict, chunks: dict[int, bytes]) -> None:
    fields = user.fields
    meta = fields["itemMeta"].fields
    stats = fields["userStats"].fields

    _apply_items(file, meta, edits)
    if edits.get("do:clearNew"):
        for entry in meta["itemProgress"] or []:
            entry.fields["isNew"] = False

    permanent = list(meta["permanentItems"] or [])
    for item_id in catalog["permanent"]:
        if (wanted := edits.get(f"permanent:{item_id}")) is None:
            continue
        if wanted and item_id not in permanent:
            permanent.append(item_id)
        elif not wanted:
            permanent = [p for p in permanent if p != item_id]
    if (cells := edits.get("bossCells")) is not None:
        permanent = [p for p in permanent if p not in BOSS_RUNES] + BOSS_RUNES[:cells]
    meta["permanentItems"] = permanent
    if (active := edits.get("bossActive")) is not None:
        fields["bossRuneActivated"] = active
    fields["bossRuneActivated"] = max(0, min(fields["bossRuneActivated"], sum(1 for p in permanent if p in BOSS_RUNES)))

    forge = {level: edits[f"forge:{level}"] for level in (1, 2, 3) if f"forge:{level}" in edits}
    if forge:
        meta["forgeInvestedCells"] = {**(meta["forgeInvestedCells"] or {}), **forge}

    for key, target, name in (("skin", fields, "heroSkin"), ("head", fields, "heroHeadSkin"),
                              ("streak", fields, "consecutiveCompletedRuns"), ("deathGold", fields, "deathMoney"),
                              ("deathCells", fields, "deathCells"), ("runs", stats, "runs"),
                              ("dailyWins", stats, "dailyRunWon"), ("dailyDate", stats, "lastDailyRunWon")):
        if key in edits:
            target[name] = edits[key]

    _apply_boss_rush(file, stats, catalog, edits, chunks)

    if edits.get("do:resetTutorials"):
        fields["tutorial"].fields["dones"] = {}
    if edits.get("do:resetLore"):
        story = fields["story"].fields
        story["visitedLoreRooms"] = {}
        story["loreRoomRunIds"] = {}
    if edits.get("do:resetRecords"):
        _reset_records(stats)
    if edits.get("do:resetDeaths"):
        for name in DEATH_COUNTERS:
            stats[name] = 0
    if edits.get("do:fillBestiary"):
        monsters = list(stats["monsters"] or [])
        seen = {m.fields["id"]: m for m in monsters}
        for mob in catalog["mobs"]:
            if mob not in seen:
                monsters.append(_new(file, "MonsterStat", id=mob, killed=1))
            elif not seen[mob].fields["killed"]:
                seen[mob].fields["killed"] = 1
        stats["monsters"] = monsters


def _apply_items(file: HXSFile, meta: dict, edits: dict) -> None:
    states = {key[5:]: value for key, value in edits.items() if key.startswith("item:")}
    paid = {key[5:]: value for key, value in edits.items() if key.startswith("paid:")}
    if not states and not paid:
        return
    entries = [e for e in meta["itemProgress"] or [] if states.get(e.fields["itemId"]) != "locked"]
    by_id = {e.fields["itemId"]: e for e in entries}
    for item_id, state in states.items():
        if state == "locked":
            continue
        if item_id not in by_id:
            by_id[item_id] = _new(file, "tool.ItemProgress", itemId=item_id)
            entries.append(by_id[item_id])
        by_id[item_id].fields["unlocked"] = state == "unlocked"
    for item_id, cells in paid.items():
        # Cells paid towards a blueprint only mean something while it waits at the Collector.
        if item_id in by_id and not by_id[item_id].fields["unlocked"]:
            by_id[item_id].fields["investedCells"] = cells
    meta["itemProgress"] = entries


def _apply_boss_rush(file: HXSFile, stats: dict, catalog: dict, edits: dict, chunks: dict[int, bytes]) -> None:
    modes = {int(key.split(":")[1]): value for key, value in edits.items() if key.startswith("bossRush:")}
    statues = edits.get("do:unlockStatues")
    if not modes and not statues:
        return
    if not stats["bossRushData"]:
        raise ValueError("This save has no Boss Rush data yet.")
    boss_rush = stats["bossRushData"].fields
    if statues:
        for part in STATUE_PARTS:
            boss_rush[f"{part}Unlock"] = [{**entry, "unlock": True} for entry in boss_rush[f"{part}Unlock"] or []]
    if not modes:
        return
    unlocked = list(boss_rush["unlockedGameMode"] or [])
    for index, value in sorted(modes.items()):
        while len(unlocked) <= index:
            unlocked.append({"idx": len(unlocked), "unlock": False})
        unlocked[index] = {"idx": index, "unlock": value}
    boss_rush["unlockedGameMode"] = unlocked

    # A mode is only offered once enough of every stage's bosses have been reached.
    enabled = [index for index, value in modes.items() if value]
    if not enabled:
        return
    mask = struct.unpack("<I", chunks[8])[0] if 8 in chunks else None
    owned = {key for key, dlc in catalog["dlc"].items() if mask is None or mask >> dlc["bit"] & 1}
    biomes = list(stats["biomes"] or [])
    reached = {b.fields["id"] for b in biomes if b.fields["reached"] > 0}
    can_add = _schema(file, "BiomeStat") is not None
    for stage in catalog["bossRush"]:
        length = stage["length"] if any(index >= 2 for index in enabled) else 1
        bosses = [level for level in stage["bosses"] if catalog["levelDlc"].get(level) in owned | {None}]
        missing = length - sum(1 for level in bosses if level in reached)
        for level in [level for level in bosses if level not in reached][:max(0, missing)]:
            existing = next((b for b in biomes if b.fields["id"] == level), None)
            if existing:
                existing.fields["reached"] = 1
            elif can_add:
                biomes.append(_new(file, "BiomeStat", id=level, reached=1))
            reached.add(level)
    stats["biomes"] = biomes


def _reset_records(stats: dict) -> None:
    if speedrun := stats["speedrunData"]:
        for name in SPEEDRUN_LISTS:
            speedrun.fields[name] = []
        speedrun.fields["previousLevelTime"] = 0.0


def _fresh_start(user: Obj) -> None:
    """Forgets statistics and story. Unlocks, runes, upgrades and Boss Rush progress stay."""
    fields = user.fields
    stats = fields["userStats"].fields
    _reset_records(stats)
    for name, value in stats.items():
        if name == "statsDataVersion":
            continue
        if isinstance(value, bool) or isinstance(value, Obj):
            continue
        if isinstance(value, int):
            stats[name] = 0
        elif isinstance(value, list):
            stats[name] = []
        elif isinstance(value, dict):
            stats[name] = {}
    stats["lastDailyRunWon"] = ""
    story = fields["story"].fields
    for name in ("counters", "npcProgresses", "loreRoomRunIds", "visitedLoreRooms"):
        story[name] = {}
    fields["tutorial"].fields["dones"] = {}
    fields.update(deathMoney=0, deathCells=0, deathItem=None, consecutiveCompletedRuns=0)


def _apply_run(run: _Run, catalog: dict, edits: dict) -> None:
    datas = [data.fields for _, data in run.datas]
    hero = run.hero.fields if run.hero else None
    bodies = ([hero] if hero else []) + datas

    for key, name in (("run.gold", "money"), ("run.debt", "debt"), ("run.kills", "killCount"),
                      ("run.seed", "gameSeed"), ("run.mutationResets", "perkResetCount")):
        if key in edits:
            for data in datas:
                data[name] = edits[key]
    if "run.kills" in edits:
        for data in datas:
            data["maxKillCount"] = max(data["maxKillCount"], edits["run.kills"])
    if "run.time" in edits:
        for data in datas:
            data["gameTimeS"] = float(edits["run.time"])
    if "run.malaise" in edits:
        if edits["run.malaise"]:
            raise ValueError("Malaise can only be removed.")
        for data in datas:
            data["infectionTier"] = 0
            data["heroInfection"] = 0.0
    for key, name in (("run.cells", "cells"), ("run.curse", "curseCounter")):
        if key in edits:
            for body in bodies:
                body[name] = edits[key]
    if "run.life" in edits:
        for body in bodies:
            body["life"] = max(1, min(edits["run.life"], body["maxLife"]))
    if "run.flasks" in edits:
        for data in datas:
            data["healings"] = edits["run.flasks"]
        if run.heal_board:
            run.heal_board.fields["healings"] = edits["run.flasks"]
    if "run.carried" in edits:
        for body in bodies:
            body["blueprints"] = list(edits["run.carried"])

    _apply_inventories(run, catalog, edits)


def _apply_inventories(run: _Run, catalog: dict, edits: dict) -> None:
    scrolls = {name: edits[f"run.{name}"] for name in catalog["scrolls"] if f"run.{name}" in edits}
    permanent = {item_id: edits[f"permanent:{item_id}"] for item_id in catalog["permanent"]
                 if f"permanent:{item_id}" in edits}
    if "bossCells" in edits:
        permanent.update({rune: i < edits["bossCells"] for i, rune in enumerate(BOSS_RUNES)})
    gear = {key[5:]: value for key, value in edits.items() if key.startswith("gear.")}
    if not (scrolls or permanent or gear):
        return

    next_id = max(data.fields["itemPermaId"] for _, data in run.datas)
    ids = {}

    def create(file: HXSFile, item_id: str, key, position: int = -1, level: int = 1, affixes=()) -> Obj:
        # The same new item gets one permanent id across every copy of the inventory.
        nonlocal next_id
        if key not in ids:
            next_id += 1
            ids[key] = next_id
        item = catalog["items"][item_id]
        kind = KIND_OF_GROUP[item["group"]]
        return _new(file, "tool.InventItem",
                    kind={"__enum__": "tool.InventItemKind", "constructor": KINDS[kind], "name": kind, "args": [item_id]},
                    posID=position, _itemLevel=level, affixes=list(affixes), inactiveAffixes=[],
                    ammo=item.get("ammo", 0), permanentId=ids[key])

    for file, owner in run.owners():
        inventory = owner.fields["inventory"].fields
        items = list(inventory["items"])

        for item_id, wanted in permanent.items():
            present = [i for i in items if _kind(i) == ("Meta", item_id)]
            if wanted and not present:
                items.append(create(file, item_id, ("permanent", item_id)))
            elif not wanted:
                items = [i for i in items if i not in present]

        for name, count in scrolls.items():
            scroll = catalog["scrolls"][name]
            present = [i for i in items if _kind(i) == ("BagItem", scroll)]
            for index in range(len(present), count):
                items.append(create(file, scroll, (scroll, index)))
            surplus = present[count:]
            items = [i for i in items if i not in surplus]

        for slot, wanted in gear.items():
            if slot == "mutations":
                continue
            current = _find(items, slot)
            if current and wanted and _kind(current)[1] == wanted["id"]:
                current.fields["_itemLevel"] = wanted["level"]
                current.fields["affixes"] = list(wanted["affixes"])
                continue
            position = SLOTS[slot][1]
            new = create(file, wanted["id"], slot, -1 if position is None else position,
                         wanted["level"], wanted["affixes"]) if wanted else None
            at = items.index(current) if current else len(items)
            items[at:at + bool(current)] = [new] if new else []

        if "mutations" in gear:
            old = {_kind(i)[1]: i for i in items if _kind(i)[0] == "Perk"}
            at = next((n for n, i in enumerate(items) if _kind(i)[0] == "Perk"), len(items))
            items = [i for i in items if _kind(i)[0] != "Perk"]
            items[at:at] = [old.get(m["id"]) or create(file, m["id"], ("perk", m["id"]), affixes=m["affixes"])
                            for m in gear["mutations"]]

        inventory["items"] = items
        if scrolls or gear:
            _recompute_tiers(owner, items)

    for _, data in run.datas:
        data.fields["itemPermaId"] = max(data.fields["itemPermaId"], next_id)


def _recompute_tiers(owner: Obj, items: list[Obj]) -> None:
    """Mirrors `tool.Inventory`: a stat is one plus its scrolls and the matching affixes on equipped gear.

    Colorless bonuses count towards whichever stat has the most scrolls.
    """
    worn = [i for i in items if _kind(i)[0] == "Talisman"
            or (_kind(i)[0] in ("Weapon", "Active") and i.fields["posID"] in (0, 1))]
    affixes = [affix for i in worn for affix in i.fields["affixes"] or []]
    stats = [("brutalityTier", "BrutalityUp"), ("tacticTier", "TacticUp"), ("survivalTier", "SurvivalUp")]
    scrolls = [sum(1 for i in items if _kind(i) == ("BagItem", affix)) for _, affix in stats]
    main = scrolls.index(max(scrolls))  # ties go to the first, as in the game
    for index, (field, affix) in enumerate(stats):
        colorless = affixes.count("ColorlessUp") if index == main else 0
        owner.fields[field] = 1 + scrolls[index] + affixes.count(affix) + colorless


# ---------------------------------------------------------------- run tools

def _restart(files: dict[int, HXSFile], chunks: dict[int, bytes], run: _Run, level: str | None) -> None:
    """Drops the live level, so the game rebuilds it from the level-start checkpoint."""
    if not run or run.checkpoint is None:
        raise ValueError("This save has no level-start checkpoint to restart from.")
    if level:
        run.checkpoint.fields["mainLevel"] = level
        run.checkpoint.fields.update(LEVEL_BOUND_FIELDS)
    files.pop(GAME, None)
    chunks.pop(GAME, None)


def restore_run(files: dict[int, HXSFile], chunks: dict[int, bytes], other_files: dict[int, HXSFile],
                other_chunks: dict[int, bytes]) -> None:
    """Replaces the run with the one in another save, keeping this save's progress."""
    checkpoint = other_files.get(CHECKPOINT)
    if checkpoint is None:
        raise ValueError("The backup has no run.")
    user = _users(files)[0][1]
    # Without a live level the game loads the checkpoint's `User`, so it has to be the current one.
    # A root is written under the file's own description of its class, so borrow that while writing.
    schema, user.schema = user.schema, _schema(checkpoint, "User")
    try:
        checkpoint.roots = [user, _root(checkpoint, "tool.GameData")]
        restored = checkpoint.serialise()
    except ValueError as error:
        raise ValueError("The backup profile is too new to hold this save's progress.") from error
    finally:
        user.schema = schema
    for bit in RUN_CHUNKS:
        files.pop(bit, None)
        chunks.pop(bit, None)
    chunks[CHECKPOINT] = restored
    files[CHECKPOINT] = HXSFile.from_bytes(restored, shims="deadcells")
    if GAME in other_chunks:
        chunks[GAME] = other_chunks[GAME]
        files[GAME] = other_files[GAME]


def user_chunk(files: dict[int, HXSFile]) -> bytes:
    """An `S_User` chunk holding the `User` the game would load."""
    file, user = _users(files)[0]
    roots, file.roots = file.roots, [user]
    try:
        return file.serialise()
    finally:
        file.roots = roots


def _abandon(files: dict[int, HXSFile], chunks: dict[int, bytes], catalog: dict, fresh: bool) -> None:
    """Ends the run, keeping gold aside as dying would."""
    run = _Run(files)
    user = _users(files)[0][1].fields
    if run and not fresh:
        unlocked = {p.fields["itemId"] for p in user["itemMeta"].fields["itemProgress"] or [] if p.fields["unlocked"]}
        kept = max((catalog["items"][i].get("money", 0) for i in catalog["tiers"]["money"] if i in unlocked), default=0)
        money = run.datas[0][1].fields["money"]
        if money > 0:
            for _, each in _users(files):
                each.fields["deathMoney"] = min(money, kept)
    # Without a live level the checkpoint holds the current profile, so it becomes `S_User`.
    if GAME not in files and CHECKPOINT in files:
        chunks[USER] = user_chunk(files)
        files[USER] = HXSFile.from_bytes(chunks[USER], shims="deadcells")
    for bit in RUN_CHUNKS:
        files.pop(bit, None)
        chunks.pop(bit, None)
