#!/usr/bin/env python3
"""
Build data/bans.json for the Classic Constructed ban timeline.

What this script does
---------------------
1. Downloads tab-separated files from the community-maintained fab-cube
   card database (https://github.com/the-fab-cube/flesh-and-blood-cards):
     - banned-cc.csv          one row per ban OR unban event, per card pitch
     - suspended-cc.csv       one row per suspension OR its end, per card pitch
     - living-legend-cc.csv   one row per hero or weapon retired to Living Legend
     - card.csv               every card, used to find the heroes
     - card-printing.csv      every printing, used for first-release dates
     - set.csv, set-printing.csv   set codes and release dates
2. Merges in data/overrides.tsv, a hand-maintained file for official ban
   announcements that fab-cube hasn't picked up yet. Rows already present
   upstream get de-duplicated, so overrides can stay put until you tidy them.
3. Pairs each ban (or suspension) event with the next matching end event for
   the same card to build intervals, then groups pitches that share identical
   histories into a single chart row (e.g. "Bonds of Ancestry" Yellow + Blue).
4. Lists every Classic Constructed hero with its first release date and, if
   it has one, its Living Legend date.
5. Makes a small round-ready portrait for each hero, cropped from its card
   art, in data/portraits/. Existing portraits are kept, so each image is
   only downloaded once. Needs Pillow; without it, this step is skipped and
   the page shows initials for heroes that have no portrait yet.
6. Checks the hand-maintained data/sets.json dates against fab-cube.
7. Writes data/bans.json, which index.html loads at runtime.

Usage
-----
    python3 scripts/build_data.py                  # pull from fab-cube's develop branch
    python3 scripts/build_data.py --ref main       # pull from another branch, tag or commit
    python3 scripts/build_data.py --source-dir DIR # read local CSVs instead of downloading
    python3 scripts/build_data.py --redo-portraits # re-crop every portrait (after changing CROP)

Stdlib only apart from the optional Pillow (pip install pillow) for portraits.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import sys
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

# Repo root is one level up from this script's folder.
ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "data" / "bans.json"
OVERRIDES_FILE = ROOT / "data" / "overrides.tsv"
SETS_FILE = ROOT / "data" / "sets.json"
PORTRAIT_DIR = ROOT / "data" / "portraits"

# Portrait crop, as fractions of the card image: a square centred on
# (x, y), with sides `w` of the card width. On LSS hero cards that's the
# hero's head and shoulders. Add a name to CROP_OVERRIDES if one looks off.
CROP = {"x": 0.5, "y": 0.29, "w": 0.44}
CROP_OVERRIDES: dict[str, dict] = {}
PORTRAIT_PX = 64          # saved size; shown at about 20-24 px, so sharp on 2x screens

# fab-cube publishes English CSVs under this path. Their default branch is
# "develop"; "main" lags behind, so develop is the sensible default.
RAW_BASE = "https://raw.githubusercontent.com/the-fab-cube/flesh-and-blood-cards/{ref}/csvs/english/{name}"
BANNED_FILE = "banned-cc.csv"
SUSPENDED_FILE = "suspended-cc.csv"
LL_FILE = "living-legend-cc.csv"
CARD_FILE = "card.csv"
PRINTING_FILE = "card-printing.csv"
SET_FILE = "set.csv"
SET_PRINTING_FILE = "set-printing.csv"

# card.csv has long rules-text fields; the csv module's default limit is too small.
csv.field_size_limit(10**8)


# --------------------------------------------------------------------------
# Loading
# --------------------------------------------------------------------------

def read_tsv_text(text: str) -> list[dict]:
    """Parse fab-cube's tab-separated text into a list of row dicts."""
    return list(csv.DictReader(io.StringIO(text), delimiter="\t"))


def fetch(name: str, ref: str, source_dir: Path | None) -> list[dict]:
    """Load one fab-cube CSV, either from disk or straight from GitHub."""
    if source_dir:
        return read_tsv_text((source_dir / name).read_text(encoding="utf-8"))
    url = RAW_BASE.format(ref=ref, name=name)
    with urllib.request.urlopen(url, timeout=60) as resp:
        return read_tsv_text(resp.read().decode("utf-8"))


