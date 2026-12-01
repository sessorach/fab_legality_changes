/* ==========================================================================
   FaB CC Ban Timeline
   Loads data/bans.json (built by scripts/build_data.py) and data/sets.json
   (hand-maintained), then draws:
     - a Gantt-style SVG chart: one row per ban entry, set releases as
       vertical rules, Living Legend retirements as diamonds, a "today" line
     - a pinned detail panel for the selected card
     - a chronological change log table
   No libraries and no build step. Everything re-renders from state on input.
   ========================================================================== */
(() => {
  "use strict";

  // ----- Constants ---------------------------------------------------------

  const DAY = 864e5;
  const NOW = Date.now();
  const CHART_START = toTime("2021-01-01");   // first CC ban was March 2021
  const PITCH_COLOR = { "1": "var(--p1)", "2": "var(--p2)", "3": "var(--p3)" };
  const PITCH_NAME  = { "1": "Red", "2": "Yellow", "3": "Blue" };

  // Layout, in SVG pixels
  const ROW_H = 26;        // height of one card row
  const TOP = 58;          // space above the first row for set labels
  const BOTTOM = 30;       // space for year labels
  const RIGHT = 24;

  const $ = (id) => document.getElementById(id);

  // ----- Small helpers -----------------------------------------------------

  /** Parse 'YYYY-MM-DD' as local midnight, so dates don't shift by timezone. */
  function toTime(d) { return +new Date(d + "T00:00:00"); }

  /** 'Jan 17, 2022' */
  function fmt(d) {
    return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  /** Human duration between two timestamps: '4 yr 10 mo (1,785 days)'. */
  function duration(a, b) {
    const days = Math.round((b - a) / DAY);
    const y = Math.floor(days / 365.25);
    const m = Math.floor((days - y * 365.25) / 30.44);
    const parts = [];
    if (y) parts.push(y + " yr");
    if (m) parts.push(m + " mo");
    return parts.length ? `${parts.join(" ")} (${days.toLocaleString()} days)` : `${days} days`;
  }

  /** Escape text before it goes into an HTML/SVG string. Data is never markup. */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /** Only allow http(s) links from the data into href attributes. */
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? esc(u) : "#"; }

  /** URL-friendly id for deep links: 'Plunder Run' -> 'plunder-run'. */
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

  /** Pitches with a color (weapons/equipment have pitch ""). */
  function pitches(r) { return r.p.filter(Boolean); }

  /** Display name, adding banned colors when only some pitches are banned. */
  function label(r) {
    const p = pitches(r);
    return p.length && p.length < 3 ? `${r.n} (${p.map((x) => PITCH_NAME[x]).join(", ")})` : r.n;
  }

  // ----- Data prep ---------------------------------------------------------

  /**
   * Add derived fields to each ban row:
   *   status  'banned' | 'unbanned' | 'pending' (a change announced but not yet effective)
   *   start   first ban timestamp
   *   total   total milliseconds banned so far (all intervals)
   *   id      deep-link slug, unique per row
   */
  function prepare(bans) {
    const used = new Set();
    return bans.map((r, i) => {
      const last = r.iv[r.iv.length - 1];
      const start = toTime(r.iv[0].s);
      const end = last.e ? toTime(last.e) : null;
      let status = "unbanned";
      if (toTime(last.s) > NOW || (end && end > NOW)) status = "pending";
      else if (end === null) status = "banned";

      const total = r.iv.reduce((sum, iv) => sum + ((iv.e ? Math.min(toTime(iv.e), NOW) : NOW) - Math.min(toTime(iv.s), NOW)), 0);

      // Same card name can appear twice (different pitches, different histories).
      let id = slug(label(r));
      while (used.has(id)) id += "-2";
      used.add(id);

      return { ...r, i, status, start, total, id, lab: label(r) };
    });
  }

  /** Is this entry banned as of today (including ones whose unban is still pending)? */
  function bannedToday(r) {
    return r.iv.some((iv) => toTime(iv.s) <= NOW && (!iv.e || toTime(iv.e) > NOW));
  }

  // ----- State -------------------------------------------------------------

  let rows = [];        // prepared ban rows
  let sets = [];        // set releases
  let llGroups = [];    // Living Legend retirements grouped by date
  let chartEnd = 0;     // right edge of the time axis
  let pinned = null;    // index of the pinned row, or null

  /** Rows after search, filter and sort controls. */
  function visibleRows() {
    const q = $("q").value.trim().toLowerCase();
    const f = $("f").value;
    const s = $("s").value;
    const v = rows.filter((r) => (!q || r.n.toLowerCase().includes(q)) && (f === "all" || r.status === f));
    const by = {
      name: (a, b) => a.n.localeCompare(b.n),
      dur:  (a, b) => b.total - a.total,
      date: (a, b) => a.start - b.start || a.n.localeCompare(b.n),
    };
    return v.sort(by[s]);
  }

  // ----- Chart -------------------------------------------------------------

  const svg = $("chart");

  function draw() {
    const v = visibleRows();
    const W = Math.max(svg.parentNode.clientWidth, 880);
    const L = W < 1000 ? 190 : 230;                 // label column width
    const showLL = $("ll").checked;
    const H = TOP + (v.length + (showLL ? 1 : 0)) * ROW_H + BOTTOM;
    const x = (t) => L + ((t - CHART_START) / (chartEnd - CHART_START)) * (W - L - RIGHT);
    const maxChars = L < 200 ? 18 : 21;             // keep names clear of the pitch dots

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.height = H + "px";

    // Gradient for ongoing bans and hatch pattern for not-yet-effective changes.
    let o = `<defs>
      <linearGradient id="fade"><stop offset="0" stop-color="var(--blood)"/><stop offset="1" stop-color="var(--blood2)"/></linearGradient>
      <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="var(--blood)"/></pattern>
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
      o += `<g class="set" data-tip="${esc(st.name)}<br>${esc(fmt(st.date))}${st.upcoming ? " (upcoming)" : ""}">
        <line x1="${X}" x2="${X}" y1="${low ? 32 : 16}" y2="${H - 24}" stroke="var(--set)" ${st.upcoming ? 'stroke-dasharray="3 3"' : ""}/>
        <text class="mute" x="${X}" y="${low ? 28 : 12}" font-size="12" font-weight="600" text-anchor="middle">${esc(st.code)}</text>
        <rect x="${X - 16}" y="${low ? 16 : 0}" width="32" height="18" fill="transparent"/>
      </g>`;
    });

    // One row per ban entry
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

      // Ban interval bars
      r.iv.forEach((iv) => {
        const s = toTime(iv.s), e = iv.e ? toTime(iv.e) : null, a = x(s);
        if (e === null) {
          if (s > NOW) {
            // Ban announced, not yet effective: a short hatched stub
            o += `<rect x="${a}" y="${Y + 7}" width="8" height="12" rx="2" fill="url(#hatch)" stroke="var(--blood)"/>`;
          } else {
            // Ongoing: fade toward today, with an arrowhead to say "continues"
            o += `<rect x="${a}" y="${Y + 7}" width="${Math.max(x(NOW) - a, 3)}" height="12" rx="3" fill="url(#fade)"/>
                  <path d="M${x(NOW)} ${Y + 7}l7 6-7 6z" fill="var(--blood2)"/>`;
          }
        } else {
          // Ended (or ending): solid up to today, hatched for any announced-but-future part
          const solidEnd = Math.min(e, NOW);
          if (solidEnd > s) o += `<rect x="${a}" y="${Y + 7}" width="${Math.max(x(solidEnd) - a, 3)}" height="12" rx="3" fill="var(--blood)"/>`;
          if (e > NOW) o += `<rect x="${x(Math.max(NOW, s))}" y="${Y + 7}" width="${Math.max(x(e) - x(Math.max(NOW, s)), 6)}" height="12" fill="url(#hatch)" stroke="var(--blood)" stroke-width=".8"/>`;
        }
      });
      o += `</g>`;
    });

    // Living Legend row: one diamond per announcement date
    if (showLL) {
      const Y = TOP + v.length * ROW_H;
      o += `<line x1="0" x2="${W}" y1="${Y}" y2="${Y}" stroke="var(--rule)"/>
            <text class="llabel" x="12" y="${Y + 17}" font-size="14" font-weight="600">Living Legend</text>`;
      llGroups.forEach((g) => {
        const X = x(toTime(g.d));
        o += `<g class="ll" data-tip="${esc(fmt(g.d))}: Living Legend<br>${g.n.map(esc).join(", ")}">
          <path d="M${X} ${Y + 5}l7 8-7 8-7-8z" fill="var(--ll)" stroke="var(--panel)"/></g>`;
      });
    }

    // Today line
    const NX = x(NOW);
    o += `<line x1="${NX}" x2="${NX}" y1="${TOP - 8}" y2="${H - 24}" stroke="var(--today)" stroke-width="1.5"/>
          <text x="${NX - 4}" y="${TOP - 12}" font-size="12" font-weight="700" text-anchor="end">Today</text>`;

    if (!v.length) o += `<text class="mute" x="${L}" y="${TOP + 20}">No cards match.</text>`;
    svg.innerHTML = o;
  }

  // ----- Tooltip and detail panel -----------------------------------------

  function tipHtml(r) {
    return `<b>${esc(r.lab)}</b><br>` + r.iv.map((iv) => {
      const s = toTime(iv.s);
      let line = `${s > NOW ? "Ban takes effect" : "Banned"} ${fmt(iv.s)}`;
      if (iv.e) line += `<br>${toTime(iv.e) > NOW ? "Unban takes effect" : "Unbanned"} ${fmt(iv.e)}<br>${duration(s, toTime(iv.e))}`;
      else if (s <= NOW) line += `<br>Still banned, ${duration(s, NOW)} so far`;
      return line;
    }).join("<br><br>");
  }

  function showDetail(r) {
    const link = (url, text) => `<a href="${safeUrl(url)}" target="_blank" rel="noopener">${text}</a>`;
    $("detail").innerHTML =
      `<h3>${esc(r.lab)}</h3>` +
      pitches(r).map((p) => `<i class="dot p${p}"></i>`).join("") +
      `<ul>` + r.iv.map((iv) => {
        const s = toTime(iv.s);
        let li = `Banned effective ${fmt(iv.s)} (${link(iv.su, "announced " + fmt(iv.sa))})`;
        if (iv.e) li += `; unbanned effective ${fmt(iv.e)} (${link(iv.eu, "announced " + fmt(iv.ea))}). Ban length ${duration(s, toTime(iv.e))}.`;
        else li += s > NOW ? "." : `; still banned, ${duration(s, NOW)} so far.`;
        return `<li>${li}</li>`;
      }).join("") + `</ul>`;
  }

  function pin(r, updateHash = true) {
    pinned = r ? r.i : null;
    if (r) showDetail(r);
    if (updateHash && r) history.replaceState(null, "", "#" + r.id);
    draw();
  }

  /** Pin whatever card the URL hash names, e.g. #plunder-run. */
  function pinFromHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    const r = rows.find((x) => x.id === id) || rows.find((x) => slug(x.n) === id);
    if (r) pin(r, false);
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
      if (g) pin(rows[+g.dataset.i]);
    });

    ["q", "f", "s", "ll"].forEach((id) => $(id).addEventListener("input", draw));
    addEventListener("hashchange", pinFromHash);

    // Redraw at real pixel size whenever the container resizes
    const ro = new ResizeObserver(draw);
    ro.observe(svg.parentNode);
  }

  // ----- Key figures and change log ---------------------------------------

  function fillKpis(ll) {
    $("k-now").textContent = rows.filter(bannedToday).length;
    $("k-total").textContent = new Set(rows.map((r) => r.n)).size;
    $("k-ll").textContent = ll.length;

    // Longest single ban interval, ended or ongoing (capped at today)
    let best = null;
    rows.forEach((r) => r.iv.forEach((iv) => {
      const s = toTime(iv.s), e = Math.min(iv.e ? toTime(iv.e) : NOW, NOW);
      if (s <= NOW && (!best || e - s > best.len)) best = { r, len: e - s, ongoing: !iv.e || toTime(iv.e) > NOW };
    }));
    if (best) {
      $("k-long").textContent = Math.round(best.len / DAY).toLocaleString() + " days";
      $("k-long-label").textContent = `longest ban: ${best.r.lab}${best.ongoing ? ", still running" : ""}`;
    }
  }

  function fillLog() {
    const events = [];
    rows.forEach((r) => r.iv.forEach((iv) => {
      events.push({ d: iv.s, kind: "Banned", r, dur: "" });
      if (iv.e) events.push({ d: iv.e, kind: "Unbanned", r, dur: duration(toTime(iv.s), toTime(iv.e)) });
    }));
    events.sort((a, b) => b.d.localeCompare(a.d) || a.r.n.localeCompare(b.r.n));
    document.querySelector("#log tbody").innerHTML = events.map((ev) =>
      `<tr><td class="n">${fmt(ev.d)}${toTime(ev.d) > NOW ? " *" : ""}</td><td>${ev.kind}</td>` +
      `<td><a href="#${esc(ev.r.id)}">${esc(ev.r.lab)}</a></td><td>${esc(ev.dur)}</td></tr>`).join("");

    // Label each cell with its column header for the stacked phone layout
    const heads = [...document.querySelectorAll("#log thead th")].map((th) => th.textContent);
    document.querySelectorAll("#log tbody tr").forEach((tr) =>
      [...tr.cells].forEach((td, k) => { td.dataset.l = heads[k] || ""; }));
  }

  // ----- Boot --------------------------------------------------------------

  async function init() {
    try {
      const [bans, setData] = await Promise.all([
        fetch("data/bans.json").then((r) => r.json()),
        fetch("data/sets.json").then((r) => r.json()),
      ]);

      rows = prepare(bans.bans);
      sets = setData.sets;

      // Group Living Legend entries announced on the same date into one diamond
      const byDate = {};
      bans.ll.forEach((x) => { (byDate[x.d] = byDate[x.d] || { d: x.d, n: [] }).n.push(x.n); });
      llGroups = Object.values(byDate);

      // Axis runs to about three months past the latest date we know about
      const latest = Math.max(NOW, ...sets.map((s) => toTime(s.date)),
        ...rows.flatMap((r) => r.iv.map((iv) => toTime(iv.e || iv.s))));
      chartEnd = latest + 90 * DAY;

      if (bans.updated) $("updated").textContent = `Data last changed ${fmt(bans.updated)}.`;

      fillKpis(bans.ll);
      fillLog();
      bindEvents();
      draw();
      pinFromHash();
    } catch (err) {
      // Most common cause: opening index.html straight from disk, where fetch() is blocked.
      $("detail").innerHTML = `<b>Couldn't load the data.</b> <span class="muted">If you opened this file directly, ` +
        `serve the folder instead (for example <code>python3 -m http.server</code>) and open http://localhost:8000.</span>`;
      console.error(err);
    }
  }

  init();
})();
