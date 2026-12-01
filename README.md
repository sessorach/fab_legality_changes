# FaB Legality Changes

An interactive timeline of every **Flesh and Blood Classic Constructed** ban and unban, drawn as a Gantt chart against booster set releases and Living Legend retirements.

Each card gets a row with a bar for every stretch it spent on the ban list. Hover a bar for its dates and duration, or click it to pin the full history with links to the official announcements. You can search, filter (banned now, unbanned since, change pending), and sort by date, ban length or name. Below the chart sits a full change log in date order.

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
| `scripts/build_data.py` | Downloads fab-cube data and builds `bans.json` (stdlib only) | Hand |

### Data source

Ban events come from the community-maintained [fab-cube card database](https://github.com/the-fab-cube/flesh-and-blood-cards) (`banned-cc.csv` and `living-legend-cc.csv` on its `develop` branch). fab-cube records each official Legend Story Studios announcement with its announcement date, effective date and article link.

fab-cube sometimes trails an announcement by a few days. When that happens, add the missing rows to `data/overrides.tsv` using the same columns. The build script ignores any override that fab-cube already has, so stale rows do no harm, but you can delete them once upstream catches up.

### `bans.json` format

```jsonc
{
  "updated": "2026-12-01",          // last date the data actually changed
  "source": "the-fab-cube/flesh-and-blood-cards@develop",
  "bans": [{
    "n": "Plunder Run",             // card name
    "p": ["1", "2", "3"],           // banned pitches: 1 red, 2 yellow, 3 blue, "" none
    "iv": [{                        // one entry per time on the ban list
      "s": "2022-01-17", "sa": "2022-01-12", "su": "https://…",   // ban: effective, announced, article
      "e": "2026-12-07", "ea": "2026-11-30", "eu": "https://…"    // unban (e is null while still banned)
    }]
  }],
  "ll": [{ "n": "Briar, Warden of Thorns", "d": "2023-09-22", "u": "https://…" }]
}
```

Printings of the same card with identical histories share one row. Printings with different histories, like Bonds of Ancestry (Red) versus Yellow and Blue, get separate rows.

## Running locally

```bash
python3 scripts/build_data.py     # refresh data/bans.json
python3 -m http.server            # then open http://localhost:8000
```

The page loads its JSON with `fetch()`, so opening `index.html` straight from disk won't work. Serve the folder instead.

Useful flags for the build script:

```bash
python3 scripts/build_data.py --ref <branch|tag|sha>   # build from another fab-cube revision
python3 scripts/build_data.py --source-dir path/to/csvs # build from local CSV copies
```

## Automation

Two GitHub Actions workflows live in `.github/workflows/`.

- **`update-data.yml`** rebuilds `bans.json` every Tuesday and opens a pull request if anything changed. You can also run it by hand from the Actions tab right after an announcement.
- **`pages.yml`** deploys the site to GitHub Pages on every push to `main`.

One-time repo settings:

1. **Settings › Pages ›** set the source to **GitHub Actions**.
2. **Settings › Actions › General › Workflow permissions ›** tick **Allow GitHub Actions to create and approve pull requests**.

## Known gaps

- Suspensions aren't drawn. Bloodsheath Skeleta's suspension before its July 2023 ban and Bull's Eye Bracers' move from banned to suspended in September 2023 only show up as the ban portion.
- Set releases are hand-maintained in `data/sets.json`, so new sets need a one-line addition. Outbreak's three-letter code isn't public yet, so its chart label uses the full name for now.
- This covers Classic Constructed only. fab-cube also tracks Silver Age, Blitz, Living Legend and Commoner bans, which could become a format switcher later.

## Credits

Card legality data from [the-fab-cube/flesh-and-blood-cards](https://github.com/the-fab-cube/flesh-and-blood-cards). Flesh and Blood is a trademark of Legend Story Studios. This is an unofficial fan project, and it isn't affiliated with or endorsed by LSS.