def load_overrides() -> list[dict]:
    """
    Load hand-entered rows. Same columns as banned-cc.csv; lines starting
    with '#' are comments so you can note why each row exists.
    """
    if not OVERRIDES_FILE.exists():
        return []
    lines = [ln for ln in OVERRIDES_FILE.read_text(encoding="utf-8").splitlines()
             if ln.strip() and not ln.lstrip().startswith("#")]
    return read_tsv_text("\n".join(lines))


# --------------------------------------------------------------------------
# Transforming
# --------------------------------------------------------------------------

def day(iso: str) -> str:
    """Trim fab-cube's '2022-01-17T00:00:00.000Z' timestamps down to '2022-01-17'."""
    return iso[:10]


def event_key(row: dict) -> tuple:
    """Identity of a ban/unban event, used to drop overrides that upstream now has."""
    return (row["Card Unique ID"], row["Status Active"], day(row["Date In Effect"]))


def build_intervals(rows: list[dict], kind: str, intervals: dict, meta: dict) -> None:
    """
    Walk events in date order and pair each start (Status Active = Yes) with
    the next end (No) for the same card, adding to `intervals` in place.

      kind       "b" for bans, "s" for suspensions
      intervals  card uid -> list of {k, s, sa, su, e, ea, eu[, until]}
                 s/e = effective start/end date, sa/ea = announcement dates,
                 su/eu = announcement article URLs. e is None while ongoing.
                 Suspensions also carry `until`, LSS's stated end condition,
                 e.g. "until Bravo, Star of the Show becomes Living Legend".
      meta       card uid -> (card name, pitch string)
    """
    what = "ban" if kind == "b" else "suspension"

    for r in sorted(rows, key=lambda r: (r["Date In Effect"], r["Status Active"])):
        uid = r["Card Unique ID"]
        meta[uid] = (r["Card Name"], r["Card Pitch"])
        effective, announced, article = day(r["Date In Effect"]), day(r["Date Announced"]), r["Legality Article"]

        if r["Status Active"] == "Yes":
            # A new ban or suspension opens a fresh interval.
            iv = {"k": kind, "s": effective, "sa": announced, "su": article, "e": None}
            until = (r.get("Planned End") or "").strip()
            if until:
                iv["until"] = until
            intervals[uid].append(iv)
        else:
            # An end event closes the most recent open interval of the same kind.
            open_iv = next((iv for iv in reversed(intervals[uid]) if iv["k"] == kind), None)
            if open_iv and open_iv["e"] is None:
                open_iv.update(e=effective, ea=announced, eu=article)
            else:
                # Flag it so a data problem doesn't vanish silently.
                print(f"warning: {what} end with no open {what}: {r['Card Name']} {effective}", file=sys.stderr)


def hero_images(printings: list[dict], card_first: dict) -> dict:
    """
    card uid -> card image URL (LSS's own card image host), for the chart's
    hero icons. Prefers a printing from the card's first set with the
    standard art, so the icon matches what players first saw.
    """
    best: dict[str, tuple] = {}
    for p in printings:
        url, uid = p.get("Image URL", "").strip(), p["Card Unique ID"]
        if not url.startswith("https://"):
            continue
        first_set = card_first.get(uid, ("", ""))[1]
        # Lower is better: first set, standard art, not the back of a card
        rank = (p["Set ID"] != first_set, bool(p.get("Art Variations", "").strip()), "_BACK" in url)
        if uid not in best or rank < best[uid][0]:
            best[uid] = (rank, url)
    return {uid: url for uid, (rank, url) in best.items()}


