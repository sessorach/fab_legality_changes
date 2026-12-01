#!/usr/bin/env python3
"""
Build data/bans.json for the Classic Constructed ban timeline.

What this script does
---------------------
1. Downloads two tab-separated files from the community-maintained
   fab-cube card database (https://github.com/the-fab-cube/flesh-and-blood-cards):
     - banned-cc.csv          one row per ban OR unban event, per card printing/pitch
     - living-legend-cc.csv   one row per hero or weapon retired to Living Legend
2. Merges in data/overrides.tsv, a hand-maintained file for official
   announcements that fab-cube hasn't picked up yet. Rows already present
   upstream get de-duplicated, so overrides can stay put until you tidy them.
3. Pairs each ban event with the next unban event for the same card to build
   ban intervals, then groups pitches that share identical intervals into a
   single chart row (e.g. "Bonds of Ancestry" Yellow + Blue).
4. Writes data/bans.json, which index.html loads at runtime.

Usage
-----
    python3 scripts/build_data.py                  # pull from fab-cube's develop branch
    python3 scripts/build_data.py --ref main       # pull from another branch, tag or commit
    python3 scripts/build_data.py --source-dir DIR # read local CSVs instead of downloading

Stdlib only, so it runs anywhere Python 3.9+ does (including GitHub Actions)
without a requirements file.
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

# fab-cube publishes English CSVs under this path. Their default branch is
# "develop"; "main" lags behind, so develop is the sensible default.
RAW_BASE = "https://raw.githubusercontent.com/the-fab-cube/flesh-and-blood-cards/{ref}/csvs/english/{name}"
BANNED_FILE = "banned-cc.csv"
LL_FILE = "living-legend-cc.csv"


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


def build_intervals(rows: list[dict]) -> tuple[dict, dict]:
    """
    Walk events in date order and pair bans with later unbans.

    Returns
      intervals: card printing uid -> list of {s, sa, su, e, ea, eu}
                 s/e = effective ban/unban date, sa/ea = announcement dates,
                 su/eu = announcement article URLs. e is None while still banned.
      meta:      card printing uid -> (card name, pitch string)
    """
    intervals: dict[str, list[dict]] = defaultdict(list)
    meta: dict[str, tuple[str, str]] = {}

    for r in sorted(rows, key=lambda r: (r["Date In Effect"], r["Status Active"])):
        uid = r["Card Unique ID"]
        meta[uid] = (r["Card Name"], r["Card Pitch"])
        effective, announced, article = day(r["Date In Effect"]), day(r["Date Announced"]), r["Legality Article"]

        if r["Status Active"] == "Yes":
            # A new ban opens a fresh interval.
            intervals[uid].append({"s": effective, "sa": announced, "su": article, "e": None})
        else:
            # An unban closes the most recent open interval, if there is one.
            open_iv = intervals[uid][-1] if intervals[uid] else None
            if open_iv and open_iv["e"] is None:
                open_iv.update(e=effective, ea=announced, eu=article)
            else:
                # Unban without a recorded ban (e.g. a card that was suspended
                # rather than banned). Flag it so it doesn't vanish silently.
                print(f"warning: unban with no open ban: {r['Card Name']} {effective}", file=sys.stderr)

    return intervals, meta


def group_rows(intervals: dict, meta: dict) -> list[dict]:
    """
    Collapse printings of the same card that share identical ban histories
    into one chart row. Pitches: "1" red, "2" yellow, "3" blue, "" none
    (weapons, equipment, heroes).
    """
    groups: dict[tuple, dict] = {}
    for uid, ivs in intervals.items():
        name, pitch = meta[uid]
        key = (name, json.dumps(ivs, sort_keys=True))
        g = groups.setdefault(key, {"n": name, "p": [], "iv": ivs})
        g["p"].append(pitch)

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
    args = ap.parse_args()

    banned = fetch(BANNED_FILE, args.ref, args.source_dir)
    living_legends = fetch(LL_FILE, args.ref, args.source_dir)

    # Merge overrides, skipping any event upstream already records.
    seen = {event_key(r) for r in banned}
    extra = [r for r in load_overrides() if event_key(r) not in seen]
    if extra:
        print(f"applying {len(extra)} override row(s) not yet in fab-cube", file=sys.stderr)
    banned += extra

    intervals, meta = build_intervals(banned)
    payload = {
        # The page shows this so readers know how fresh the data is. It only
        # changes when the underlying events change (see below), which keeps
        # the scheduled workflow from opening no-op pull requests.
        "updated": None,
        "source": f"the-fab-cube/flesh-and-blood-cards@{args.ref}" if not args.source_dir else str(args.source_dir),
        "bans": group_rows(intervals, meta),
        "ll": sorted(
            ({"n": r["Card Name"], "d": day(r["Date In Effect"]), "u": r.get("Legality Article", "")}
             for r in living_legends),
            key=lambda x: (x["d"], x["n"]),
        ),
    }

    # Only bump the "updated" stamp when the actual data changed.
    previous = json.loads(OUT_FILE.read_text(encoding="utf-8")) if OUT_FILE.exists() else {}
    same = all(previous.get(k) == payload[k] for k in ("bans", "ll"))
    payload["updated"] = previous.get("updated") if same and previous.get("updated") else \
        datetime.now(timezone.utc).strftime("%Y-%m-%d")

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT_FILE.relative_to(ROOT)}: {len(payload['bans'])} ban rows, "
          f"{len(payload['ll'])} Living Legend entries ({'unchanged' if same else 'changed'})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
