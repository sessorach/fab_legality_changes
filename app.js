/* ==========================================================================
   FaB CC Ban Timeline
   Loads data/bans.json (built by scripts/build_data.py) and data/sets.json
   (hand-maintained), then draws:
     - a Gantt-style SVG chart: one row per restricted card (bans and
       suspensions), set releases as vertical rules, hero arrivals and
       Living Legend retirements as marker rows, a "today" line
     - a pinned detail panel: one card's full legality history, with the
       sets released and heroes arriving or retiring around each change
     - a chronological change log table
   No libraries and no build step. Everything re-renders from state on input.
   ========================================================================== */
(() => {
  "use strict";

  // ----- Constants ---------------------------------------------------------

  const DAY = 864e5;
  const NOW = Date.now();
  const TODAY = new Date(NOW - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const CHART_START = toTime("2021-01-01");   // first CC ban was March 2021
  const PITCH_COLOR = { "1": "var(--p1)", "2": "var(--p2)", "3": "var(--p3)" };
  const PITCH_NAME  = { "1": "Red", "2": "Yellow", "3": "Blue" };

  // Per-kind wording and colors: "b" ban, "s" suspension
  const KIND = {
    b: { start: "Banned", end: "Unbanned", noun: "ban", color: "var(--blood)", fade: "fade", hatch: "hatch" },
    s: { start: "Suspended", end: "Suspension lifted", noun: "suspension", color: "var(--susp)", fade: "fadeS", hatch: "hatchS" },
  };

  // Layout, in SVG pixels
  const ROW_H = 26;        // height of one card row
  const TOP = 58;          // space above the first row for set labels
  const BOTTOM = 30;       // space for year labels
  const RIGHT = 24;
  const LL_H = 66;         // Living Legend row: hero icons in two lanes
  const ICON = 24;         // hero icon diameter
  // Where the face usually sits on a hero card, as fractions of the card:
  // icon centred at (CROP_X, CROP_Y), icon diameter = CROP_W of the card width.
  const CROP_X = 0.5, CROP_Y = 0.29, CROP_W = 0.44, CARD_RATIO = 762 / 546;

  const $ = (id) => document.getElementById(id);

  // ----- Small helpers -----------------------------------------------------

  /** Parse 'YYYY-MM-DD' as local midnight, so dates don't shift by timezone. */
  function toTime(d) { return +new Date(d + "T00:00:00"); }

  /** 'Jan 17, 2022' */
  function fmt(d) {
    return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  /** Human duration between two timestamps: '4 yr 10 mo (1,785 days)'. */
  function duration(a, b, withDays = true) {
    const days = Math.round((b - a) / DAY);
    const y = Math.floor(days / 365.25);
    const m = Math.floor((days - y * 365.25) / 30.44);
    const parts = [];
    if (y) parts.push(y + " yr");
    if (m) parts.push(m + " mo");
    if (!parts.length) return days === 1 ? "1 day" : `${days} days`;
    return withDays ? `${parts.join(" ")} (${days.toLocaleString()} days)` : parts.join(" ");
  }

  /** Escape text before it goes into an HTML/SVG string. Data is never markup. */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /** Only allow http(s) links from the data into href attributes. */
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? esc(u) : "#"; }

  /** External link to an announcement article. */
  function link(url, text) { return url ? `<a href="${safeUrl(url)}" target="_blank" rel="noopener">${text}</a>` : text; }

  /** URL-friendly id for deep links: 'Plunder Run' -> 'plunder-run'. */
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

  /** Pitches with a color (weapons/equipment have pitch ""). */
  function pitches(r) { return r.p.filter(Boolean); }

  /** Display name, adding the colors when only some pitches are affected. */
  function label(r) {
    const p = pitches(r);
    return p.length && p.length < 3 ? `${r.n} (${p.map((x) => PITCH_NAME[x]).join(", ")})` : r.n;
  }

  /** Interval kind; data built before suspensions existed has no k and is a ban. */
  function kind(iv) { return iv.k === "s" ? "s" : "b"; }

  // ----- Data prep ---------------------------------------------------------

  /**
   * Add derived fields to each card row:
   *   status  'banned' | 'suspended' (now) | 'legal' (again) | 'pending' (a change announced, not yet effective)
   *   start   first ban/suspension timestamp
   *   total   total milliseconds banned or suspended so far
   *   id      deep-link slug, unique per row
   */
  function prepare(bans) {
    const used = new Set();
    return bans.map((r, i) => {
      const iv = [...r.iv].sort((a, b) => a.s.localeCompare(b.s));
      const last = iv[iv.length - 1];
      const end = last.e ? toTime(last.e) : null;
      let status = "legal";
      if (iv.some((x) => toTime(x.s) > NOW || (x.e && toTime(x.e) > NOW))) status = "pending";
      else if (end === null) status = kind(last) === "s" ? "suspended" : "banned";

      const total = iv.reduce((sum, x) => sum + ((x.e ? Math.min(toTime(x.e), NOW) : NOW) - Math.min(toTime(x.s), NOW)), 0);

      // Same card name can appear twice (different pitches, different histories).
      let id = slug(label(r));
      while (used.has(id)) id += "-2";
      used.add(id);

      return { ...r, iv, i, status, start: toTime(iv[0].s), total, id, lab: label(r) };
    });
  }

  /** Is this card banned or suspended as of today (including ones whose lift is still pending)? */
  function restrictedToday(r, k) {
    return r.iv.some((iv) => (!k || kind(iv) === k) && toTime(iv.s) <= NOW && (!iv.e || toTime(iv.e) > NOW));
  }

  // ----- State -------------------------------------------------------------

  let rows = [];        // prepared card rows
  let sets = [];        // booster set releases
  let heroes = [];      // CC heroes: {n, c, d, set, ll?}
  let llHeroes = [];    // heroes retired to Living Legend, by date
  let heroGroups = [];  // hero arrivals grouped by date
  let chartEnd = 0;     // right edge of the time axis
  let pinned = null;    // index of the pinned row, or null

  const STATUS_FILTER = {
    all: () => true,
    banned: (r) => r.status === "banned" || r.status === "suspended",
    legal: (r) => r.status === "legal",
    pending: (r) => r.status === "pending",
    susp: (r) => r.iv.some((iv) => kind(iv) === "s"),
  };

  /** Rows after search, filter and sort controls. */
  function visibleRows() {
    const q = $("q").value.trim().toLowerCase();
    const f = STATUS_FILTER[$("f").value] || STATUS_FILTER.all;
    const s = $("s").value;
    const v = rows.filter((r) => (!q || r.n.toLowerCase().includes(q)) && f(r));
    const by = {
      name: (a, b) => a.n.localeCompare(b.n),
      dur:  (a, b) => b.total - a.total,
      date: (a, b) => a.start - b.start || a.n.localeCompare(b.n),
    };
    return v.sort(by[s]);
  }

  // ----- Format context ----------------------------------------------------
  // Classic Constructed has no rotation: every released booster set stays legal.
  // A hero is legal from its first release until its Living Legend date.

  function heroLegal(h, d) { return h.d <= d && (!h.ll || h.ll > d); }
  function heroesOn(d) { return heroes.filter((h) => heroLegal(h, d)); }
  function setsOn(d) { return sets.filter((s) => s.date <= d); }

  /** Find a hero by the name LSS used in a suspension condition ("Iyslander" means the adult hero). */
  function findHero(name) {
    return heroes.find((h) => h.n === name) || heroes.find((h) => h.n.startsWith(name + ","));
  }

  /**
   * Things that changed the format between two dates (after `from`, up to and
   * including `to`): set releases, hero arrivals and hero Living Legend dates.
   */
  function contextBetween(from, to) {
    const out = [];
    sets.forEach((s) => { if (s.date > from && s.date <= to) out.push({ d: s.date, t: "set", text: `${s.name} (${s.code}) released` }); });
    heroes.forEach((h) => {
      if (h.d > from && h.d <= to) out.push({ d: h.d, t: "in", text: `${h.n} enters`, h });
      if (h.ll && h.ll > from && h.ll <= to) out.push({ d: h.ll, t: "out", text: `${h.n} retires to Living Legend`, h });
    });
    const order = { set: 0, in: 1, out: 2 };
    return out.sort((a, b) => a.d.localeCompare(b.d) || order[a.t] - order[b.t] || a.text.localeCompare(b.text));
  }

  // ----- Chart -------------------------------------------------------------

  const svg = $("chart");

  function draw() {
    const v = visibleRows();
    const W = Math.max(svg.parentNode.clientWidth, 880);
    const L = W < 1000 ? 190 : 230;                 // label column width
    const showHeroes = $("ll").checked;
    const H = TOP + (v.length + (showHeroes ? 1 : 0)) * ROW_H + (showHeroes ? LL_H : 0) + BOTTOM;
    const x = (t) => L + ((t - CHART_START) / (chartEnd - CHART_START)) * (W - L - RIGHT);
    const maxChars = L < 200 ? 18 : 21;             // keep names clear of the pitch dots

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.height = H + "px";

    // Gradients for ongoing restrictions and hatch patterns for not-yet-effective changes.
    const hatch = (id, c) => `<pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="${c}"/></pattern>`;
    let o = `<defs>
      <linearGradient id="fade"><stop offset="0" stop-color="var(--blood)"/><stop offset="1" stop-color="var(--blood2)"/></linearGradient>
      <linearGradient id="fadeS"><stop offset="0" stop-color="var(--susp)"/><stop offset="1" stop-color="var(--susp2)"/></linearGradient>
      ${hatch("hatch", "var(--blood)")}${hatch("hatchS", "var(--susp)")}
    </defs>`;

    // Year gridlines
    for (let y = new Date(CHART_START).getFullYear(); toTime(`${y}-01-01`) <= chartEnd; y++) {
      const X = x(toTime(`${y}-01-01`));
      o += `<line x1="${X}" x2="${X}" y1="${TOP - 8}" y2="${H - 24}" stroke="var(--rule)"/>
            <text class="mute" x="${X + 3}" y="${H - 8}" font-size="13">${y}</text>`;
    }

    // Set release rules, labels staggered on two lines so neighbors don't collide
    sets.forEach((st, k) => {
      const t = toTime(st.date);
      if (t < CHART_START || t > chartEnd) return;
      const X = x(t), low = k % 2 === 1;
      const arrivals = heroes.filter((h) => h.d === st.date).map((h) => h.n);
      o += `<g class="set" data-tip="${esc(`<b>${esc(st.name)}</b><br>${esc(fmt(st.date))}${st.upcoming ? " (upcoming)" : ""}` +
              (arrivals.length ? `<br>New heroes: ${arrivals.map(esc).join(", ")}` : ""))}">
        <line x1="${X}" x2="${X}" y1="${low ? 32 : 16}" y2="${H - 24}" stroke="var(--set)" ${st.upcoming ? 'stroke-dasharray="3 3"' : ""}/>
        <text class="mute" x="${X}" y="${low ? 28 : 12}" font-size="12" font-weight="600" text-anchor="middle">${esc(st.code)}</text>
        <rect x="${X - 16}" y="${low ? 16 : 0}" width="32" height="18" fill="transparent"/>
      </g>`;
    });

    // Guide lines through the whole chart at each change of the pinned card
    const pr = pinned !== null ? rows[pinned] : null;
    if (pr) {
      new Set(pr.iv.flatMap((iv) => [iv.s, iv.e].filter(Boolean))).forEach((d) => {
        const X = x(toTime(d));
        o += `<line class="guide" x1="${X}" x2="${X}" y1="${TOP - 8}" y2="${H - 24}"/>`;
      });
    }

    // One row per card
    v.forEach((r, j) => {
      const Y = TOP + j * ROW_H;
      const hl = pinned === r.i;
      const name = r.n.length > maxChars ? r.n.slice(0, maxChars - 2) + "…" : r.n;

      o += `<g class="row" data-i="${r.i}">
        <rect x="0" y="${Y}" width="${W}" height="${ROW_H}" fill="${hl ? "var(--hl)" : "transparent"}"/>
        <text x="12" y="${Y + 17}" font-size="14" ${hl ? 'font-weight="700"' : ""}>${esc(name)}</text>`;

      // Pitch dots, right-aligned against the chart, in red-yellow-blue order
      const p = pitches(r);
      p.forEach((pc, k) => {
        o += `<circle cx="${L - 14 - (p.length - 1 - k) * 12}" cy="${Y + 13}" r="4.5" fill="${PITCH_COLOR[pc]}"/>`;
      });

      // Ban and suspension bars
      r.iv.forEach((iv) => {
        const K = KIND[kind(iv)];
        const s = toTime(iv.s), e = iv.e ? toTime(iv.e) : null, a = x(s);
        if (e === null) {
          if (s > NOW) {
            // Announced, not yet effective: a short hatched stub
            o += `<rect x="${a}" y="${Y + 7}" width="8" height="12" rx="2" fill="url(#${K.hatch})" stroke="${K.color}"/>`;
          } else {
            // Ongoing: fade toward today, with an arrowhead to say "continues"
            o += `<rect x="${a}" y="${Y + 7}" width="${Math.max(x(NOW) - a, 3)}" height="12" rx="3" fill="url(#${K.fade})"/>
                  <path d="M${x(NOW)} ${Y + 7}l7 6-7 6z" fill="${kind(iv) === "s" ? "var(--susp2)" : "var(--blood2)"}"/>`;
          }
        } else {
          // Ended (or ending): solid up to today, hatched for any announced-but-future part
          const solidEnd = Math.min(e, NOW);
          if (solidEnd > s) o += `<rect x="${a}" y="${Y + 7}" width="${Math.max(x(solidEnd) - a, 3)}" height="12" rx="3" fill="${K.color}"/>`;
          if (e > NOW) o += `<rect x="${x(Math.max(NOW, s))}" y="${Y + 7}" width="${Math.max(x(e) - x(Math.max(NOW, s)), 6)}" height="12" fill="url(#${K.hatch})" stroke="${K.color}" stroke-width=".8"/>`;
        }
      });
      o += `</g>`;
    });

    // Hero rows: arrivals (triangles) and Living Legend retirements (diamonds)
    if (showHeroes) {
      const Y1 = TOP + v.length * ROW_H, Y2 = Y1 + ROW_H;
      o += `<line x1="0" x2="${W}" y1="${Y1}" y2="${Y1}" stroke="var(--rule)"/>
            <text class="hlabel" x="12" y="${Y1 + 17}" font-size="14" font-weight="600">Heroes enter</text>
            <text class="llabel" x="12" y="${Y2 + 38}" font-size="14" font-weight="600">Living Legend</text>`;
      heroGroups.forEach((g) => {
        const t = toTime(g.d);
        if (t < CHART_START) return;
        const X = x(t);
        o += `<g class="ll" data-tip="${esc(`<b>${esc(fmt(g.d))}: heroes enter CC</b><br>${g.n.map(esc).join("<br>")}`)}">
          <path d="M${X} ${Y1 + 5}l7 14h-14z" fill="var(--hero)" stroke="var(--panel)"/></g>`;
      });
      o += heroIcons(llHeroes, x, Y2, L, W - RIGHT);
    }

    // Today line
    const NX = x(NOW);
    o += `<line x1="${NX}" x2="${NX}" y1="${TOP - 8}" y2="${H - 24}" stroke="var(--today)" stroke-width="1.5"/>
          <text x="${NX - 4}" y="${TOP - 12}" font-size="12" font-weight="700" text-anchor="end">Today</text>`;

    if (!v.length) o += `<text class="mute" x="${L}" y="${TOP + 20}">No cards match.</text>`;
    svg.innerHTML = o;
  }

  /**
   * Spread sorted points along a line so neighbours are at least `gap` apart,
   * keeping their order and staying close to their true positions: points
   * that would collide form a cluster centred on its members' mean, clamped
   * to [min, max]. Returns the new positions.
   */
  function dodgeShifted(xs, gap, min, max) {
    const clusters = [];   // {n, base}: base = sum of (x_i - i*gap) over members
    xs.forEach((x) => {
      let c = { n: 1, base: x };
      for (;;) {
        c.start = Math.min(Math.max(c.base / c.n, min), max - (c.n - 1) * gap);
        const prev = clusters[clusters.length - 1];
        if (!prev || prev.start + prev.n * gap <= c.start) break;
        clusters.pop();
        // Members of c shift index by prev.n inside the merged cluster.
        c = { n: prev.n + c.n, base: prev.base + c.base - c.n * prev.n * gap };
      }
      clusters.push(c);
    });
    return clusters.flatMap((c) => Array.from({ length: c.n }, (_, k) => c.start + k * gap));
  }

  /**
   * Living Legend row: a round portrait per hero (cropped from the card art),
   * in two staggered lanes, each tied to its true date by a short line.
   * If an image can't load, the hero's initials show instead.
   */
  function heroIcons(list, x, Y, left, right) {
    const r = ICON / 2, gap = (ICON + 3) / 2;
    const xs = list.map((h) => x(toTime(h.ll)));
    const placed = dodgeShifted(xs, gap, left + r, right - r);
    const lanes = [Y + 23, Y + 50];
    let o = "", lane = 0;
    list.forEach((h, k) => {
      if (k && placed[k] - placed[k - 1] < ICON + 3) lane = 1 - lane; else lane = 0;
      const cx = placed[k], cy = lanes[lane], tx = xs[k];
      const cw = ICON / CROP_W, ch = cw * CARD_RATIO;
      const initials = h.n.split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("");
      const tip = `<b>${esc(h.n)}</b><br>${esc(h.c)}<br>Entered CC ${esc(fmt(h.d))}<br>` +
        `Living Legend ${esc(fmt(h.ll))}<br>${duration(toTime(h.d), toTime(h.ll), false)} in the format`;
      o += `<g class="ll hero" data-tip="${esc(tip)}">
        <line x1="${tx}" x2="${cx}" y1="${Y + 6}" y2="${cy - r}" stroke="var(--ll)" stroke-width="1"/>
        <circle cx="${tx}" cy="${Y + 5}" r="2" fill="var(--ll)"/>
        <clipPath id="hc${k}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--ll)"/>
        <text x="${cx}" y="${cy + 4}" font-size="10" font-weight="700" text-anchor="middle" class="ini">${esc(initials)}</text>
        ${h.img ? `<image href="${safeUrl(h.img)}" x="${cx - CROP_X * cw}" y="${cy - CROP_Y * ch}" width="${cw}" height="${ch}"
            preserveAspectRatio="none" clip-path="url(#hc${k})"/>` : ""}
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--ll)" stroke-width="1.5"/>
      </g>`;
    });
    return o;
  }

  // ----- Tooltip -----------------------------------------------------------

  function tipHtml(r) {
    return `<b>${esc(r.lab)}</b><br>` + r.iv.map((iv) => {
      const K = KIND[kind(iv)], s = toTime(iv.s);
      let line = `${s > NOW ? K.start + " from" : K.start} ${fmt(iv.s)}`;
      if (iv.e) line += `<br>${toTime(iv.e) > NOW ? K.end + " from" : K.end} ${fmt(iv.e)}<br>${duration(s, toTime(iv.e))}`;
      else if (s <= NOW) line += `<br>Still ${K.noun === "ban" ? "banned" : "suspended"}, ${duration(s, NOW)} so far`;
      return line;
    }).join("<br><br>") + `<br><br><i>Click for the full history</i>`;
  }

  // ----- Detail panel (one card, drilled down) -----------------------------

  const STATUS_TEXT = {
    banned: "Banned now", suspended: "Suspended now", legal: "Legal now", pending: "Change pending",
  };

  /** Every dated moment in a card's life, grouped by date, plus today. */
  function cardMoments(r) {
    const byDate = new Map();
    const add = (d, item) => { if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(item); };
    if (r.r) add(r.r, { t: "release" });
    r.iv.forEach((iv) => {
      add(iv.s, { t: "start", iv });
      if (iv.e) add(iv.e, { t: "end", iv });
    });
    if (!byDate.has(TODAY)) byDate.set(TODAY, [{ t: "today" }]);
    // On a shared date, an end comes before a start (e.g. unbanned, then suspended)
    const order = { release: 0, end: 1, start: 2, today: 3 };
    return [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([d, items]) => ({ d, items: items.sort((a, b) => order[a.t] - order[b.t]) }));
  }

  /** Other cards changed by the same announcement, effective the same day. */
  function sameAnnouncement(r, iv, isStart) {
    const url = isStart ? iv.su : iv.eu, d = isStart ? iv.s : iv.e;
    if (!url) return [];
    const out = [];
    rows.forEach((o) => {
      if (o === r) return;
      o.iv.forEach((x) => {
        if (x.su === url && x.s === d) out.push({ o, what: KIND[kind(x)].start.toLowerCase() });
        if (x.eu === url && x.e === d) out.push({ o, what: KIND[kind(x)].end.toLowerCase() });
      });
    });
    return out;
  }

  /** Explain a suspension's end condition and whether that's how it ended. */
  function untilNote(iv, ended) {
    if (!iv.until) return "";
    const m = /until (.+?) becomes Living Legend/i.exec(iv.until);
    const h = m && findHero(m[1].trim());
    let note = `<span class="muted">LSS condition: ${esc(iv.until.trim())}.</span>`;
    if (!h) return note;
    if (!ended) {
      note += h.ll ? ` <span class="muted">${esc(h.n)} retires to Living Legend ${fmt(h.ll)}.</span>`
                   : ` <span class="muted">${esc(h.n)} is still legal in CC.</span>`;
      return note;
    }
    if (h.ll && Math.abs(toTime(h.ll) - toTime(iv.e)) <= 14 * DAY) {
      return ` <span class="muted">Lifted when ${esc(h.n)} retired to Living Legend (${fmt(h.ll)}).</span>`;
    }
    return ` <span class="muted">Lifted before its condition was met: ${esc(h.n)} ` +
      (h.ll ? `didn't retire to Living Legend until ${fmt(h.ll)}.` : `is still legal in CC.`) + `</span>`;
  }

  /** "Format on this date" line with an expandable hero list. */
  function formatSnapshot(d) {
    const s = setsOn(d), hs = heroesOn(d);
    const latest = s[s.length - 1];
    const list = [...hs].sort((a, b) => a.n.localeCompare(b.n))
      .map((h) => `<li>${esc(h.n)} <span class="muted">${esc(h.c)}</span></li>`).join("");
    return `<div class="snap">
      <span class="muted">Format on this date:</span>
      ${s.length} booster sets out${latest ? `, latest <b>${esc(latest.name)}</b> (${esc(latest.code)}, ${fmt(latest.date)})` : ""}
      · <b>${hs.length}</b> heroes legal
      <details><summary>Show the ${hs.length} heroes legal on ${fmt(d)}</summary><ul class="heroes">${list}</ul></details>
    </div>`;
  }

  /** What happened to the format between two of the card's moments. */
  function gapHtml(from, to, state) {
    const ctx = contextBetween(from, to);
    const span = duration(toTime(from), toTime(to), false);
    const head = `<b>${span}</b> ${esc(state)}`;
    if (!ctx.length) return `<li class="gap"><span class="gtxt">${head}. No sets released and no hero changes in between.</span></li>`;
    const n = (t) => ctx.filter((c) => c.t === t).length;
    const counts = [
      n("set") && `${n("set")} set${n("set") > 1 ? "s" : ""} released`,
      n("in") && `${n("in")} hero${n("in") > 1 ? "es" : ""} entered`,
      n("out") && `${n("out")} hero${n("out") > 1 ? "es" : ""} retired`,
    ].filter(Boolean).join(", ");
    const items = ctx.map((c) => `<li class="c-${c.t}"><span class="n">${fmt(c.d)}</span><span>${esc(c.text)}</span></li>`).join("");
    return `<li class="gap"><span class="gtxt">${head}. Meanwhile: ${counts}.</span>
      <details ${ctx.length <= 6 ? "open" : ""}><summary>${ctx.length <= 6 ? "Details" : "Show all " + ctx.length}</summary><ul class="ctx">${items}</ul></details></li>`;
  }

  /** The card's state right after a moment, for describing the gap that follows. */
  function stateAfter(r, d) {
    const on = r.iv.find((iv) => iv.s <= d && (!iv.e || iv.e > d));
    if (on) return kind(on) === "s" ? "suspended" : "banned";
    return "legal";
  }

  function showDetail(r) {
    const moments = cardMoments(r);
    const releaseSet = r.r ? sets.find((s) => s.date === r.r) : null;
    const nb = r.iv.filter((iv) => kind(iv) === "b").length, ns = r.iv.length - nb;
    const summary = [nb && `banned ${nb === 1 ? "once" : nb + " times"}`, ns && `suspended ${ns === 1 ? "once" : ns + " times"}`]
      .filter(Boolean).join(" and ");

    let html = `<div class="dhead"><h3>${esc(r.lab)}</h3>` +
      pitches(r).map((p) => `<i class="dot p${p}"></i>`).join("") +
      `<span class="badge st-${r.status}">${STATUS_TEXT[r.status]}</span></div>
      <p class="muted dsum">${r.r ? `First released ${fmt(r.r)}${releaseSet ? ` in ${esc(releaseSet.name)}` : ""}. ` : ""}` +
      `${summary[0].toUpperCase() + summary.slice(1)}, ${duration(0, r.total, false)} restricted in total. ` +
      `Dashed lines on the chart mark its changes.</p><ol class="tl">`;

    moments.forEach((m, k) => {
      // Other cards changed by the same announcement(s), listed once per date: "Card (unbanned, suspended)"
      const byCard = new Map();
      const lines = m.items.map((it) => {
        if (it.t === "release") return `<b>Released</b>${releaseSet ? ` in ${esc(releaseSet.name)}` : ""}, legal in CC`;
        if (it.t === "today") return `<b>Today</b>`;
        const iv = it.iv, K = KIND[kind(iv)], isStart = it.t === "start";
        const future = toTime(isStart ? iv.s : iv.e) > NOW;
        const word = isStart ? K.start : K.end;
        let li = `<b class="k-${kind(iv)}">${future ? word + " (takes effect)" : word}</b> ` +
          `<span class="muted">${link(isStart ? iv.su : iv.eu, "announced " + fmt(isStart ? iv.sa : iv.ea))}</span>`;
        if (!isStart) li += `<br><span class="muted">${duration(toTime(iv.s), toTime(iv.e))} ${kind(iv) === "s" ? "suspended" : "banned"}.</span>`;
        if (kind(iv) === "s") li += `<br>${untilNote(iv, !isStart)}`;
        sameAnnouncement(r, iv, isStart).forEach((x) => {
          const what = byCard.get(x.o) || new Set();
          byCard.set(x.o, what.add(x.what));
        });
        return li;
      });
      if (byCard.size) {
        lines[lines.length - 1] += `<br><span class="muted">Same announcement: </span>` + [...byCard].map(([o, what]) =>
          `<a href="#${esc(o.id)}">${esc(o.lab)}</a> <span class="muted">(${esc([...what].join(", "))})</span>`).join(", ");
      }
      const isToday = m.d === TODAY && m.items.every((it) => it.t === "today");
      html += `<li class="ev${isToday ? " ev-today" : ""}"><time>${fmt(m.d)}</time><div>${lines.join("<hr>")}${formatSnapshot(m.d)}</div></li>`;

      const next = moments[k + 1];
      if (next) {
        html += gapHtml(m.d, next.d, stateAfter(r, m.d));
      }
    });
    $("detail").innerHTML = html + `</ol>`;
  }

  function pin(r, updateHash = true, scroll = false) {
    pinned = r ? r.i : null;
    if (r) showDetail(r);
    if (updateHash && r) history.replaceState(null, "", "#" + r.id);
    draw();
    if (scroll) $("detail").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  /** Pin whatever card the URL hash names, e.g. #plunder-run. */
  function pinFromHash(scroll) {
    const id = decodeURIComponent(location.hash.slice(1));
    const r = rows.find((x) => x.id === id) || rows.find((x) => slug(x.n) === id);
    if (r) pin(r, false, scroll);
  }

  function bindEvents() {
    const tip = $("tip");

    svg.addEventListener("mousemove", (e) => {
      const g = e.target.closest(".row, .set, .ll");
      if (!g) { tip.style.opacity = 0; return; }
      tip.innerHTML = g.classList.contains("row") ? tipHtml(rows[+g.dataset.i]) : g.dataset.tip;
      tip.style.opacity = 1;
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = Math.min(e.clientX + 14, innerWidth - w - 8) + "px";
      tip.style.top = (e.clientY + h + 20 > innerHeight ? e.clientY - h - 12 : e.clientY + 14) + "px";
    });
    svg.addEventListener("mouseleave", () => { tip.style.opacity = 0; });
    svg.addEventListener("click", (e) => {
      const g = e.target.closest(".row");
      if (g) { tip.style.opacity = 0; pin(rows[+g.dataset.i], true, true); }
    });

    // Card picker: jump straight to a card's history
    $("pick").addEventListener("change", () => {
      const r = rows[+$("pick").value];
      if (r) pin(r, true, true);
    });

    ["q", "f", "s", "ll"].forEach((id) => $(id).addEventListener("input", draw));
    addEventListener("hashchange", () => pinFromHash(true));

    // Redraw at real pixel size whenever the container resizes
    const ro = new ResizeObserver(draw);
    ro.observe(svg.parentNode);
  }

  // ----- Key figures and change log ---------------------------------------

  function fillKpis(ll) {
    $("k-now").textContent = rows.filter((r) => restrictedToday(r, "b")).length;
    $("k-total").textContent = new Set(rows.map((r) => r.n)).size;
    $("k-heroes").textContent = heroesOn(TODAY).length;
    $("k-ll").textContent = heroes.filter((h) => h.ll && h.ll <= TODAY).length;

    // Longest single ban, ended or ongoing (capped at today)
    let best = null;
    rows.forEach((r) => r.iv.forEach((iv) => {
      if (kind(iv) !== "b") return;
      const s = toTime(iv.s), e = Math.min(iv.e ? toTime(iv.e) : NOW, NOW);
      if (s <= NOW && (!best || e - s > best.len)) best = { r, len: e - s, ongoing: !iv.e || toTime(iv.e) > NOW };
    }));
    if (best) {
      $("k-long").textContent = Math.round(best.len / DAY).toLocaleString() + " days";
      $("k-long-label").textContent = `longest ban: ${best.r.lab}${best.ongoing ? ", still running" : ""}`;
    }
  }

  function fillPicker() {
    const opts = [...rows].sort((a, b) => a.lab.localeCompare(b.lab))
      .map((r) => `<option value="${r.i}">${esc(r.lab)}</option>`).join("");
    $("pick").innerHTML = `<option value="">Pick a card…</option>` + opts;
  }

  function fillLog() {
    const events = [];
    rows.forEach((r) => r.iv.forEach((iv) => {
      const K = KIND[kind(iv)];
      events.push({ d: iv.s, kind: K.start, k: kind(iv), r, dur: "" });
      if (iv.e) events.push({ d: iv.e, kind: K.end, k: kind(iv), r, dur: duration(toTime(iv.s), toTime(iv.e)) });
    }));
    events.sort((a, b) => b.d.localeCompare(a.d) || a.r.n.localeCompare(b.r.n));
    document.querySelector("#log tbody").innerHTML = events.map((ev) =>
      `<tr><td class="n">${fmt(ev.d)}${toTime(ev.d) > NOW ? " *" : ""}</td><td class="k-${ev.k}">${ev.kind}</td>` +
      `<td><a href="#${esc(ev.r.id)}">${esc(ev.r.lab)}</a></td><td>${esc(ev.dur)}</td></tr>`).join("");

    // Label each cell with its column header for the stacked phone layout
    const heads = [...document.querySelectorAll("#log thead th")].map((th) => th.textContent);
    document.querySelectorAll("#log tbody tr").forEach((tr) =>
      [...tr.cells].forEach((td, k) => { td.dataset.l = heads[k] || ""; }));
  }

  // ----- Boot --------------------------------------------------------------

  function groupByDate(list, dateOf) {
    const byDate = {};
    list.forEach((x) => { const d = dateOf(x); (byDate[d] = byDate[d] || { d, n: [] }).n.push(x.n); });
    return Object.values(byDate).sort((a, b) => a.d.localeCompare(b.d));
  }

  async function init() {
    try {
      const [bans, setData] = await Promise.all([
        fetch("data/bans.json").then((r) => r.json()),
        fetch("data/sets.json").then((r) => r.json()),
      ]);

      rows = prepare(bans.bans);
      sets = [...setData.sets].sort((a, b) => a.date.localeCompare(b.date));
      heroes = bans.heroes || [];
      llHeroes = heroes.filter((h) => h.ll).sort((a, b) => a.ll.localeCompare(b.ll) || a.n.localeCompare(b.n));
      heroGroups = groupByDate(heroes, (h) => h.d);

      // Axis runs to about three months past the latest date we know about
      const latest = Math.max(NOW, ...sets.map((s) => toTime(s.date)),
        ...rows.flatMap((r) => r.iv.map((iv) => toTime(iv.e || iv.s))));
      chartEnd = latest + 90 * DAY;

      if (bans.updated) $("updated").textContent = `Data last changed ${fmt(bans.updated)}.`;

      fillKpis(bans.ll);
      fillPicker();
      fillLog();
      bindEvents();
      draw();
      pinFromHash(false);
    } catch (err) {
      // Most common cause: opening index.html straight from disk, where fetch() is blocked.
      $("detail").innerHTML = `<b>Couldn't load the data.</b> <span class="muted">If you opened this file directly, ` +
        `serve the folder instead (for example <code>python3 -m http.server</code>) and open http://localhost:8000.</span>`;
      console.error(err);
    }
  }

  init();
})();