def release_dates(printings: list[dict], sets: list[dict], set_printings: list[dict]) -> tuple[dict, dict]:
    """
    Returns
      set_dates:  set code (e.g. "HVY") -> earliest release date of any edition
      card_first: card uid -> (first release date, set code) across all printings
    """
    code_of = {s["Unique ID"]: s["Identifier"] for s in sets}
    set_dates: dict[str, str] = {}
    for sp in set_printings:
        d, code = day(sp["Initial Release Date"]), code_of.get(sp["Set Unique ID"])
        if d and code and (code not in set_dates or d < set_dates[code]):
            set_dates[code] = d

    card_first: dict[str, tuple[str, str]] = {}
    for p in printings:
        d = set_dates.get(p["Set ID"])
        uid = p["Card Unique ID"]
        if d and (uid not in card_first or d < card_first[uid][0]):
            card_first[uid] = (d, p["Set ID"])
    return set_dates, card_first


def build_heroes(cards: list[dict], card_first: dict, images: dict, living_legends: list[dict]) -> list[dict]:
    """
    Every hero that can be played in Classic Constructed: adult heroes only
    (young heroes are Blitz-sized), skipping anything fab-cube marks as not
    CC legal and special heroes with no dated printing (e.g. event-only ones).
    Each entry: n name, c classes/talents, d first release, set first set,
    ll Living Legend effective date (absent while still legal), img card image URL.
    """
    ll_date = {r["Card Name"]: day(r["Date In Effect"]) for r in living_legends}
    out = []
    for c in cards:
        types = [t.strip() for t in c["Types"].split(",")]
        if "Hero" not in types or "Young" in types or c.get("CC Legal") == "No":
            continue
        first = card_first.get(c["Unique ID"])
        if not first:
            continue
        h = {"n": c["Name"], "c": ", ".join(t for t in types if t != "Hero"), "d": first[0], "set": first[1]}
        if c["Name"] in ll_date:
            h["ll"] = ll_date[c["Name"]]
        if c["Unique ID"] in images:
            h["img"] = images[c["Unique ID"]]
        out.append(h)
    out.sort(key=lambda h: (h["d"], h["n"]))
    return out


def slug(name: str) -> str:
    """'Lexi, Livewire' -> 'lexi-livewire', for portrait file names."""
    out = "".join(c if c.isalnum() else "-" for c in name.lower())
    return "-".join(part for part in out.split("-") if part)


def make_portraits(heroes: list[dict], redo: bool) -> None:
    """
    Download each hero's card image once and save a square crop of the face
    as data/portraits/<slug>.webp, then point the hero's `pic` at it.
    """
    try:
        from PIL import Image
    except ImportError:
        print("warning: Pillow not installed, skipping new portraits (pip install pillow)", file=sys.stderr)
        Image = None

    PORTRAIT_DIR.mkdir(parents=True, exist_ok=True)
    made = 0
    for h in heroes:
        path = PORTRAIT_DIR / f"{slug(h['n'])}.webp"
        if Image and h.get("img") and (redo or not path.exists()):
            try:
                with urllib.request.urlopen(h["img"], timeout=60) as resp:
                    card = Image.open(io.BytesIO(resp.read())).convert("RGB")
                c = {**CROP, **CROP_OVERRIDES.get(h["n"], {})}
                w, ht = card.size
                half = c["w"] * w / 2
                box = (round(c["x"] * w - half), round(c["y"] * ht - half),
                       round(c["x"] * w + half), round(c["y"] * ht + half))
                card.crop(box).resize((PORTRAIT_PX, PORTRAIT_PX), Image.LANCZOS).save(path, "WEBP", quality=82)
                made += 1
            except Exception as err:  # one bad image shouldn't stop the data build
                print(f"warning: no portrait for {h['n']}: {err}", file=sys.stderr)
        if path.exists():
            h["pic"] = f"data/portraits/{path.name}"
    if made:
        print(f"made {made} portrait(s)", file=sys.stderr)


def check_sets(set_dates: dict) -> None:
    """Warn when a hand-entered date in data/sets.json disagrees with fab-cube."""
    if not SETS_FILE.exists():
        return
    for st in json.loads(SETS_FILE.read_text(encoding="utf-8"))["sets"]:
        upstream = set_dates.get(st["code"])
        if upstream and upstream != st["date"]:
            print(f"warning: sets.json says {st['code']} released {st['date']}, fab-cube says {upstream}", file=sys.stderr)


