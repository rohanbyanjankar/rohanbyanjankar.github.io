/* The daily revenue brief at the top of the Executive overview: one sentence, four figures, one chart, one table
   and the points that need attention. It reads what the page has already loaded (the global `dash`) and asks the
   database only for what that lacks: last year's daily series, the monthly targets, the classification rules,
   the fiscal calendar and the five-year comparison. It changes no data.

   Target to date. Completed fiscal months count in full. The month in progress counts by the share of that month's
   collection that had arrived by the same point of the month last year, because collection bunches around the
   filing dates late in each month; where last year has no data for the month the share is days elapsed over days
   in the month. The chart's target path is drawn the same way. */
(function () {
  "use strict";
  const FM = ["Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra", "Baishakh", "Jestha", "Asar"];
  const BS = ["Baishakh", "Jestha", "Asar", "Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra"];
  const BLUE = "#0f3b7a", GREY = "#8f979d", TERRA = "#b66a42", INK = "#19232d", MUTED = "#55606b", RULE = "#dcd9d0";
  const $ = (id) => document.getElementById(id);
  const safe = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const bn = (v, d = 1) => (num(v) / 1e9).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const rs = (v, d = 1) => `Rs ${bn(v, d)} billion`;
  const signed = (v, d = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  const tone = (v) => (v > 0 ? "gain" : v < 0 ? "loss" : "");
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
  const longDate = (iso) => { const p = String(iso || "").split("-").map(Number); return p.length === 3 && p.every(Number.isFinite) ? new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : String(iso || ""); };
  const bsDate = (text) => { const m = String(text || "").match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/); return m && BS[m[2] - 1] ? `${Number(m[3])} ${BS[m[2] - 1]} ${m[1]}` : String(text || ""); };
  const nepalToday = () => { const n = new Date(Date.now() + 5.75 * 3600 * 1000); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); };

  /* Total revenue: all tax and non-tax collection, on the basis the Financial Comptroller General Office publishes.
     Counted: codes beginning 11 (tax) and 14 (non-tax) and the shared VAT and excise pools (3331, 3333).
     Not counted: codes that record money received through sharing (they repeat the pools), grants (13), other
     receipts (15), financing (32) and the vehicle-tax and royalty pools. The pollution control fee (14521) is also
     left out: with it the total sits about Rs 3 billion above the published figure in both 2081/82 and 2082/83.
     Checked against the published totals for those two years (within 0.04%). Change the lists here if the
     definition changes; "How the total is made up" on the page lists every head on each side. */
  const TOTAL = { include: ["11", "14", "3331", "3333"], exclude: ["11411", "11421", "11456", "11315", "14153", "14154", "14155", "14156", "14157", "14158", "14521"], shared: (name) => /^बाँडफा/.test(name) && /प्राप्त/.test(name) && !/बाहेक|नहुने/.test(name) };   // "received through sharing", not "other than shared"
  const stamp = "t3";                                                // change when TOTAL changes, so kept copies are not reused
  let headName = {};
  function leftOut(code) {                                           // why a head is not in total revenue, or "" when it is counted
    const c = String(code || "");
    if (!TOTAL.include.some((p) => c.startsWith(p))) return "not a tax or non-tax code";
    if (TOTAL.exclude.includes(c)) return c === "14521" ? "pollution control fee" : "received through sharing";
    if (/^1[14]/.test(c) && TOTAL.shared(String(headName[c] || "").trim())) return "received through sharing";
    return "";
  }

  /** One fiscal year's records, added up by fiscal day (total revenue) and by head (everything). Kept in the browser
      so that a finished year is read once; the current year is read again whenever its last date changes. */
  async function yearData(fy, calendar, upto, note) {
    const days = {}; let first = null, lastDate = null;
    for (const r of calendar) if (r.fiscal_year === fy) { days[r.gregorian_date] = r.fiscal_day; if (!first || r.gregorian_date < first) first = r.gregorian_date; if (!lastDate || r.gregorian_date > lastDate) lastDate = r.gregorian_date; }
    if (!first) return { daily: {}, byHead: {}, rows: 0 };
    const end = upto && upto < lastDate ? upto : lastDate, key = `ri-year|${stamp}|${fy}|${first}|${end}`;
    try { const kept = JSON.parse(localStorage.getItem(key) || "null"); if (kept && Date.now() - kept.t < (upto ? 6 : 168) * 3600 * 1000) return kept; } catch (e) { /* no kept copy */ }
    const daily = {}, byHead = {}; let rows = 0, next = 0, done = false;
    const worker = async () => { while (!done) { const from = next; next += 1000;
      const { data, error } = await db.from("revenue_daily").select("collection_date,revenue_head_id,collection_amount").gte("collection_date", first).lte("collection_date", end).order("id", { ascending: true }).range(from, from + 999);
      if (error) throw new Error(error.message);
      for (const r of data || []) { const amount = num(r.collection_amount), code = String(r.revenue_head_id); byHead[code] = (byHead[code] || 0) + amount; const k = days[r.collection_date]; if (k && !leftOut(code)) daily[k] = (daily[k] || 0) + amount; }
      rows += (data || []).length; if (note) note(rows);
      if (!data || data.length < 1000) done = true; } };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    const out = { t: Date.now(), daily, byHead, rows };
    try { localStorage.setItem(key, JSON.stringify(out)); } catch (e) { /* storage full or closed: read again next time */ }
    return out;
  }

  let token = 0, timer = null, last = null;

  async function all(table, columns, apply) {                       // every row of a filtered table, a thousand at a time
    const rows = [];
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await apply(db.from(table).select(columns)).range(from, from + 999);
      if (error) throw new Error(error.message);
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return rows;
  }

  /** The longest active rule whose prefix opens the code: the same choice the database makes. */
  function ruleFor(rules, code) {
    let best = null;
    for (const r of rules) if (code.startsWith(r.code_prefix) && (!best || r.code_prefix.length > best.code_prefix.length)) best = r;
    return best;
  }
  const label = (c1, c2) => { const a = String(c1 || "").trim(), b = String(c2 || "").trim(); return a && a.toLowerCase() !== "unclassified" ? a : b || "Unclassified"; };

  /** Month starts and lengths of a fiscal year, from the calendar rows. */
  function monthsOf(rows) {
    const m = {};
    for (const r of rows) { const k = r.fiscal_month, d = r.fiscal_day; m[k] = m[k] || { first: d, last: d }; m[k].first = Math.min(m[k].first, d); m[k].last = Math.max(m[k].last, d); }
    return m;
  }

  async function gather(d, note) {
    const fy = d.fiscal_year, prev = d.previous_fiscal_year;
    const [targets, rules, calendar, five, heads] = await Promise.all([
      all("monthly_targets", "fiscal_month,revenue_head_id,target_amount", (q) => q.eq("fiscal_year", fy).order("id", { ascending: true })).catch(() => []),
      all("revenue_classification_rules", "code_prefix,classification1,classification2,classification,action,is_active", (q) => q.order("code_prefix", { ascending: true })).catch(() => []),
      all("fiscal_calendar", "fiscal_year,fiscal_month,fiscal_day,gregorian_date", (q) => q.in("fiscal_year", prev ? [fy, prev] : [fy]).order("gregorian_date", { ascending: true })),
      db.rpc("get_executive_five_year_comparison", { p_fiscal_year: fy, p_cutoff_date: null }).then((r) => (r.error ? null : r.data)),
      all("revenue_heads", "code,description", (q) => q.order("code", { ascending: true })).catch(() => []),
    ]);
    headName = {}; for (const h of heads) headName[h.code] = h.description;
    const now = await yearData(fy, calendar, d.as_of, note), before = prev ? await yearData(prev, calendar, null, note) : { daily: {}, byHead: {}, rows: 0 };
    return { targets, rules: rules.filter((r) => r.is_active !== false), calendar, five, now, before };
  }

  function work(d, g) {
    const fy = d.fiscal_year, prev = d.previous_fiscal_year, day = num(d.fiscal_day), month = num(d.fiscal_month);
    const cal = monthsOf(g.calendar.filter((r) => r.fiscal_year === fy)), calPrev = monthsOf(g.calendar.filter((r) => r.fiscal_year === prev));
    const loadedDays = Math.max(0, ...Object.values(cal).map((m) => m.last));
    const yearDays = Math.max(day, loadedDays >= 354 ? loadedDays : 365);      // a calendar that stops early must not shorten the year
    const priorDaily = g.before.daily || {}, nowDaily = g.now.daily || {};

    // The share of a month's collection that had arrived by the same point of that month last year.
    const share = (m, dayOfYear) => {
      const c = cal[m]; if (!c) return 1;
      const length = c.last - c.first + 1, done = Math.min(Math.max(dayOfYear - c.first + 1, 0), length);
      if (done >= length) return 1;
      const p = calPrev[m]; let total = 0, part = 0;
      if (p) { const lengthP = p.last - p.first + 1, doneP = Math.round((done / length) * lengthP); for (let k = 0; k < lengthP; k++) { const v = priorDaily[p.first + k] || 0; total += v; if (k < doneP) part += v; } }
      return total > 0 ? part / total : done / length;
    };

    // Monthly targets by heading, leaving out heads the rules omit.
    const byLabel = {}, totalByMonth = {}; let anyTarget = false;
    for (const t of g.targets) {
      const code = t.revenue_head_id == null ? null : String(t.revenue_head_id), rule = code ? ruleFor(g.rules, code) : null;
      const amount = num(t.target_amount), m = num(t.fiscal_month);
      if (!code || !leftOut(code)) { totalByMonth[m] = (totalByMonth[m] || 0) + amount; anyTarget = anyTarget || amount > 0; }   // the target for total revenue
      if (!code || (rule && rule.action === "omit")) continue;
      const name = rule ? label(rule.classification1, rule.classification2 || rule.classification) : "Unclassified";
      (byLabel[name] = byLabel[name] || {})[m] = ((byLabel[name] || {})[m] || 0) + amount;
    }
    const toDate = (months, uptoDay) => { let v = 0; for (const m of Object.keys(months)) { const c = cal[m]; if (!c || c.first > uptoDay) continue; v += months[m] * share(Number(m), uptoDay); } return v; };
    const annualTarget = Object.values(totalByMonth).reduce((a, b) => a + b, 0);
    const targetToDate = anyTarget ? toDate(totalByMonth, day) : null;

    // Cumulative paths for the chart.
    const path = { now: [], prior: [], target: [] }; let a = 0, b = 0;
    for (let k = 1; k <= yearDays; k++) {
      if (k <= day) { a += nowDaily[k] || 0; path.now.push([k, a]); }
      if (Object.keys(priorDaily).length) { b += priorDaily[k] || 0; path.prior.push([k, b]); }
      if (anyTarget) path.target.push([k, toDate(totalByMonth, k)]);
    }

    // Headings: this year and last year at the same fiscal day, from the five-year comparison.
    const now = {}, before = {};
    for (const r of (g.five && g.five.rows) || []) {
      const name = label(r.classification1, r.classification2), bucket = r.fiscal_year === fy ? now : r.fiscal_year === prev ? before : null;
      if (bucket) bucket[name] = (bucket[name] || 0) + num(r.amount);
    }
    const headings = Object.keys(now).filter((n) => now[n] > 0 || byLabel[n]).map((name) => {
      const target = byLabel[name] ? toDate(byLabel[name], day) : null;
      return { name, actual: now[name] || 0, target, gap: target ? (now[name] || 0) - target : null, achievement: target ? pct(now[name] || 0, target) : null, growth: before[name] > 0 ? ((now[name] || 0) / before[name] - 1) * 100 : null };
    }).sort((x, y) => y.actual - x.actual);

    const complete = loadedDays >= 354 && day >= loadedDays, priorDays = complete ? 400 : day;      // a finished year is set against the whole of the year before
    let ytd = 0, priorYtd = 0; for (let k = 1; k <= day; k++) ytd += nowDaily[k] || 0; for (let k = 1; k <= priorDays; k++) priorYtd += priorDaily[k] || 0;
    // What the headings do not cover, so that the table adds up to total revenue.
    const covered = headings.reduce((a, h) => a + h.actual, 0), coveredBefore = headings.reduce((a, h) => a + (before[h.name] || 0), 0), coveredTarget = headings.reduce((a, h) => a + (h.target || 0), 0);
    if (ytd - covered > ytd * 0.005) { const actual = ytd - covered, was = priorYtd - coveredBefore, target = targetToDate !== null && targetToDate - coveredTarget > 0 ? targetToDate - coveredTarget : null;
      headings.push({ name: "Other tax and non-tax revenue", actual, target, gap: target ? actual - target : null, achievement: target ? pct(actual, target) : null, growth: was > 0 ? (actual / was - 1) * 100 : null }); }
    const week = []; for (let k = day; k > Math.max(0, day - 7); k--) week.push(nowDaily[k] || 0);
    const age = d.as_of ? Math.round((nepalToday() - Date.parse(d.as_of + "T00:00:00Z")) / 86400000) : null;
    return { fy, prev, day, month, yearDays, ytd, priorYtd, growth: priorYtd > 0 ? (ytd / priorYtd - 1) * 100 : null, targetToDate, gap: targetToDate ? ytd - targetToDate : null,
      achievement: targetToDate ? pct(ytd, targetToDate) : null, loadedDays, annualTarget: anyTarget ? annualTarget : null, latest: nowDaily[day] || 0, sameDayPrior: priorDaily[day] ?? null,
      stale: age !== null && age > 3 && day < yearDays, weekAverage: week.length ? week.reduce((x, y) => x + y, 0) / week.length : null, path, headings, age, asOf: d.as_of, nepali: d.nepali_date, complete, classified: num(d.ytd), byHead: g.now.byHead || {}, rules: g.rules };
  }

  function sentence(w) {
    const parts = [`Total revenue collection stands at <b>${rs(w.ytd)}</b> on ${safe(bsDate(w.nepali))}`];
    if (w.growth !== null) parts.push(`<span class="${tone(w.growth)}">${Math.abs(w.growth).toFixed(1)}% ${w.growth >= 0 ? "more" : "less"}</span> than ${w.complete ? "in the whole of " + safe(w.prev) : "on the same fiscal day last year"}`);
    let text = parts.join(", ");
    if (w.gap !== null) text += ` and <span class="${tone(w.gap)}">${rs(Math.abs(w.gap))} ${w.gap >= 0 ? "ahead of" : "behind"}</span> the target to date`;
    return text + ".";
  }

  function attention(w) {
    const out = [];
    if (w.stale) out.push(["warn", `The figures stop at ${longDate(w.asOf)}: ${w.age} days without new data.`]);
    if (w.loadedDays < 354) out.push(["warn", `The fiscal calendar for ${w.fy} is loaded only to fiscal day ${w.loadedDays}; later months cannot be placed until it is completed.`]);
    if (w.targetToDate === null) out.push(["warn", `No monthly targets are set for ${w.fy}, so performance against target cannot be shown.`]);
    if (w.gap !== null && w.gap < 0) out.push(["loss", `Collection is ${rs(-w.gap)} behind the target to date (${w.achievement.toFixed(1)}% achieved).`]);
    for (const h of w.headings) {
      if (h.achievement !== null && h.achievement < 90) out.push(["loss", `${h.name}: ${rs(-h.gap)} short of the target to date (${h.achievement.toFixed(0)}% achieved).`]);
      else if (h.growth !== null && h.growth < 0) out.push(["loss", `${h.name}: ${Math.abs(h.growth).toFixed(1)}% lower than a year ago.`]);
    }
    if (w.annualTarget && w.yearDays > w.day) {
      const need = (w.annualTarget - w.ytd) / (w.yearDays - w.day), sofar = w.ytd / Math.max(w.day, 1);
      if (need > 0) out.push([need > sofar ? "warn" : "gain", `Reaching the annual target of ${rs(w.annualTarget, 0)} needs ${rs(need, 2)} a day for the remaining ${w.yearDays - w.day} days; the average so far is ${rs(sofar, 2)} a day.`]);
      else out.push(["gain", `The annual target of ${rs(w.annualTarget, 0)} has already been reached.`]);
    }
    return out.slice(0, 6);
  }

  const span = (w) => w.yearDays;                                    // always to the end of Asar
  function geometry(box) { const width = Math.max(320, Math.min(760, Math.round((box && box.clientWidth) || 760))), small = width < 560; return { W: width, H: small ? 260 : 330, L: small ? 40 : 52, R: small ? 10 : 118, T: 16, B: 34, small }; }

  function chart(w, box) {
    const { W, H, L, R, T, B, small } = geometry(box), days = Math.max(span(w), 1);
    const cut = (list, limit) => list.filter((p) => p[0] <= limit);
    const series = [["Target path", cut(w.path.target, Math.min(days, w.loadedDays >= 354 ? days : w.loadedDays)), TERRA, "6 5", 2], [w.prev || "Last year", cut(w.path.prior, days), GREY, "", 2], [w.fy, cut(w.path.now, days), BLUE, "", 3]].filter((s) => s[1].length);
    const top = Math.max(1, ...series.map((s) => s[1][s[1].length - 1][1])) * 1.06;
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000].map((v) => v * 1e9).find((v) => top / v <= 6) || top / 5;
    const x = (d) => L + ((d - 1) / Math.max(days - 1, 1)) * (W - L - R), y = (v) => T + (1 - v / top) * (H - T - B);
    let g = "";
    for (let v = 0; v <= top; v += step) g += `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${RULE}"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" fill="${MUTED}" font-size="12">${(v / 1e9).toLocaleString("en-US")}</text>`;
    const starts = []; let acc = 1; for (let m = 1; m <= 12; m++) { starts.push([m, acc]); acc += Math.round(days / 12); }
    const ticks = w.monthStarts && w.monthStarts.length ? w.monthStarts : starts;
    for (const [m, d] of ticks) if (d <= days) g += `<line x1="${x(d).toFixed(1)}" x2="${x(d).toFixed(1)}" y1="${H - B}" y2="${H - B + 5}" stroke="${GREY}"/><text x="${(x(d) + 3).toFixed(1)}" y="${H - B + 19}" fill="${MUTED}" font-size="12">${FM[m - 1].slice(0, 3)}</text>`;
    g += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="${GREY}"/>`;
    const ends = [];
    for (const [name, pts, color, dash, width] of series) {
      g += `<path d="${pts.map((p, i) => (i ? "L" : "M") + x(p[0]).toFixed(1) + " " + y(p[1]).toFixed(1)).join(" ")}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;
      const e = pts[pts.length - 1]; ends.push({ name, color, x: x(e[0]), y: y(e[1]), value: e[1], now: name === w.fy });
    }
    if (small) ends.forEach((e) => { e.legend = true; });
    const here = ends.find((e) => e.now);
    if (here) g += `<circle cx="${here.x.toFixed(1)}" cy="${here.y.toFixed(1)}" r="5" fill="${BLUE}" stroke="#fcfbf8" stroke-width="2"/>`;
    ends.sort((a, b) => a.y - b.y); let floor = -99;                 // keep the end labels from sitting on each other
    for (const e of ends) { if (e.legend) continue; const ly = Math.max(e.y, floor + 30); floor = ly; const lx = e.now && e.x < W - R - 150 ? e.x - 6 : W - R + 8, anchor = e.now && e.x < W - R - 150 ? "end" : "start"; if (anchor === "end") { g += `<text x="${lx.toFixed(1)}" y="${(e.y - 26).toFixed(1)}" text-anchor="end" fill="${INK}" font-size="12" font-weight="600"><tspan fill="${e.color}">■ </tspan>${safe(e.name)}</text><text x="${lx.toFixed(1)}" y="${(e.y - 11).toFixed(1)}" text-anchor="end" fill="${MUTED}" font-size="12">Rs ${bn(e.value)} bn</text>`; floor -= 30; continue; }
      g += `<text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" fill="${INK}" font-size="12" font-weight="600"><tspan fill="${e.color}">■ </tspan>${safe(e.name)}</text><text x="${lx.toFixed(1)}" y="${(ly + 13).toFixed(1)}" fill="${MUTED}" font-size="12">Rs ${bn(e.value)} bn</text>`; }
    const legend = small ? `<div class="brief-legend">${ends.slice().reverse().map((e) => `<span><i style="background:${e.color}"></i>${safe(e.name)} <b>Rs ${bn(e.value)} bn</b></span>`).join("")}</div>` : "";
    return `${legend}<svg data-l="${L}" data-r="${R}" data-w="${W}" data-days="${days}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative revenue collection by fiscal day: ${safe(w.fy)}, ${safe(w.prev || "last year")} and the target path">${g}<rect class="brief-hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/><g class="brief-cross" visibility="hidden"><line y1="${T}" y2="${H - B}" stroke="${INK}" stroke-width="1"/></g></svg><div class="brief-tip" hidden></div>`;
  }

  function hover(box, w) {
    const svg = box.querySelector("svg"), hit = box.querySelector(".brief-hit"), cross = box.querySelector(".brief-cross"), tip = box.querySelector(".brief-tip");
    if (!svg || !hit) return;
    const at = (list, d) => { const p = list[Math.min(d, list.length) - 1]; return p && p[0] === d ? p[1] : null; };
    const move = (ev) => {
      const L = +svg.dataset.l, R = +svg.dataset.r, W = +svg.dataset.w, days = +svg.dataset.days;
      const r = hit.getBoundingClientRect(), f = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1), d = Math.round(1 + f * (days - 1));
      const rows = [[w.fy, at(w.path.now, d), BLUE], [w.prev, at(w.path.prior, d), GREY], ["Target path", at(w.path.target, d), TERRA]].filter((x) => x[0] && x[1] !== null);
      if (!rows.length) return leave();
      const sx = L + ((d - 1) / Math.max(days - 1, 1)) * (W - L - R);
      cross.setAttribute("visibility", "visible"); cross.firstChild.setAttribute("x1", sx); cross.firstChild.setAttribute("x2", sx);
      tip.hidden = false; tip.innerHTML = `<b>Fiscal day ${d}</b>` + rows.map((x) => `<span><i style="background:${x[2]}"></i>${safe(x[0])}<em>Rs ${bn(x[1])} bn</em></span>`).join("");
      const b = box.getBoundingClientRect(); tip.style.left = Math.min(Math.max(ev.clientX - b.left + 14, 0), b.width - 200) + "px"; tip.style.top = Math.max(ev.clientY - b.top - 20, 0) + "px";
    };
    const leave = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
    hit.addEventListener("pointermove", move); hit.addEventListener("pointerleave", leave);
  }

  function table(w) {
    const scale = 130, bar = (a) => (a === null ? `<span class="brief-none">no target</span>` : `<span class="brief-bar" title="${a.toFixed(1)}% of the target to date"><i class="${a >= 100 ? "gain" : a >= 90 ? "near" : "loss"}" style="width:${Math.min(a, scale) / scale * 100}%"></i><u style="left:${100 / scale * 100}%"></u></span><b>${a > 999 ? "over 999" : a.toFixed(0)}%</b>`);
    const row = (h, total) => `<tr${total ? ' class="brief-total"' : ""}><th scope="row">${safe(h.name)}</th><td>${bn(h.actual)}</td><td>${h.target === null ? "" : bn(h.target)}</td><td class="brief-ach">${bar(h.achievement)}</td><td class="${h.gap === null ? "" : tone(h.gap)}">${h.gap === null ? "" : signed(h.gap / 1e9)}</td><td class="${h.growth === null ? "" : tone(h.growth)}">${h.growth === null ? "" : (h.growth > 0 ? "▲ " : h.growth < 0 ? "▼ " : "") + (h.growth > 999 ? "over +999" : signed(h.growth)) + "%"}</td></tr>`;
    return `<table><caption>By revenue heading, Rs billion, to fiscal day ${w.day}</caption><thead><tr><th scope="col">Heading</th><th scope="col">Collected</th><th scope="col">Target to date</th><th scope="col">Achieved</th><th scope="col">Ahead or behind</th><th scope="col">On last year</th></tr></thead><tbody>${row({ name: "Total revenue", actual: w.ytd, target: w.targetToDate, achievement: w.achievement, gap: w.gap, growth: w.growth }, true)}${w.headings.slice(0, 9).map((h) => row(h)).join("")}</tbody></table>`;
  }

  function draw(w) {
    const box = $("ministerBrief"); if (!box) return;
    const share = w.annualTarget ? pct(w.ytd, w.annualTarget) : null, expected = w.annualTarget && w.targetToDate ? pct(w.targetToDate, w.annualTarget) : null;
    const card = (labelText, value, foot, cls) => `<div class="brief-kpi ${cls || ""}"><span>${labelText}</span><strong>${value}</strong><small>${foot}</small></div>`;
    const notes = attention(w);
    box.innerHTML = `
      <p class="brief-line">${sentence(w)}</p>
      <p class="brief-meta">Data to ${safe(bsDate(w.nepali))} (${safe(longDate(w.asOf))}), fiscal day ${w.day} of ${w.yearDays}, fiscal year ${safe(w.fy)}.${w.stale ? ` <b class="warn">${w.age} days old.</b>` : ""}</p>
      <div class="brief-kpis">
        ${card("Total revenue this fiscal year", `Rs ${bn(w.ytd)} bn`, share === null ? "No annual target set" : `<span class="brief-progress"><i style="width:${Math.min(share, 100)}%"></i>${expected === null ? "" : `<u style="left:${Math.min(expected, 100)}%" title="Expected by today"></u>`}</span>${share.toFixed(1)}% of the annual target of Rs ${bn(w.annualTarget, 0)} bn`)}
        ${card("Against target to date", w.gap === null ? "Not set" : `<span class="${tone(w.gap)}">${signed(w.gap / 1e9)} bn</span>`, w.gap === null ? "Set monthly targets to see this" : `${w.achievement.toFixed(1)}% of Rs ${bn(w.targetToDate)} bn expected by now`)}
        ${card("Against last year", w.growth === null ? "No data" : `<span class="${tone(w.growth)}">${w.growth > 0 ? "▲" : w.growth < 0 ? "▼" : ""} ${signed(w.growth)}%</span>`, w.growth === null ? "No collection on record a year earlier" : `Rs ${bn(w.priorYtd)} bn ${w.complete ? "in the whole of" : "by the same fiscal day of"} ${safe(w.prev)}`)}
        ${card("Latest day", `Rs ${bn(w.latest, 2)} bn`, `${safe(longDate(w.asOf))}${w.sameDayPrior ? `; Rs ${bn(w.sameDayPrior, 2)} bn on the same day last year` : ""}${w.weekAverage ? `; 7-day average Rs ${bn(w.weekAverage, 2)} bn` : ""}`)}
      </div>
      <div class="brief-grid">
        <figure class="brief-chart"><figcaption><b>Total revenue through the fiscal year, to the end of Asar</b><span>Cumulative, Rs billion.${w.targetToDate === null ? "" : " The target path follows last year's daily pattern within each month."}</span></figcaption><div class="brief-plot"></div></figure>
        <div class="brief-attn"><h3>Needs attention</h3>${notes.length ? `<ul>${notes.map(([c, t]) => `<li class="${c}">${safe(t)}</li>`).join("")}</ul>` : `<p>Nothing needs attention: collection is on or ahead of target and above last year under every heading.</p>`}</div>
      </div>
      <div class="brief-table">${table(w)}</div>
      <div class="brief-check" id="briefCheck"><div class="brief-check-head"><div><b>How the total is made up</b><span>Total revenue counts tax and non-tax heads and the shared VAT and excise pools. Use this to reconcile it with a published figure.</span></div><button type="button" class="btn secondary" id="briefCheckRun">Show what is counted and what is left out</button></div><div id="briefCheckOut"></div></div>
      <p class="brief-method">Target to date counts completed months in full and the month in progress by the share of that month's collection that had arrived by the same point last year. Total revenue is all tax and non-tax collection, including the shared VAT and excise pools and leaving out the codes that record money received through sharing and the pollution control fee; the headings follow the classification rules. Source: daily collection records in the Revenue Intelligence database.</p>`;
    plot(w);
    const run = $("briefCheckRun"); if (run) run.addEventListener("click", () => reconcile(w));
  }

  /** Every record of the fiscal year, added up by revenue head and set against the rules: what the total counts and what it leaves out. */
  async function reconcile(w) {
    const out = $("briefCheckOut"), run = $("briefCheckRun"); if (!out || !run) return;
    let total = 0, counted = 0, left = 0; const omitted = [], groups = {};
    for (const [code, amount] of Object.entries(w.byHead)) {
      total += amount; const why = leftOut(code);
      if (why) { left += amount; omitted.push([code, amount, why]); continue; }
      counted += amount; const rule = ruleFor(w.rules, String(code));
      const g = /^3331/.test(code) ? "VAT (shared pool)" : /^3333/.test(code) ? "Excise (shared pool)" : rule && rule.action !== "omit" ? label(rule.classification1, rule.classification2 || rule.classification) : code.startsWith("14") ? "Other non-tax revenue" : "Other taxes";
      groups[g] = (groups[g] || 0) + amount;
    }
    const rows = omitted.sort((a, b) => b[1] - a[1]).slice(0, 80).map(([code, amount, why]) => `<tr><th scope="row">${safe(code)}</th><td class="brief-name">${safe(headName[code] || "")}</td><td class="brief-name">${safe(why)}</td><td>${bn(amount, 2)}</td></tr>`).join("");
    out.innerHTML = `
      <div class="brief-check-sum"><div><span>All records in ${safe(w.fy)}</span><strong>Rs ${bn(total)} bn</strong></div><div><span>Counted as total revenue</span><strong>Rs ${bn(counted)} bn</strong></div><div><span>Not counted</span><strong>Rs ${bn(left)} bn</strong></div><div><span>Counted by the classification rules</span><strong>Rs ${bn(w.classified)} bn</strong></div></div>
      <div class="brief-check-cols">
        <div class="brief-table"><table><caption>Not counted as total revenue (${omitted.length} heads), Rs billion</caption><thead><tr><th scope="col">Code</th><th scope="col">Revenue head</th><th scope="col">Why</th><th scope="col">Amount</th></tr></thead><tbody>${rows || `<tr><td colspan="4">Every head is counted.</td></tr>`}</tbody></table></div>
        <div class="brief-table"><table><caption>Counted as total revenue, Rs billion</caption><thead><tr><th scope="col">Heading</th><th scope="col">Amount</th></tr></thead><tbody>${Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([g, v]) => `<tr><th scope="row">${safe(g)}</th><td>${bn(v, 2)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <p class="brief-method">The tables further down this page (five-year comparison, largest heads) still follow the classification rules, which count Rs ${bn(w.classified)} billion; they match total revenue once the rules count the same heads.</p>`;
  }

  function plot(w) { const holder = document.querySelector("#ministerBrief .brief-plot"); if (!holder) return; holder.innerHTML = chart(w, holder); hover(holder, w); }

  async function render() {
    const box = $("ministerBrief"); if (!box || typeof dash === "undefined" || !dash || !dash.ready) return;
    const mine = ++token, d = dash;
    if (last !== d.fiscal_year + "|" + d.as_of) box.innerHTML = `<p class="brief-wait">Working out the brief for ${safe(d.fiscal_year)}…</p>`;
    try {
      const g = await gather(d, (n) => { const waitLine = box.querySelector(".brief-wait"); if (waitLine && mine === token) waitLine.textContent = `Working out the brief for ${d.fiscal_year}… ${n.toLocaleString("en-US")} records read`; }); if (mine !== token) return;
      const w = work(d, g);
      const cal = monthsOf(g.calendar.filter((r) => r.fiscal_year === d.fiscal_year)); w.monthStarts = Object.keys(cal).map((m) => [Number(m), cal[m].first]).sort((a, b) => a[1] - b[1]);
      window.__brief = w; draw(w); last = d.fiscal_year + "|" + d.as_of;
    } catch (e) {
      if (mine !== token) return;
      box.innerHTML = `<p class="brief-wait">The brief could not be worked out: ${safe(e && e.message ? e.message : e)}. The figures below are unaffected.</p>`;
    }
  }

  function start() {
    const page = $("page-overview"), kpis = page && page.querySelector(".grid.kpis"), mark = $("kYtd");
    if (!page || !kpis || !mark) return;
    const box = document.createElement("section"); box.id = "ministerBrief"; box.className = "brief"; box.setAttribute("aria-label", "Daily revenue brief"); box.setAttribute("aria-live", "polite");
    kpis.before(box); page.classList.add("has-brief");
    const old = $("majorTargetAchievement"); if (old && old.closest(".card")) old.closest(".card").classList.add("brief-replaced");   // the table in the brief replaces it
    const controls = page.querySelector(".page-head .controls");
    if (controls) { const b = document.createElement("button"); b.type = "button"; b.className = "btn secondary"; b.id = "printBrief"; b.textContent = "Print brief"; b.addEventListener("click", () => { document.body.classList.add("print-brief"); window.print(); }); controls.append(b); }
    window.addEventListener("afterprint", () => document.body.classList.remove("print-brief"));
    new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(render, 60); }).observe(mark, { childList: true, characterData: true, subtree: true });   // the page writes this figure on every refresh
    const fresh = $("refreshBtn"); if (fresh) fresh.addEventListener("click", () => { try { for (const k of Object.keys(localStorage)) if (k.startsWith("ri-year|")) localStorage.removeItem(k); } catch (e) { /* nothing kept */ } }, true);   // Refresh reads the records again
    let wide = 0; window.addEventListener("resize", () => { clearTimeout(wide); wide = setTimeout(() => { if (window.__brief) plot(window.__brief); }, 150); });
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
