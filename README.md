# FaB Legality Changes

An interactive timeline of every **Flesh and Blood Classic Constructed** ban, suspension and unban, drawn as a Gantt chart against booster set releases, heroes entering the format and Living Legend retirements.

**The overview.** Each card gets a row with a bar for every stretch it spent banned (red) or suspended (amber). Two rows under the cards show a small portrait of each hero, cropped from its card art: once when it enters CC (green ring) and again when it retires to Living Legend (slate ring). Hover a portrait for its dates. Signature weapons that went Living Legend aren't drawn. You can search, filter (banned or suspended now, legal again, change pending, ever suspended), and sort by date, time restricted or name. Below the chart sits a full change log in date order.

**One card in detail.** Pick a card from the menu, or click its row, to see its whole history on a timeline:

- each ban, suspension and unban, with announcement and effective dates and links to the official articles
- other cards changed in the same announcement
- for suspensions, LSS's "until X becomes Living Legend" condition, and whether that's actually how it ended
- the format on each of those dates: how many booster sets were out, the latest one, and every hero legal in CC
- between changes, what happened to the format: sets released, heroes entering, heroes retiring

Dashed lines on the chart mark the pinned card's changes, so you can see what else moved at the same time.

Deep links work too. `…/#plunder-run` opens the page with Plunder Run pinned.

## How it works

```
fab-cube CSVs ──► scripts/build_data.py ──► data/bans.json ──┐
data/overrides.tsv ──┘                                       ├──► index.html + app.js
                                      data/sets.json ────────┘
```

| File | What it is | Maintained by |
|---|---|---|
| `index.html`, `styles.css`, `app.js` | The page. Plain HTML/CSS/JS, no libraries, no build step | Hand |
| `data/bans.json` | Ban intervals and Living Legend entries | `scripts/build_data.py` |
| `data/sets.json` | Set release dates drawn as vertical rules | Hand |
| `data/overrides.tsv` | Official changes fab-cube hasn't published yet | Hand |
| `data/portraits/` | 64 px hero portraits cropped from card art, one `.webp` per hero | `scripts/build_data.py` |
| `scripts/build_data.py` | Downloads fab-cube data, builds `bans.json` and makes any missing portraits | Hand |

The build script also checks the dates in `sets.json` against fab-cube and prints a warning if one disagrees. fab-cube doesn't mark which sets are main booster sets, so the list itself stays hand-picked.

### Data source

Everything comes from the community-maintained [fab-cube card database](https://github.com/the-fab-cube/flesh-and-blood-cards), on its `develop` branch:

| fab-cube file | Used for |
|---|---|
| `banned-cc.csv`, `suspended-cc.csv` | Ban and suspension events, one row per card pitch, with announcement date, effective date and article link |
| `living-legend-cc.csv` | Heroes and weapons retired to Living Legend |
| `card.csv` | Finding the heroes (adult heroes only, skipping any fab-cube marks as not CC legal) |
| `card-printing.csv`, `set.csv`, `set-printing.csv` | Each card's and hero's first release date, and each hero's card image link |

A hero counts as legal in CC from its first printing until its Living Legend date. Classic Constructed has no rotation, so every released set stays legal.

fab-cube sometimes trails an announcement by a few days. When that happens, add the missing ban or unban rows to `data/overrides.tsv` using the same columns as `banned-cc.csv`. (Overrides cover bans only. Suspensions are rare, so add support for them if one is ever needed.) The build script ignores any override that fab-cube already has, so stale rows do no harm, but you can delete them once upstream catches up.

### `bans.json` format

```jsonc
{
  "updated": "2026-12-01",          // last date the data actually changed
  "source": "the-fab-cube/flesh-and-blood-cards@develop",
  "bans": [{
    "n": "Plunder Run",             // card name
    "p": ["1", "2", "3"],           // banned pitches: 1 red, 2 yellow, 3 blue, "" none
    "r": "2021-09-24",              // first release date
    "iv": [{                        // one entry per ban or suspension
      "k": "b",                     // "b" ban, "s" suspension
      "s": "2022-01-17", "sa": "2022-01-12", "su": "https://…",   // start: effective, announced, article
      "e": "2026-12-07", "ea": "2026-11-30", "eu": "https://…",   // end (e is null while ongoing)
      "until": "until X becomes Living Legend"                     // suspensions only
    }]
  }],
  "ll": [{ "n": "Briar, Warden of Thorns", "d": "2023-09-22", "u": "https://…" }],
  "heroes": [{                      // every CC hero
    "n": "Briar, Warden of Thorns", "c": "Elemental, Runeblade",   // name, classes and talents
    "d": "2021-09-24", "set": "ELE",                              // first release
    "ll": "2023-09-22",                                           // Living Legend date, if any
    "img": "https://legendstory-production-s3-public.s3.amazonaws.com/…", // source card image
    "pic": "data/portraits/briar-warden-of-thorns.webp"                  // cropped portrait
  }]
}
```

Printings of the same card with identical histories share one row. Printings with different histories, like Bonds of Ancestry (Red) versus Yellow and Blue, get separate rows.

## Running locally

```bash
pip install pillow                # once, for hero portraits
python3 scripts/build_data.py     # refresh data/bans.json and any new portraits
python3 -m http.server            # then open http://localhost:8000
```

The page loads its JSON with `fetch()`, so opening `index.html` straight from disk won't work. Serve the folder instead.

Useful flags for the build script:

```bash
python3 scripts/build_data.py --ref <branch|tag|sha>   # build from another fab-cube revision
python3 scripts/build_data.py --source-dir path/to/csvs # build from local CSV copies
python3 scripts/build_data.py --redo-portraits          # re-crop every portrait
```

## Automation

Two GitHub Actions workflows live in `.github/workflows/`.

- **`update-data.yml`** rebuilds `bans.json` (plus portraits for any new heroes) every Tuesday and opens a pull request if anything changed. You can also run it by hand from the Actions tab right after an announcement.
- **`pages.yml`** deploys the site to GitHub Pages on every push to `main`.

One-time repo settings:

1. **Settings › Pages ›** set the source to **GitHub Actions**.
2. **Settings › Actions › General › Workflow permissions ›** tick **Allow GitHub Actions to create and approve pull requests**.

## Known gaps

- Hero data is only as current as fab-cube. As of December 2026 fab-cube has no entries for Usurp the Shadow Throne, so heroes from that set don't appear yet. They'll show up on the next weekly rebuild after fab-cube adds them.
- Hero portraits are cropped by one fixed rule (`CROP` in `scripts/build_data.py`). It suits every current hero; if a new one looks off-centre, add it to `CROP_OVERRIDES`, delete its file in `data/portraits/` and rebuild. Heroes without a portrait show their initials.
- Set releases are hand-maintained in `data/sets.json`, so new sets need a one-line addition. Outbreak's three-letter code isn't public yet, so its chart label uses the full name for now.
- This covers Classic Constructed only.

## Credits

Card legality data from [the-fab-cube/flesh-and-blood-cards](https://github.com/the-fab-cube/flesh-and-blood-cards). Hero portraits are cropped from Legend Story Studios card art (downloaded once from LSS's card image host and kept in `data/portraits/`); the art belongs to LSS and its artists. Flesh and Blood is a trademark of Legend Story Studios. This is an unofficial fan project, and it isn't affiliated with or endorsed by LSS.