def group_rows(intervals: dict, meta: dict, card_first: dict) -> list[dict]:
    """
    Collapse printings of the same card that share identical ban histories
    into one chart row. Pitches: "1" red, "2" yellow, "3" blue, "" none
    (weapons, equipment, heroes). Each row also gets r, the card's first
    release date, so the page can show how long it was legal before a ban.
    """
    groups: dict[tuple, dict] = {}
    for uid, ivs in intervals.items():
        ivs.sort(key=lambda iv: iv["s"])
        name, pitch = meta[uid]
        key = (name, json.dumps(ivs, sort_keys=True))
        g = groups.setdefault(key, {"n": name, "p": [], "iv": ivs})
        g["p"].append(pitch)
        released = card_first.get(uid, ("",))[0]
        if released and (not g.get("r") or released < g["r"]):
            g["r"] = released

    out = list(groups.values())
    for g in out:
        g["p"].sort()
    # Stable default order: first ban date, then name.
    out.sort(key=lambda g: (g["iv"][0]["s"], g["n"]))
    return out


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ref", default="develop", help="fab-cube branch, tag or commit (default: develop)")
    ap.add_argument("--source-dir", type=Path, help="read CSVs from this folder instead of downloading")
    ap.add_argument("--redo-portraits", action="store_true", help="re-crop every hero portrait")
    args = ap.parse_args()

    load = lambda name: fetch(name, args.ref, args.source_dir)
    banned = load(BANNED_FILE)
    suspended = load(SUSPENDED_FILE)
    living_legends = load(LL_FILE)
    cards = load(CARD_FILE)
    printings = load(PRINTING_FILE)
    set_dates, card_first = release_dates(printings, load(SET_FILE), load(SET_PRINTING_FILE))

    # Merge overrides, skipping any event upstream already records.
    seen = {event_key(r) for r in banned}
    extra = [r for r in load_overrides() if event_key(r) not in seen]
    if extra:
        print(f"applying {len(extra)} override row(s) not yet in fab-cube", file=sys.stderr)
    banned += extra

    intervals: dict[str, list[dict]] = defaultdict(list)
    meta: dict[str, tuple[str, str]] = {}
    build_intervals(banned, "b", intervals, meta)
    build_intervals(suspended, "s", intervals, meta)
    check_sets(set_dates)
    payload = {
        # The page shows this so readers know how fresh the data is. It only
        # changes when the underlying events change (see below), which keeps
        # the scheduled workflow from opening no-op pull requests.
        "updated": None,
        "source": f"the-fab-cube/flesh-and-blood-cards@{args.ref}" if not args.source_dir else str(args.source_dir),
        "bans": group_rows(intervals, meta, card_first),
        "ll": sorted(
            ({"n": r["Card Name"], "d": day(r["Date In Effect"]), "u": r.get("Legality Article", "")}
             for r in living_legends),
            key=lambda x: (x["d"], x["n"]),
        ),
        "heroes": build_heroes(cards, card_first, hero_images(printings, card_first), living_legends),
    }
    make_portraits(payload["heroes"], args.redo_portraits)

    # Only bump the "updated" stamp when the actual data changed.
    previous = json.loads(OUT_FILE.read_text(encoding="utf-8")) if OUT_FILE.exists() else {}
    same = all(previous.get(k) == payload[k] for k in ("bans", "ll", "heroes"))
    payload["updated"] = previous.get("updated") if same and previous.get("updated") else \
        datetime.now(timezone.utc).strftime("%Y-%m-%d")

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT_FILE.relative_to(ROOT)}: {len(payload['bans'])} ban rows, "
          f"{len(payload['ll'])} Living Legend entries, {len(payload['heroes'])} heroes "
          f"({'unchanged' if same else 'changed'})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
