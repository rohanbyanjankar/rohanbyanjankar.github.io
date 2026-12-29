/* Nepal Macroeconomic Dashboard
 *
 * Data: observations and administrator-edited names come from Supabase (macro_series,
 * macro_observations). Navigation, categories and data nature come from the catalog that the build
 * script writes to data/nrb/macro_catalog.json. If the database cannot be reached, or has not yet been
 * republished by the current pipeline, the page reads the snapshot in data/nrb/macro_database.json.
 *
 * No external libraries. Charts are drawn as SVG.
 */
(() => {
"use strict";

// ------------------------------------------------------------------ configuration
const API = "https://subseknorsuwopwozgkv.supabase.co";
const KEY = "sb_publishable_VvyuK_B289x8jSJyBCkyUA_8RWSlyYo";
const CATALOG_URL = "../data/nrb/macro_catalog.json";
const SNAPSHOT_URL = "../data/nrb/macro_database.json";
const CURRENT_MARKERS = ["monthly_cpi__overall_inflation", "gbo__revenue", "dcs__broad_money_m2", "qeb_fx__usd_period_end"];
const PALETTE = ["#1f5fae", "#c98212", "#0a9d8c", "#7a5cc7", "#c8455a", "#2f89d1", "#5d9a28", "#c2569a"];
const CONTEXT = ["#9aa7b6", "#c3ccd6"];
const MAX_SELECTED = 8;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FISCAL_MONTHS = ["Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul"];
const FREQ_RANK = { Monthly: 0, Quarterly: 1, Annual: 2 };
const LAG = { Monthly: 12, Quarterly: 4, Annual: 1 };
const CATEGORIES = ["Real sector", "Prices", "Monetary", "Financial sector", "Fiscal", "External"];
const MONEY_UNITS = ["NPR million", "NPR billion", "Number", "USD", "Million", "USD million", "NPR per USD"];

const SECTIONS = [
  { key: "overview", label: "Overview" },
  { key: "real", label: "Real sector", category: "Real sector", range: 20,
    lead: "Output and income: annual and quarterly GDP, growth by activity, and how the economy is structured." },
  { key: "prices", label: "Prices", category: "Prices", range: 10,
    lead: "Consumer and wholesale price inflation, the price indices behind them, and salary and wage rates." },
  { key: "monetary", label: "Monetary", category: "Monetary", range: 10,
    lead: "Money supply, credit and deposits, and the monetary survey that explains where money growth comes from." },
  { key: "financial", label: "Financial sector", category: "Financial sector", range: 10,
    lead: "Interest rates, loan quality, capital and liquidity of banks and financial institutions, and access to banking." },
  { key: "fiscal", label: "Government finance", category: "Fiscal", range: 20,
    lead: "Federal revenue, expenditure, the budget balance and how it is financed, on a cash basis as recorded by NRB." },
  { key: "external", label: "External sector", category: "External", range: 10,
    lead: "Balance of payments, trade by partner, remittances, the exchange rate and foreign reserves." },
  { key: "explorer", label: "Data explorer", gap: true },
];

// ------------------------------------------------------------------ small helpers
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "style") node.style.cssText = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Replace a node's children, ignoring empty values. */
function put(node, ...kids) {
  node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== ""));
}

function svgEl(tag, attrs, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
const fyLabel = (fy) => `${fy}/${String(fy + 1).slice(2)}`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function fmt(v, digits = 1) {
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/^-/, "−");
}

function digitsFor(maxAbs) {
  return maxAbs >= 1000 ? 0 : maxAbs >= 100 ? 1 : maxAbs >= 1 ? 2 : 3;
}

/** How a unit is scaled and named on an axis or in a table, given the largest absolute value shown. */
function scaleOf(unit, maxAbs) {
  if (unit === "NPR million") return maxAbs >= 2e6 ? { div: 1e6, label: "Rs trillion" } : maxAbs >= 2e3 ? { div: 1e3, label: "Rs billion" } : { div: 1, label: "Rs million" };
  if (unit === "NPR billion") return maxAbs >= 2e3 ? { div: 1e3, label: "Rs trillion" } : { div: 1, label: "Rs billion" };
  if (unit === "Number") return maxAbs >= 2e6 ? { div: 1e6, label: "Million" } : maxAbs >= 2e4 ? { div: 1e3, label: "Thousand" } : { div: 1, label: "Number" };
  if (unit === "USD") return { div: 1, label: "US dollars" };
  if (unit === "USD million") return maxAbs >= 2e3 ? { div: 1e3, label: "US$ billion" } : { div: 1, label: "US$ million" };
  if (unit === "NPR per USD") return { div: 1, label: "Rupees per US dollar" };
  if (unit === "Million") return { div: 1, label: "Million people" };
  return { div: 1, label: unit || "" };
}

/** A standalone value with its unit, for the overview and tooltips. */
function fmtValue(v, unit) {
  const a = Math.abs(v);
  const money = (x, word) => `Rs ${fmt(x, Math.abs(x) >= 100 ? 1 : 2)} ${word}`;
  if (unit === "NPR million") return a >= 1e6 ? money(v / 1e6, "trillion") : a >= 1e3 ? money(v / 1e3, "billion") : money(v, "million");
  if (unit === "NPR billion") return a >= 1e3 ? money(v / 1e3, "trillion") : money(v, "billion");
  if (unit === "Percent" || unit === "pct") return `${fmt(v, a >= 100 ? 1 : 2)}%`;
  if (unit === "pp") return `${fmt(v, 2)} pp`;
  if (unit === "USD") return `US$${fmt(v, 0)}`;
  if (unit === "USD million") return a >= 1e3 ? `US$${fmt(v / 1e3, 2)} billion` : `US$${fmt(v, 1)} million`;
  if (unit === "NPR per USD") return `Rs ${fmt(v, 2)}`;
  if (unit === "Million") return `${fmt(v, 2)} million`;
  if (unit === "Number") return a >= 1e6 ? `${fmt(v / 1e6, 2)} million` : fmt(v, 0);
  return fmt(v, a >= 1000 ? 0 : a >= 100 ? 1 : 2);
}

function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step * 1e-9; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return { ticks, step, lo, hi };
}

function tickDigits(step) {
  if (step >= 1) return 0;
  return clamp(Math.ceil(-Math.log10(step) - 1e-9), 1, 4);
}

// ------------------------------------------------------------------ data layer
const store = {
  series: new Map(),        // id -> series description
  meta: {},                 // methodology, warnings, generated_utc of the catalog
  live: { reachable: false, current: false, rows: new Map(), generated: null },
  obs: new Map(),           // id -> Promise<observations>
  snapshot: null,
  session: null,
  fellBack: false,
  range: {},                // section key -> years shown
  explorer: { ids: [], freq: "auto", mode: "level", range: 10, q: "", cat: "", f: "" },
  token: 0,
};

async function fetchJSON(url, options = {}, timeout = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: ctl.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

let active = 0;
const waiting = [];
function limited(task) {            // at most six database requests at a time
  return new Promise((resolve, reject) => {
    const run = () => { active++; task().then(resolve, reject).finally(() => { active--; if (waiting.length) waiting.shift()(); }); };
    active < 6 ? run() : waiting.push(run);
  });
}

function rest(path, options = {}) {
  const headers = { apikey: KEY, Accept: "application/json", Authorization: `Bearer ${store.session?.access_token || KEY}`, ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  return limited(() => fetchJSON(API + path, { ...options, headers, cache: "no-store" }, options.timeout || 15000));
}

async function restAll(path) {
  let rows = [], offset = 0;
  for (;;) {
    const page = await rest(`${path}&limit=1000&offset=${offset}`);
    rows = rows.concat(page || []);
    if (!page || page.length < 1000) return rows;
    offset += 1000;
  }
}

function snapshot() {
  if (!store.snapshot) store.snapshot = fetchJSON(SNAPSHOT_URL, { cache: "no-cache" }, 60000);
  return store.snapshot;
}

/** Category and nature for a series that is in the database but not in the catalog file. */
function classify(id, unit) {
  const rules = [[/^(gdp_|annual_(?!cpi))/, "Real sector"], [/^(annual_cpi|monthly_cpi|monthly_wpi|monthly_swri|quarterly_swri)/, "Prices"],
    [/^(monetary_|dcs__|cbs__|odc__)/, "Monetary"], [/^bank_/, "Financial sector"], [/^(gbo__|fiscal_)/, "Fiscal"], [/^bop_/, "External"]];
  const category = (rules.find(([re]) => re.test(id)) || [null, "Other"])[1];
  const nature = unit === "Percent" ? "rate" : unit === "Index" ? "index" : /Monetary|Financial/.test(category) ? "stock" : "flow";
  return { category, nature };
}

async function loadLive() {
  const select = "id,indicator,display_name,description,frequency,unit,source,note,observation_count,start_date,end_date,data_nature,variable_type,search_terms,review_status,review_note,is_active";
  const rows = await restAll(`/rest/v1/macro_series?select=${select}&order=id.asc`);
  if (!rows.length) throw new Error("The database returned no indicators.");
  store.live.rows = new Map(rows.map((r) => [r.id, r]));
  store.live.reachable = true;
  store.live.current = CURRENT_MARKERS.every((id) => store.live.rows.has(id));
  try {
    const meta = await rest("/rest/v1/macro_dataset_metadata?select=generated_utc&id=eq.1");
    store.live.generated = meta?.[0]?.generated_utc || null;
  } catch (e) { /* the timestamp is optional */ }
}

function applyOverlay(s, row) {
  s.live = row || null;
  s.name = (row?.display_name || "").trim() || s.label;
  s.description = (row?.description || "").trim();
  s.terms = (row?.search_terms || "").trim();
  s.active = row ? row.is_active !== false : true;
  s.review = row?.review_status || "approved";
  s.natureNow = row?.data_nature === "stock" ? "stock" : row?.data_nature === "monthly" ? "flow"
    : row?.data_nature === "cumulative" ? "cumulative" : row?.variable_type === "index" && s.nature !== "rate" ? "index" : s.nature;
  s.inLive = store.live.current && !!row;
  s.search = norm([s.name, s.label, s.description, s.terms, s.group, s.category, s.id].join(" ")) + " " + synonyms(s);
}

function synonyms(s) {
  const z = norm(s.label + " " + s.id);
  let out = "";
  if (/gdp|gross domestic/.test(z)) out += " gdp gross domestic product output growth national accounts economy";
  if (/\bm2\b|broad money/.test(z)) out += " money supply broad money m2 liquidity";
  if (/\bm1\b|narrow money/.test(z)) out += " money supply narrow money m1";
  if (/cpi|consumer price/.test(z)) out += " consumer price index inflation cost of living";
  if (/wpi|wholesale/.test(z)) out += " wholesale price inflation";
  if (/remittance/.test(z)) out += " remittances workers transfers migrant";
  if (/^bop goods credit|general merchandise credit/.test(z)) out += " exports export";
  if (/^bop goods debit|general merchandise debit/.test(z)) out += " imports import";
  if (/foreign assets|reserve assets|foreign exchange/.test(z)) out += " reserves forex foreign exchange reserves";
  if (/non performing|npl/.test(z)) out += " npl bad loans non performing";
  if (/lending rate|deposit rate|base rate|spread/.test(z)) out += " interest rate";
  if (/^gbo/.test(z)) out += " government budget fiscal public finance";
  if (/deficit/.test(z)) out += " fiscal deficit budget balance";
  if (/private sector/.test(z)) out += " credit loans lending";
  if (/travel/.test(z)) out += " tourism";
  if (/^qeb fx/.test(z)) out += " dollar usd forex currency exchange rate";
  if (/^qeb reserves/.test(z)) out += " forex reserves foreign exchange reserves";
  if (/^qeb trade/.test(z)) out += " export import trade india china customs";
  if (/^qeb rates/.test(z)) out += " interest rate policy rate monetary policy corridor";
  if (/^qeb nepse/.test(z)) out += " stock market share market shares equity";
  if (/^qeb debt/.test(z)) out += " public debt government debt borrowing";
  if (/^qeb revenue/.test(z)) out += " tax revenue vat customs excise income tax";
  if (/^qeb cpi/.test(z)) out += " inflation prices cpi category";
  return out;
}

async function loadCatalog() {
  const liveTask = loadLive().catch(() => { store.live.reachable = false; });
  let stat = null;
  try { stat = await fetchJSON(CATALOG_URL, { cache: "no-cache" }); } catch (e) { /* fall through */ }
  if (!stat) { try { stat = await snapshot(); } catch (e) { /* fall through */ } }
  await liveTask;
  if (!stat && !store.live.reachable) throw new Error("Neither the database nor the data files in this site could be loaded. Check the connection and reload.");
  const entries = stat ? stat.catalog : [...store.live.rows.values()].map((r, i) => ({ id: r.id, indicator: r.indicator, frequency: r.frequency,
    unit: r.unit, ...classify(r.id, r.unit), group: "All indicators", order: i, observations: r.observation_count, start: r.start_date, end: r.end_date,
    source: r.source, note: r.note }));
  if (!stat) store.live.current = true;
  store.meta = stat || {};
  for (const c of entries) {
    const s = { id: c.id, label: c.indicator, unit: c.unit, frequency: c.frequency, category: c.category, group: c.group, nature: c.nature,
      order: c.order, count: c.observations, start: c.start, end: c.end, source: c.source, note: c.note };
    applyOverlay(s, store.live.rows.get(c.id));
    if (s.inLive && s.live.end_date) { s.end = String(s.live.end_date).slice(0, 10); s.start = String(s.live.start_date || s.start).slice(0, 10); s.count = s.live.observation_count || s.count; }
    store.series.set(s.id, s);
  }
}

function getObs(id) {
  if (!store.obs.has(id)) store.obs.set(id, loadObs(id));
  return store.obs.get(id);
}

async function loadObs(id) {
  const s = store.series.get(id);
  if (s?.inLive) {
    try {
      const rows = await restAll(`/rest/v1/macro_observations?select=observation_date,period,fiscal_year,value&series_id=eq.${encodeURIComponent(id)}&order=observation_date.asc`);
      const clean = rows.map((r) => ({ date: String(r.observation_date).slice(0, 10), period: r.period || "", fy: r.fiscal_year || "", value: Number(r.value) }))
        .filter((o) => Number.isFinite(o.value));
      if (clean.length) return clean;
    } catch (e) { /* use the snapshot below */ }
    if (!store.fellBack) { store.fellBack = true; showStatus(); }
  }
  const snap = await snapshot();
  return (snap.series?.[id]?.observations || []).map((o) => ({ date: o.date, period: o.period || "", fy: o.fiscal_year || "", value: o.value }));
}

function showStatus() {
  const host = $("#status");
  put(host);
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const live = store.live.current && !store.fellBack;
  host.append(el("span", { class: "dot" + (live ? "" : " snap"), "aria-hidden": "true" }),
    el("b", { text: live ? "Live database" : "Repository snapshot" }), el("br"));
  const stamp = when(live ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc);
  const reason = live ? "" : store.live.reachable && !store.live.current ? "The database has not been republished by the current pipeline yet. "
    : store.fellBack ? "Some database requests failed. " : "The database could not be reached. ";
  host.append(reason + (stamp ? `Data built ${stamp}.` : ""));
}

// ------------------------------------------------------------------ time, aggregation and transformations
/** Observations -> points with a sortable period key (k), a position in decimal years (t) and a label. */
function toPoints(s, obs) {
  const out = [];
  for (const o of obs) {
    const y = +o.date.slice(0, 4), m = +o.date.slice(5, 7);
    if (s.frequency === "Monthly") {
      const fy = m >= 8 ? y : y - 1, mi = (m + 4) % 12;
      out.push({ k: y * 12 + m - 1, t: y + (m - 0.5) / 12, label: `Mid-${MONTHS[m - 1]} ${y}`, fy, mi, q: Math.floor(mi / 3) + 1, value: o.value });
    } else if (s.frequency === "Quarterly") {
      const hit = /(\d{4})\/\d{2}\s*Q([1-4])/.exec(o.period);
      let fy, q;
      if (hit) { fy = +hit[1]; q = +hit[2]; } else { fy = m >= 8 ? y : y - 1; q = Math.floor(((m + 4) % 12) / 3) + 1; }
      out.push({ k: fy * 4 + q - 1, t: fy + (6.5 + 3 * q) / 12, label: `${fyLabel(fy)} Q${q}`, fy, q, value: o.value });
    } else {
      const hit = /(\d{4})\s*[/-]/.exec(o.period || o.fy);
      const fy = hit ? +hit[1] : y - 1;
      out.push({ k: fy, t: fy + 18.5 / 12, label: fyLabel(fy), fy, value: o.value });
    }
  }
  out.sort((a, b) => a.k - b.k);
  return out.filter((p, i) => i === 0 || p.k !== out[i - 1].k);
}

/** Cumulative-within-fiscal-year data (an administrator override) -> period flows. */
function decumulate(points) {
  let prev = null;
  return points.map((p) => { const v = prev && prev.fy === p.fy ? p.value - prev.value : p.value; prev = p; return { ...p, value: v }; });
}

/** Monthly -> quarterly or annual, quarterly -> annual. Only complete periods are returned. */
function aggregate(points, nature, from, to) {
  if (from === to) return points;
  if (FREQ_RANK[to] < FREQ_RANK[from]) return [];
  const need = from === "Monthly" ? (to === "Quarterly" ? 3 : 12) : 4;
  const groups = new Map();
  for (const p of points) {
    const key = to === "Annual" ? p.fy : p.fy * 4 + p.q - 1;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const out = [];
  for (const [key, g] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    if (g.length < need) continue;
    const sum = g.reduce((n, p) => n + p.value, 0);
    const value = nature === "flow" ? sum : nature === "stock" ? g[g.length - 1].value : sum / g.length;
    const fy = g[0].fy;
    if (to === "Annual") out.push({ k: fy, t: fy + 18.5 / 12, label: fyLabel(fy), fy, value });
    else { const q = g[0].q; out.push({ k: key, t: fy + (6.5 + 3 * q) / 12, label: `${fyLabel(fy)} Q${q}`, fy, q, value }); }
  }
  return out;
}

const MODES = {
  level: "As published",
  yoy: "Change from a year earlier",
  roll: "12-month total",
  ytd: "Fiscal year to date",
  index: "Index, first period = 100",
};

/** Apply a transformation; returns the points and the unit they are now in. */
function transform(points, nature, freq, mode, unit) {
  const lag = LAG[freq];
  if (mode === "yoy") {
    const byKey = new Map(points.map((p) => [p.k, p.value]));
    const out = [];
    for (const p of points) {
      const prior = byKey.get(p.k - lag);
      if (prior === undefined) continue;
      if (nature === "rate") out.push({ ...p, value: p.value - prior });
      else if (prior > 0) out.push({ ...p, value: 100 * (p.value / prior - 1) });
    }
    return { points: out, unit: nature === "rate" ? "pp" : "pct" };
  }
  if (mode === "roll" && nature === "flow" && freq !== "Annual") {
    const out = [];
    for (let i = lag - 1; i < points.length; i++) {
      if (points[i].k - points[i - lag + 1].k !== lag - 1) continue;
      let sum = 0;
      for (let j = i - lag + 1; j <= i; j++) sum += points[j].value;
      out.push({ ...points[i], value: sum });
    }
    return { points: out, unit };
  }
  if (mode === "ytd" && nature === "flow" && freq !== "Annual") {
    let run = 0, fy = null;
    return { points: points.map((p) => { run = p.fy === fy ? run + p.value : p.value; fy = p.fy; return { ...p, value: run }; }), unit };
  }
  if (mode === "index") {
    const base = points.find((p) => p.value > 0)?.value;
    return { points: base ? points.map((p) => ({ ...p, value: 100 * p.value / base })) : [], unit: "idx" };
  }
  return { points, unit };
}

const UNIT_TEXT = { pct: "% change from a year earlier", pp: "Percentage points, change from a year earlier", idx: "Index, first period shown = 100" };

/** Fetch a series and bring it to the requested frequency and transformation. */
async function prepared(id, freq, mode = "level", years = 0) {
  const s = store.series.get(id);
  if (!s) return null;
  const obs = await getObs(id);
  let nature = s.natureNow, points = toPoints(s, obs);
  if (nature === "cumulative") { points = decumulate(points); nature = "flow"; }
  const target = freq && freq !== "auto" ? freq : s.frequency;
  points = aggregate(points, nature, s.frequency, target);
  if (mode === "index" && years && points.length) { const end = points[points.length - 1].t; points = points.filter((p) => p.t >= end - years - 1e-6); }
  const result = transform(points, nature, target, mode, s.unit);
  return { s, nature, freq: target, points: result.points, unit: result.unit };
}

function withinRange(sets, years) {
  if (!years) return sets;
  const end = Math.max(...sets.flatMap((x) => (x.points.length ? [x.points[x.points.length - 1].t] : [])));
  return sets.map((x) => ({ ...x, points: x.points.filter((p) => p.t >= end - years - 1e-6) }));
}

function isStale(freq, point) {
  if (!point) return false;
  const now = new Date(), today = now.getUTCFullYear() + (now.getUTCMonth() + 0.5) / 12;
  return today - point.t > { Monthly: 0.8, Quarterly: 1.3, Annual: 2.4 }[freq];
}

function staleBadge(text) {
  const icon = svgEl("svg", { viewBox: "0 0 16 16", width: 12, height: 12, "aria-hidden": "true" });
  icon.append(svgEl("circle", { cx: 8, cy: 8, r: 6.5, fill: "none", stroke: "currentColor", "stroke-width": 1.6 }),
    svgEl("path", { d: "M8 4.5V8.4L10.4 10", fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round" }));
  return el("span", { class: "stale", title: "NRB's published file has not been extended beyond this period." }, icon, text);
}

// ------------------------------------------------------------------ charts
const tip = {
  node: null,
  show(x, y, head, rows) {
    const node = this.node || (this.node = $("#tip"));
    put(node, el("div", { class: "tip-head", text: head }));
    for (const r of rows) {
      node.append(el("div", { class: "tip-row" }, r.color ? el("span", { class: "key", style: `border-color:${r.color}` }) : null,
        el("b", { text: r.value }), r.name ? el("span", { class: "nm", text: r.name }) : null));
    }
    node.hidden = false;
    const box = node.getBoundingClientRect(), pad = 14;
    let left = x + pad, top = y - box.height - 10;
    if (left + box.width > window.innerWidth - 8) left = x - box.width - pad;
    if (top < 8) top = y + 18;
    node.style.left = `${Math.max(8, left)}px`;
    node.style.top = `${top}px`;
  },
  hide() { if (this.node) this.node.hidden = true; },
};

function legend(series, box = false) {
  return el("div", { class: "legend" }, series.map((x) => el("span", {}, el("i", { class: "key" + (box ? " box" : ""), style: box ? `background:${x.color}` : `border-color:${x.color}` }), x.name)));
}

function observeResize(host, draw) {
  let width = 0;
  const ro = new ResizeObserver(() => { const w = host.clientWidth; if (w && Math.abs(w - width) > 2) { width = w; draw(); } });
  ro.observe(host);
}

function yearTicks(t0, t1, plotW) {
  const span = t1 - t0, max = Math.max(2, Math.floor(plotW / 54));
  if (span < 2.2) {                                   // short spans: label quarters by month
    const ticks = [];
    for (let m = Math.ceil(t0 * 12 - 0.5); m <= t1 * 12 - 0.5; m++) if (m % 3 === 0) ticks.push({ t: (m + 0.5) / 12, label: `${MONTHS[((m % 12) + 12) % 12]} ${String(Math.floor(m / 12)).slice(2)}` });
    return ticks.filter((_, i) => i % Math.ceil(ticks.length / max) === 0);
  }
  const step = [1, 2, 5, 10, 20, 25, 50].find((s) => span / s <= max) || 50;
  const ticks = [];
  for (let y = Math.ceil(t0 / step) * step; y <= t1; y += step) ticks.push({ t: y, label: String(y) });
  return ticks;
}

/** Multi-series line chart with a crosshair that reads every series at the nearest period. */
function lineChart(host, cfg) {
  host.classList.add("chart");
  host.tabIndex = 0;
  host.setAttribute("role", "img");
  host.setAttribute("aria-label", cfg.label || "Line chart");
  const series = cfg.series.filter((x) => x.points.length);
  const values = series.flatMap((x) => x.points.map((p) => p.value / cfg.div));
  const periods = new Map();
  series.forEach((x, i) => x.points.forEach((p) => {
    if (!periods.has(p.k)) periods.set(p.k, { k: p.k, t: p.t, label: p.label, vals: [] });
    periods.get(p.k).vals[i] = p.value / cfg.div;
  }));
  const xs = [...periods.values()].sort((a, b) => a.t - b.t);
  let current = -1, layer = null, geom = null;

  const draw = () => {
    const W = Math.max(260, host.clientWidth), H = cfg.height || 250;
    let lo = Math.min(...values), hi = Math.max(...values);
    if (lo > 0 && (cfg.zero || lo < hi * 0.55)) lo = 0;
    if (hi < 0) hi = 0;
    const padY = (hi - lo || 1) * 0.06;
    const scale = niceTicks(lo < 0 ? lo - padY : lo > 0 ? Math.max(0, lo - padY) : 0, hi > 0 ? hi + padY : 0, H > 200 ? 5 : 3);
    const dg = tickDigits(scale.step);
    const left = Math.max(30, Math.max(...scale.ticks.map((v) => fmt(v, dg).length)) * 6.6 + 12), right = 14, top = 10, bottom = 26;
    const t0 = cfg.xDomain ? cfg.xDomain[0] : xs[0].t, t1raw = cfg.xDomain ? cfg.xDomain[1] : xs[xs.length - 1].t;
    const t1 = t1raw === t0 ? t0 + 1 : t1raw;
    const X = (t) => left + (t - t0) * (W - left - right) / (t1 - t0);
    const Y = (v) => top + (scale.hi - v) * (H - top - bottom) / (scale.hi - scale.lo);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, "aria-hidden": "true" });
    for (const v of scale.ticks) {
      svg.append(svgEl("line", { class: v === 0 ? "baseline" : "gridline", x1: left, x2: W - right, y1: Y(v), y2: Y(v) }),
        svgEl("text", { x: left - 8, y: Y(v) + 4, "text-anchor": "end" }, fmt(v, dg)));
    }
    if (scale.lo > 0 || scale.hi < 0) svg.append(svgEl("line", { class: "baseline", x1: left, x2: W - right, y1: H - bottom, y2: H - bottom }));
    for (const tick of cfg.xTicks || yearTicks(t0, t1, W - left - right)) {
      svg.append(svgEl("text", { x: X(tick.t), y: H - 7, "text-anchor": "middle" }, tick.label));
    }
    const floor = Y(clamp(0, scale.lo, scale.hi));
    series.forEach((x) => {
      const steps = x.points.slice(1).map((p, i) => p.k - x.points[i].k).sort((a, b) => a - b);
      const gap = (steps[Math.floor(steps.length / 2)] || 1) * 1.6;
      let d = "", segStart = null, area = "";
      x.points.forEach((p, i) => {
        const brk = i === 0 || p.k - x.points[i - 1].k > gap;
        const px = X(p.t).toFixed(1), py = Y(p.value / cfg.div).toFixed(1);
        if (brk && segStart !== null) area += `L${X(x.points[i - 1].t).toFixed(1)},${floor}L${segStart},${floor}Z`;
        d += `${brk ? "M" : "L"}${px},${py}`;
        if (brk) { segStart = px; area += `M${px},${py}`; } else area += `L${px},${py}`;
      });
      area += `L${X(x.points[x.points.length - 1].t).toFixed(1)},${floor}L${segStart},${floor}Z`;
      if (series.length === 1 && !cfg.noArea) svg.append(svgEl("path", { d: area, fill: x.color, opacity: 0.1 }));
      svg.append(svgEl("path", { d, fill: "none", stroke: x.color, "stroke-width": x.thin ? 1.6 : 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      const last = x.points[x.points.length - 1];
      if (!x.thin) svg.append(svgEl("circle", { cx: X(last.t), cy: Y(last.value / cfg.div), r: 4, fill: x.color, stroke: "#fff", "stroke-width": 2 }));
    });
    layer = svgEl("g", {});
    svg.append(layer);
    const hit = svgEl("rect", { x: left, y: top, width: W - left - right, height: H - top - bottom, fill: "transparent" });
    svg.append(hit);
    hit.addEventListener("pointermove", (e) => {
      const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) * W / box.width;
      let best = 0, dist = Infinity;
      xs.forEach((p, i) => { const dd = Math.abs(X(p.t) - px); if (dd < dist) { dist = dd; best = i; } });
      point(best, e.clientX, e.clientY);
    });
    hit.addEventListener("pointerleave", clear);
    put(host, svg);
    geom = { X, Y, top, bottom, H, W, svg, dg: Math.max(dg, cfg.digits ?? 0) };
    current = -1;
  };

  function point(i, cx, cy) {
    if (!geom) return;
    current = i;
    const p = xs[i], { X, Y, top, bottom, H, W, svg } = geom;
    put(layer, svgEl("line", { class: "cross", x1: X(p.t), x2: X(p.t), y1: top, y2: H - bottom }));
    const rows = [];
    series.forEach((x, n) => {
      const v = p.vals[n];
      if (v === undefined) return;
      layer.append(svgEl("circle", { cx: X(p.t), cy: Y(v), r: 4.5, fill: x.color, stroke: "#fff", "stroke-width": 2 }));
      rows.push({ color: x.color, value: cfg.tipValue ? cfg.tipValue(v * cfg.div) : fmt(v, cfg.tipDigits ?? Math.max(geom.dg, 1)) + (cfg.suffix || ""), name: x.name, v });
    });
    rows.sort((a, b) => b.v - a.v);
    if (cx === undefined) {
      const box = svg.getBoundingClientRect();
      cx = box.left + X(p.t) * box.width / W; cy = box.top + top + 30;
    }
    tip.show(cx, cy, cfg.tipHead ? cfg.tipHead(p) : p.label, rows);
  }
  function clear() { if (layer) put(layer); tip.hide(); current = -1; }

  host.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      point(clamp((current < 0 ? xs.length - 1 : current) + (e.key === "ArrowLeft" ? -1 : 1), 0, xs.length - 1));
    } else if (e.key === "Escape") clear();
  });
  host.addEventListener("focus", () => { if (host.matches(":focus-visible")) point(xs.length - 1); });
  host.addEventListener("blur", clear);
  if (!series.length) { put(host, el("div", { class: "empty", text: "No observations for this period." })); return; }
  draw();
  observeResize(host, draw);
}

/** Single-series column chart; bars grow from zero and each bar carries its own tooltip. */
function columnChart(host, cfg) {
  host.classList.add("chart");
  host.tabIndex = 0;
  host.setAttribute("role", "img");
  host.setAttribute("aria-label", cfg.label || "Column chart");
  const pts = cfg.points;
  if (!pts.length) { put(host, el("div", { class: "empty", text: "No observations for this period." })); return; }
  const values = pts.map((p) => p.value / cfg.div);
  let bars = [], geom = null, current = -1;

  const draw = () => {
    const W = Math.max(260, host.clientWidth), H = cfg.height || 250;
    const scale = niceTicks(Math.min(0, ...values), Math.max(0, ...values) * 1.08, 5);
    const dg = tickDigits(scale.step);
    const left = Math.max(30, Math.max(...scale.ticks.map((v) => fmt(v, dg).length)) * 6.6 + 12), right = 10, top = 16, bottom = 26;
    const band = (W - left - right) / pts.length, bw = clamp(band * 0.68, 2, 24);
    const Y = (v) => top + (scale.hi - v) * (H - top - bottom) / (scale.hi - scale.lo);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, "aria-hidden": "true" });
    for (const v of scale.ticks) {
      if (v !== 0) svg.append(svgEl("line", { class: "gridline", x1: left, x2: W - right, y1: Y(v), y2: Y(v) }));
      svg.append(svgEl("text", { x: left - 8, y: Y(v) + 4, "text-anchor": "end" }, fmt(v, dg)));
    }
    const labelW = Math.max(...pts.map((p) => (cfg.tick ? cfg.tick(p) : p.label).length)) * 6.4 + 12;
    const every = Math.max(1, Math.ceil(labelW / band));
    bars = [];
    pts.forEach((p, i) => {
      const cx = left + band * (i + 0.5), v = values[i], y0 = Y(0), y1 = Y(v), h = Math.abs(y1 - y0), r = Math.min(4, bw / 2, h);
      const x = cx - bw / 2;
      const d = v >= 0
        ? `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + bw - r}Q${x + bw},${y1} ${x + bw},${y1 + r}V${y0}Z`
        : `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + bw - r}Q${x + bw},${y1} ${x + bw},${y1 - r}V${y0}Z`;
      const bar = svgEl("path", { d, fill: cfg.color || PALETTE[0] });
      svg.append(bar);
      bars.push({ bar, cx, y: Math.min(y0, y1) });
      if ((pts.length - 1 - i) % every === 0) svg.append(svgEl("text", { x: cx, y: H - 7, "text-anchor": "middle" }, cfg.tick ? cfg.tick(p) : p.label));
    });
    svg.append(svgEl("line", { class: "baseline", x1: left, x2: W - right, y1: Y(0), y2: Y(0) }));
    const lastV = values[values.length - 1], lastX = left + band * (pts.length - 0.5);
    svg.append(svgEl("text", { class: "val", x: lastX + bw / 2, y: lastV >= 0 ? Y(lastV) - 6 : Y(lastV) + 15, "text-anchor": "end" }, fmt(lastV, Math.max(dg, cfg.digits ?? 1))));
    const hit = svgEl("rect", { x: left, y: 0, width: W - left - right, height: H - bottom, fill: "transparent" });
    svg.append(hit);
    hit.addEventListener("pointermove", (e) => {
      const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) * W / box.width;
      point(clamp(Math.floor((px - left) / band), 0, pts.length - 1), e.clientX, e.clientY);
    });
    hit.addEventListener("pointerleave", clear);
    put(host, svg);
    geom = { svg, W, dg };
    current = -1;
  };
  function point(i, cx, cy) {
    if (!geom) return;
    bars.forEach((b, n) => b.bar.setAttribute("opacity", n === i ? 1 : 0.55));
    current = i;
    if (cx === undefined) { const box = geom.svg.getBoundingClientRect(); cx = box.left + bars[i].cx * box.width / geom.W; cy = box.top + bars[i].y; }
    tip.show(cx, cy, pts[i].label, [{ color: null, value: cfg.tipValue ? cfg.tipValue(pts[i].value) : fmt(values[i], Math.max(geom.dg, cfg.digits ?? 1)) + (cfg.suffix || ""), name: cfg.name }]);
  }
  function clear() { bars.forEach((b) => b.bar.removeAttribute("opacity")); tip.hide(); current = -1; }
  host.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); point(clamp((current < 0 ? pts.length - 1 : current) + (e.key === "ArrowLeft" ? -1 : 1), 0, pts.length - 1)); }
    else if (e.key === "Escape") clear();
  });
  host.addEventListener("focus", () => { if (host.matches(":focus-visible")) point(pts.length - 1); });
  host.addEventListener("blur", clear);
  draw();
  observeResize(host, draw);
}

/** Ranked horizontal bars, one hue, each with its value at the tip. */
function hbarChart(host, rows, digits = 1, suffix = "") {
  const lo = Math.min(0, ...rows.map((r) => r.value)), hi = Math.max(0, ...rows.map((r) => r.value)), span = hi - lo || 1;
  const zero = (0 - lo) / span * 100;
  const grid = el("div", { class: "hbars", role: "list" });
  for (const r of rows) {
    const x0 = Math.min(zero, (r.value - lo) / span * 100), w = Math.abs(r.value) / span * 100;
    const inner = el("div", { style: `position:absolute;top:0;bottom:0;left:${lo < 0 ? 46 : 0}px;right:52px` },
      el("div", { class: "zero", style: `left:${zero}%` }),
      el("div", { class: "bar " + (r.value >= 0 ? "pos" : "neg"), style: `left:${x0}%;width:${w}%` }),
      el("div", { class: "num", style: r.value >= 0 ? `left:calc(${x0 + w}% + 6px)` : `right:calc(${100 - x0}% + 6px)`, text: fmt(r.value, digits) + suffix }));
    grid.append(el("div", { class: "row", role: "listitem" }, el("div", { class: "nm", title: r.name, text: r.name }), el("div", { class: "track" }, inner)));
  }
  put(host, grid);
}

function sparkline(points, color = PALETTE[0]) {
  const W = 140, H = 34, pad = 5;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" });
  if (points.length < 2) return svg;
  const vs = points.map((p) => p.value), lo = Math.min(...vs), hi = Math.max(...vs), t0 = points[0].t, t1 = points[points.length - 1].t;
  const X = (t) => pad + (t - t0) * (W - 2 * pad) / (t1 - t0 || 1), Y = (v) => pad + (hi - v) * (H - 2 * pad) / (hi - lo || 1);
  if (lo < 0 && hi > 0) svg.append(svgEl("line", { x1: pad, x2: W - pad, y1: Y(0), y2: Y(0), stroke: "#d5dde6", "stroke-width": 1 }));
  svg.append(svgEl("path", { d: points.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.value).toFixed(1)}`).join(""), fill: "none", stroke: CONTEXT[0], "stroke-width": 1.6, "stroke-linejoin": "round" }));
  const last = points[points.length - 1];
  svg.append(svgEl("circle", { cx: X(last.t), cy: Y(last.value), r: 3.2, fill: color, stroke: "#fff", "stroke-width": 1.5 }));
  return svg;
}

/** The table twin of a chart: one row per period, newest first. */
function dataTable(series, div, digits, limit = 0) {
  const periods = new Map();
  series.forEach((x, i) => x.points.forEach((p) => {
    if (!periods.has(p.k)) periods.set(p.k, { t: p.t, label: p.label, vals: [] });
    periods.get(p.k).vals[i] = p.value / div;
  }));
  let rows = [...periods.values()].sort((a, b) => b.t - a.t);
  if (limit) rows = rows.slice(0, limit);
  const table = el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Period" }), series.map((x) => el("th", { class: "num", text: x.name })))),
    el("tbody", {}, rows.map((r) => el("tr", {}, el("td", { text: r.label }), series.map((_, i) => el("td", { class: "num", text: r.vals[i] === undefined ? "" : fmt(r.vals[i], digits) }))))));
  return el("div", { class: "table-wrap", tabindex: "0" }, table);
}

// ------------------------------------------------------------------ chart cards for the sector pages
const CHARTS = {
  real: [
    { type: "column", title: "Real GDP growth by fiscal year", id: "annual_real_gdp_growth_at_basic_prices", freq: "Annual", sub: "Percent, at basic prices" },
    { type: "column", title: "Real GDP growth by quarter", id: "gdp_growth_yoy__aggregate", freq: "Quarterly", last: 28, sub: "Percent change from the same quarter a year earlier" },
    { type: "line", title: "Growth of agriculture, industry and services", ids: ["annual_agriculture_real_gdp_growth", "annual_industry_real_gdp_growth", "annual_services_real_gdp_growth"],
      names: ["Agriculture", "Industry", "Services"], freq: "Annual" },
    { type: "hbar", title: "Growth by economic activity", match: /^annual_gdp_growth_activity__[a-r]_/, strip: /^Real GDP growth, annual: /, sub: "Percent, real" },
    { type: "line", title: "Shares of GDP by broad sector", ids: ["annual_agriculture_share_of_gdp", "annual_industry_share_of_gdp", "annual_services_share_of_gdp"],
      names: ["Agriculture", "Industry", "Services"], freq: "Annual", zero: true },
    { type: "line", title: "Investment and saving as a share of GDP", ids: ["annual_gross_capital_formation_share_of_gdp", "annual_gross_national_saving_share_of_gdp", "annual_gross_domestic_saving_share_of_gdp"],
      names: ["Gross capital formation", "Gross national saving", "Gross domestic saving"], freq: "Annual" },
    { type: "column", title: "Quarter-on-quarter growth, seasonally adjusted", id: "gdp_growth_qoq_sa__aggregate", freq: "Quarterly", last: 28, sub: "Percent change from the previous quarter" },
    { type: "line", title: "Income per person", ids: ["annual_per_capita_gdp", "annual_per_capita_gni"], names: ["GDP per capita", "GNI per capita"], freq: "Annual", zero: true },
  ],
  prices: [
    { type: "line", wide: true, title: "Consumer price inflation", ids: ["monthly_cpi__overall_inflation", "monthly_cpi__food_and_beverages_inflation", "monthly_cpi__non_food_and_services_inflation"],
      names: ["Overall", "Food and beverages", "Non-food and services"], freq: "Monthly", sub: "Percent change from a year earlier, monthly" },
    { type: "line", title: "Consumer and wholesale price inflation", ids: ["monthly_cpi__overall_inflation", "monthly_wpi__overall_inflation"], names: ["Consumer prices", "Wholesale prices"], freq: "Monthly", sub: "Percent change from a year earlier" },
    { type: "line", title: "Consumer price index", ids: ["monthly_cpi__overall_index", "monthly_cpi__food_and_beverages_index", "monthly_cpi__non_food_and_services_index"],
      names: ["Overall", "Food and beverages", "Non-food and services"], freq: "Monthly", sub: "2023/24 = 100",
      note: "Observations before mid-August 2024 were published on a 2014/15 base and are rescaled so that 2023/24 averages 100." },
    { type: "column", title: "Annual average inflation", id: "annual_cpi_national__overall_cpi_inflation", freq: "Annual", sub: "Percent, national CPI" },
    { type: "line", title: "Inflation by region", ids: ["annual_cpi_kathmandu_valley__overall_cpi", "annual_cpi_terai__overall_cpi", "annual_cpi_hills__overall_cpi", "annual_cpi_mountain__overall_cpi"],
      names: ["Kathmandu Valley", "Terai", "Hills", "Mountain"], freq: "Annual", mode: "yoy", sub: "Percent change in the annual average CPI" },
    { type: "hbar", title: "Price change by category", match: /^qeb_cpi__(?!.*_annual$)/, strip: /^Consumer price index: /, freq: "Monthly", mode: "yoy",
      sub: "Percent change from a year earlier" },
    { type: "line", title: "Wholesale price index", ids: ["monthly_wpi__overall_index"], names: ["Wholesale price index"], freq: "Monthly", sub: "2017/18 = 100" },
    { type: "line", title: "Salary and wage rate growth", ids: ["monthly_swri__overall_salary_and_wage_rate_index_change", "monthly_swri__salary_index_change", "monthly_swri__wage_rate_index_change"],
      names: ["Overall", "Salaries", "Wage rates"], freq: "Monthly", sub: "Percent change from a year earlier, 2004/05-base index",
      note: "This index ended in mid-July 2024. NRB now publishes a quarterly index on a 2023/24 base; find it in the data explorer under Salary and wage rates." },
  ],
  monetary: [
    { type: "line", wide: true, title: "Growth of money, credit and deposits", ids: ["monetary_M2_growth_yoy", "monetary_private_credit_growth_yoy", "monetary_bfi_deposits_growth_yoy"],
      names: ["Broad money (M2)", "Private sector credit", "Deposits"], freq: "Monthly", sub: "Percent change from a year earlier" },
    { type: "line", title: "Policy and money market rates", ids: ["qeb_rates__repo_rate", "qeb_rates__interbank_rate", "qeb_rates__tbill_91_day", "qeb_rates__bank_rate"],
      names: ["Policy rate (repo)", "Interbank rate", "91-day Treasury bill", "Bank rate"], freq: "Monthly", sub: "Percent",
      note: "Months without a Treasury bill auction or an interbank transaction are left blank." },
    { type: "line", title: "Money supply", ids: ["monetary_M2", "monetary_M1"], names: ["Broad money (M2)", "Narrow money (M1)"], freq: "Monthly", zero: true },
    { type: "line", title: "Net foreign and net domestic assets", ids: ["dcs__foreign_assets_net", "dcs__net_domestic_assets"], names: ["Net foreign assets", "Net domestic assets"], freq: "Monthly", zero: true, from: 2012,
      sub: "The two counterparts of broad money" },
    { type: "line", title: "Domestic credit", ids: ["dcs__claims_on_private_sector", "dcs__net_claims_on_government"], names: ["Claims on the private sector", "Net claims on government"], freq: "Monthly", zero: true, from: 2012 },
    { type: "line", title: "Reserve money and NRB foreign assets", ids: ["cbs__reserve_money", "cbs__foreign_assets"], names: ["Reserve money", "NRB foreign assets"], freq: "Monthly", zero: true },
    { type: "line", title: "Currency and demand deposits", ids: ["dcs__currency", "dcs__demand_deposits"], names: ["Currency in circulation", "Demand deposits"], freq: "Monthly", zero: true, from: 2012,
      sub: "The two parts of narrow money (M1)" },
    { type: "line", title: "Deposits by type", ids: ["odc__saving_deposits", "odc__fixed_deposits", "odc__call_deposits", "odc__demand_deposits"], names: ["Saving", "Fixed", "Call", "Demand"], freq: "Monthly", zero: true, from: 2012 },
  ],
  financial: [
    { type: "line", wide: true, title: "Interest rates of commercial banks", ids: ["bank_rate__weighted_average_lending_rate", "bank_rate__base_rate", "bank_rate__weighted_average_deposit_rate"],
      names: ["Average lending rate", "Base rate", "Average deposit rate"], freq: "Monthly", sub: "Percent, weighted averages" },
    { type: "line", title: "Deposit rates by type", ids: ["bank_rate__fixed_deposit_rate", "bank_rate__saving_deposit_rate", "bank_rate__call_deposit_rate"], names: ["Fixed", "Saving", "Call"], freq: "Monthly" },
    { type: "line", title: "Non-performing loans", ids: ["bank_npl__aggregate", "bank_npl__class_a", "bank_npl__class_b", "bank_npl__class_c"],
      names: ["All classes", "Commercial banks (A)", "Development banks (B)", "Finance companies (C)"], freq: "Quarterly", sub: "Percent of total loans, quarterly" },
    { type: "line", title: "Credit to deposit ratio", ids: ["bank_ratio__credit_to_deposit_ratio"], names: ["Credit to deposit ratio"], freq: "Monthly", sub: "Percent" },
    { type: "line", title: "Capital adequacy", ids: ["bank_ratio__total_capital_to_risk_weighted_assets", "bank_ratio__core_capital_to_risk_weighted_assets"], names: ["Total capital", "Core capital"], freq: "Monthly",
      sub: "Percent of risk-weighted assets" },
    { type: "line", title: "Deposits and credit relative to GDP", ids: ["bank_ratio__deposits_to_gdp", "bank_ratio__credit_to_gdp"], names: ["Deposits", "Credit"], freq: "Monthly", sub: "Percent of GDP" },
    { type: "line", title: "Accounts and mobile banking users", ids: ["bank_access__number_of_deposit_accounts", "bank_access__mobile_banking_customers"], names: ["Deposit accounts", "Mobile banking customers"], freq: "Monthly", zero: true },
    { type: "line", title: "NEPSE index", ids: ["qeb_nepse__index_quarterly"], names: ["NEPSE index"], freq: "Quarterly", sub: "End of quarter" },
    { type: "hbar", title: "Commercial bank credit by sector", match: /^qeb_credit__(?!total).*_annual$/, strip: /^Commercial bank credit: |, annual$/g },
    { type: "line", title: "Liquidity", ids: ["bank_ratio__liquid_assets_to_deposits", "bank_ratio__cash_and_bank_balance_to_deposits"], names: ["Liquid assets", "Cash and bank balance"], freq: "Monthly", sub: "Percent of deposits" },
  ],
  fiscal: [
    { type: "profile", title: "Revenue through the fiscal year", id: "gbo__revenue" },
    { type: "profile", title: "Expenditure through the fiscal year", id: "gbo__total_expenditure" },
    { type: "line", title: "Revenue and expenditure by fiscal year", ids: ["gbo__total_expenditure", "gbo__revenue"], names: ["Expenditure", "Revenue"], freq: "Annual", zero: true,
      note: "From 2019/20 revenue includes the share transferable to provinces and local governments, and expenditure covers the federal government." },
    { type: "column", title: "Budget balance by fiscal year", id: "gbo__deficit_surplus", freq: "Annual", sub: "Deficit (−) or surplus (+)" },
    { type: "line", title: "Recurrent, capital and financial expenditure", ids: ["gbo__recurrent_expenditure", "gbo__capital_expenditure", "gbo__financial_expenditure"], names: ["Recurrent", "Capital", "Financial"], freq: "Annual", zero: true,
      note: "Only fiscal years for which NRB published a monthly breakdown are shown." },
    { type: "line", title: "Financing of the budget", ids: ["gbo__domestic_borrowing", "gbo__foreign_loans", "gbo__foreign_grants"], names: ["Domestic borrowing", "Foreign loans", "Foreign grants"], freq: "Annual", zero: true },
    { type: "line", title: "Government debt as a share of GDP", ids: ["qeb_debt__total_share_of_gdp_annual", "qeb_debt__external_share_of_gdp_annual", "qeb_debt__domestic_share_of_gdp_annual"],
      names: ["Total", "External", "Domestic"], freq: "Annual", zero: true, sub: "Percent of GDP, end of fiscal year" },
    { type: "line", title: "Revenue by main head", ids: ["qeb_revenue__value_added_tax_annual", "qeb_revenue__income_tax_annual", "qeb_revenue__customs_annual", "qeb_revenue__excise_duties_annual", "qeb_revenue__non_tax_revenue_annual"],
      names: ["Value added tax", "Income tax", "Customs", "Excise", "Non-tax revenue"], freq: "Annual", zero: true, years: 0 },
  ],
  external: [
    { type: "column", wide: true, title: "Current account balance by month", id: "bop_current_account_net", freq: "Monthly", tick: "month" },
    { type: "profile", title: "Remittance inflows through the fiscal year", id: "bop_o_w_workers_remittances_credit" },
    { type: "line", title: "Goods exports and imports", ids: ["bop_goods_debit", "bop_goods_credit"], names: ["Imports", "Exports"], freq: "Monthly", zero: true, sub: "Monthly" },
    { type: "line", title: "Twelve-month totals", ids: ["bop_o_w_workers_remittances_credit", "bop_goods_debit", "bop_goods_credit"], names: ["Remittances", "Goods imports", "Goods exports"], freq: "Monthly", mode: "roll", zero: true,
      sub: "Sum of the latest twelve months" },
    { type: "line", title: "Travel receipts and payments", ids: ["bop_travel_debit", "bop_travel_credit"], names: ["Payments (Nepalis abroad)", "Receipts (visitors to Nepal)"], freq: "Monthly", zero: true },
    { type: "line", title: "Gross foreign assets", ids: ["dcs__foreign_assets", "cbs__foreign_assets"], names: ["Banking system", "NRB"], freq: "Monthly", zero: true, years: 10, sub: "End of month" },
    { type: "column", title: "Services balance by month", id: "bop_services_net", freq: "Monthly", tick: "month", sub: "Receipts less payments" },
    { type: "line", title: "Exchange rate", ids: ["qeb_fx__usd_average"], names: ["Rupees per US dollar"], freq: "Monthly", sub: "Monthly average, middle rate" },
    { type: "line", title: "International reserves of NRB", ids: ["qeb_reserves__total", "qeb_reserves__convertible", "qeb_reserves__inconvertible"],
      names: ["Total", "Convertible currencies", "Inconvertible (Indian rupee)"], freq: "Monthly", zero: true, sub: "End of month" },
    { type: "line", title: "Goods imports by partner", ids: ["qeb_trade__imports_india_annual", "qeb_trade__imports_china_annual", "qeb_trade__imports_other_annual"],
      names: ["India", "China", "Other countries"], freq: "Annual", zero: true, years: 20, sub: "By fiscal year, customs data" },
    { type: "line", title: "Goods exports by partner", ids: ["qeb_trade__exports_india_annual", "qeb_trade__exports_china_annual", "qeb_trade__exports_other_annual"],
      names: ["India", "China", "Other countries"], freq: "Annual", zero: true, years: 20, sub: "By fiscal year, customs data" },
    { type: "line", title: "Remittances and the current account since 2001/02", ids: ["qeb_bop5__remittances_annual", "qeb_bop5__current_account_annual"],
      names: ["Workers' remittances", "Current account balance"], freq: "Annual", years: 0, sub: "By fiscal year, BPM5 presentation",
      note: "NRB stopped the BPM5 presentation after 2023/24; later years are in the BPM6 charts on this page." },
  ],
};

function exploreHref(ids, freq, mode) {
  return `#/explorer?s=${ids.join(",")}${freq ? "&f=" + freq : ""}${mode && mode !== "level" ? "&t=" + mode : ""}`;
}

function chartCard(spec) {
  const body = el("div", {});
  const sub = el("div", { class: "sub", text: spec.sub || "" });
  const actions = el("div", { class: "card-actions" });
  const card = el("section", { class: "card" + (spec.wide ? " wide" : "") },
    el("div", { class: "card-head" }, el("div", {}, el("h3", { text: spec.title }), sub), actions), body,
    spec.note ? el("p", { class: "note", text: spec.note }) : null);
  return { card, body, sub, actions };
}

/** Fill one chart card. Returns nothing; the card shows its own empty or error state. */
async function fillChart(spec, section, parts, token) {
  const years = spec.years ?? store.range[section.key] ?? section.range;
  const { body, sub, actions } = parts;
  const finish = (chartNode, legendNode, tableNode, ids, freq, mode, stale) => {
    if (token !== store.token) return;
    const view = el("div", {}, legendNode, chartNode);
    const toggle = el("button", { class: "btn quiet", type: "button", "aria-pressed": "false", text: "Table" });
    toggle.addEventListener("click", () => {
      const showTable = toggle.getAttribute("aria-pressed") !== "true";
      toggle.setAttribute("aria-pressed", String(showTable));
      toggle.textContent = showTable ? "Chart" : "Table";
      put(body, showTable ? tableNode : view);
    });
    put(actions, toggle, el("a", { class: "btn quiet", href: exploreHref(ids, freq, mode), text: "Explore" }));
    if (stale) sub.append(sub.textContent ? " " : "", staleBadge(stale));
    put(body, view);
  };
  try {
    if (spec.type === "line") {
      let sets = (await Promise.all(spec.ids.map((id) => prepared(id, spec.freq, spec.mode || "level")))).map((x, i) => x && { ...x, name: spec.names[i], color: PALETTE[i] }).filter(Boolean);
      if (spec.from) sets = sets.map((x) => ({ ...x, points: x.points.filter((p) => p.t >= spec.from) }));
      sets = withinRange(sets, years).filter((x) => x.points.length);
      if (!sets.length) throw new Error("empty");
      const unit = sets[0].unit, maxAbs = Math.max(...sets.flatMap((x) => x.points.map((p) => Math.abs(p.value))));
      const sc = unit === "pct" || unit === "pp" ? { div: 1, label: UNIT_TEXT[unit] } : scaleOf(unit, maxAbs);
      const money = MONEY_UNITS.includes(unit);
      if (!spec.sub) sub.textContent = sc.label + (spec.freq === "Annual" ? ", by fiscal year" : "");
      else if (money) sub.textContent = `${sc.label}; ${spec.sub[0].toLowerCase()}${spec.sub.slice(1)}`;
      const node = el("div", {});
      const last = sets[0].points[sets[0].points.length - 1];
      finish(node, sets.length > 1 ? legend(sets) : null, dataTable(sets, sc.div, digitsFor(maxAbs / sc.div)), spec.ids, spec.freq, spec.mode,
        isStale(spec.freq, last) ? `Latest: ${last.label}` : null);
      lineChart(node, { series: sets, div: sc.div, zero: spec.zero, label: spec.title, suffix: unit === "Percent" || unit === "pct" ? "%" : unit === "pp" ? " pp" : "",
        tipValue: MONEY_UNITS.includes(unit) ? (v) => fmtValue(v, unit) : null, tipDigits: 2 });
    } else if (spec.type === "column") {
      const data = await prepared(spec.id, spec.freq, spec.mode || "level");
      if (!data) throw new Error("empty");
      let pts = withinRange([data], spec.last ? 0 : years)[0].points;
      if (spec.last) pts = pts.slice(-spec.last);
      if (!pts.length) throw new Error("empty");
      const maxAbs = Math.max(...pts.map((p) => Math.abs(p.value))), sc = scaleOf(data.unit, maxAbs);
      if (!spec.sub) sub.textContent = sc.label; else if (data.unit !== "Percent") sub.textContent = `${sc.label}. ${spec.sub}`;
      const node = el("div", {}), last = pts[pts.length - 1];
      finish(node, null, dataTable([{ name: data.s.name, points: pts }], sc.div, digitsFor(maxAbs / sc.div)), [spec.id], spec.freq, spec.mode,
        isStale(spec.freq, last) ? `Latest: ${last.label}` : null);
      columnChart(node, { points: pts, div: sc.div, label: spec.title, name: data.s.name, suffix: data.unit === "Percent" ? "%" : "", digits: data.unit === "Percent" ? 1 : undefined,
        tick: spec.tick === "month" ? (p) => p.label.replace("Mid-", "").replace(/ \d\d(\d\d)$/, " $1") : spec.freq === "Quarterly" ? (p) => p.label.replace(/^\d\d(\d\d\/\d\d) /, "$1 ") : null,
        tipValue: MONEY_UNITS.includes(data.unit) ? (v) => fmtValue(v, data.unit) : null });
    } else if (spec.type === "hbar") {
      const ids = [...store.series.values()].filter((x) => spec.match.test(x.id) && x.active).map((x) => x.id);
      const sets = (await Promise.all(ids.map((id) => prepared(id, spec.freq || "Annual", spec.mode || "level")))).filter((x) => x && x.points.length);
      if (!sets.length) throw new Error("empty");
      const latest = Math.max(...sets.map((x) => x.points[x.points.length - 1].k));
      const lastPoint = sets.map((x) => x.points.find((p) => p.k === latest)).find(Boolean);
      const unit = sets[0].unit, pct = unit === "Percent" || unit === "pct";
      const maxAbs = Math.max(...sets.map((x) => Math.abs(x.points.find((p) => p.k === latest)?.value ?? 0)));
      const sc = pct ? { div: 1, label: unit === "pct" ? "Percent change from a year earlier" : "Percent" } : scaleOf(unit, maxAbs);
      const short = (x) => x.s.name.replace(spec.strip, "").replace(/^./, (c) => c.toUpperCase());
      const rows = sets.map((x) => ({ name: short(x), value: x.points.find((p) => p.k === latest)?.value })).filter((r) => r.value !== undefined)
        .map((r) => ({ ...r, value: r.value / sc.div })).sort((a, b) => b.value - a.value);
      sub.textContent = `${spec.sub || sc.label}, ${lastPoint.label.replace("Mid-", "mid-")}`;
      const node = el("div", {});
      hbarChart(node, rows, pct ? 1 : digitsFor(maxAbs / sc.div) > 1 ? 1 : 0, pct ? "%" : "");
      finish(node, null, dataTable(sets.map((x) => ({ name: short(x), points: x.points.slice(-8) })), sc.div, pct ? 1 : digitsFor(maxAbs / sc.div)),
        ids.slice(0, MAX_SELECTED), spec.freq || "Annual", spec.mode || "level", isStale(spec.freq || "Annual", lastPoint) ? `Latest: ${lastPoint.label}` : null);
    } else if (spec.type === "profile") {
      const data = await prepared(spec.id, "Monthly", "ytd");
      if (!data || !data.points.length) throw new Error("empty");
      const years3 = [...new Set(data.points.map((p) => p.fy))].slice(-3);
      const maxAbs = Math.max(...data.points.filter((p) => years3.includes(p.fy)).map((p) => Math.abs(p.value))), sc = scaleOf(data.unit, maxAbs);
      const sets = years3.map((fy, i) => ({ name: fyLabel(fy), color: i === years3.length - 1 ? PALETTE[0] : CONTEXT[years3.length - 2 - i] || CONTEXT[1], thin: i !== years3.length - 1,
        points: data.points.filter((p) => p.fy === fy).map((p) => ({ k: p.mi, t: p.mi, label: `Mid-${FISCAL_MONTHS[p.mi]}`, value: p.value })) })).reverse();
      sub.textContent = `${sc.label}, cumulative from the start of each fiscal year`;
      const node = el("div", {}), last = data.points[data.points.length - 1];
      finish(node, legend(sets), dataTable(sets, sc.div, digitsFor(maxAbs / sc.div)), [spec.id], "Monthly", "ytd", isStale("Monthly", last) ? `Latest: ${last.label}` : null);
      lineChart(node, { series: sets, div: sc.div, zero: true, label: spec.title, xDomain: [0, 11], xTicks: FISCAL_MONTHS.map((m, i) => ({ t: i, label: m })), noArea: true,
        tipHead: (p) => `Fiscal year to ${p.label.replace("Mid-", "mid-")}`, tipValue: (v) => fmtValue(v, data.unit) });
    }
  } catch (e) {
    if (token !== store.token) return;
    put(body, el("div", { class: "empty", text: e.message === "empty" ? "This indicator is not available in the current data." : `Could not load this chart. ${e.message}` }));
  }
}

function rangeControl(section, rerender) {
  const years = store.range[section.key] ?? section.range;
  const options = [[5, "5 years"], [10, "10 years"], [20, "20 years"], [0, "All"]];
  return el("div", { class: "toolbar" }, el("label", { text: "Period shown" }),
    el("div", { class: "seg", role: "group", "aria-label": "Period shown" }, options.map(([n, text]) =>
      el("button", { type: "button", "aria-pressed": String(n === years), text, onclick: () => { store.range[section.key] = n; rerender(); } }))));
}

function renderSection(section) {
  const token = store.token, page = $("#page");
  const grid = el("div", { class: "grid" });
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: section.label }), el("p", { text: section.lead })),
    rangeControl(section, () => { store.token++; renderSection(section); })), grid,
    el("p", { class: "note", style: "margin-top:14px" }, "Every series behind these charts, and many more, can be compared and downloaded in the ",
      el("a", { href: `#/explorer?c=${encodeURIComponent(section.category)}`, text: `data explorer` }), "."));
  for (const spec of CHARTS[section.key]) {
    const parts = chartCard(spec);
    parts.body.append(el("div", { class: "empty", text: "Loading…" }));
    grid.append(parts.card);
    fillChart(spec, section, parts, token);
  }
}

// ------------------------------------------------------------------ overview
const BOARD = [
  ["Real sector", "real", [
    ["annual_real_gdp_growth_at_basic_prices", "Real GDP growth, fiscal year", "rate"],
    ["gdp_growth_yoy__aggregate", "Real GDP growth, latest quarter", "rate"],
    ["annual_nominal_gdp", "Nominal GDP", "stock"],
    ["annual_per_capita_gdp", "GDP per capita", "stock"]]],
  ["Prices", "prices", [
    ["monthly_cpi__overall_inflation", "Consumer price inflation", "rate"],
    ["monthly_cpi__food_and_beverages_inflation", "Food and beverages", "rate"],
    ["monthly_cpi__non_food_and_services_inflation", "Non-food and services", "rate"],
    ["monthly_wpi__overall_inflation", "Wholesale price inflation", "rate"]]],
  ["Monetary", "monetary", [
    ["monetary_M2", "Broad money (M2)", "stock"],
    ["monetary_private_credit", "Private sector credit", "stock"],
    ["monetary_bfi_deposits", "Deposits at banks and financial institutions", "stock"],
    ["cbs__reserve_money", "Reserve money", "stock"],
    ["qeb_rates__repo_rate", "Policy rate (repo)", "rate"],
    ["qeb_rates__interbank_rate", "Interbank rate", "rate"]]],
  ["Financial sector", "financial", [
    ["bank_rate__weighted_average_lending_rate", "Average lending rate", "rate"],
    ["bank_rate__weighted_average_deposit_rate", "Average deposit rate", "rate"],
    ["bank_ratio__credit_to_deposit_ratio", "Credit to deposit ratio", "rate"],
    ["bank_ratio__non_performing_loans_to_total_loans", "Non-performing loans", "rate"],
    ["qeb_nepse__index_quarterly", "NEPSE index", "stock"]]],
  ["Government finance", "fiscal", [
    ["gbo__revenue", "Revenue", "flow"],
    ["gbo__total_expenditure", "Expenditure", "flow"],
    ["gbo__deficit_surplus", "Budget balance", "flow"],
    ["qeb_debt__total_quarterly", "Government debt", "stock"],
    ["qeb_debt__total_share_of_gdp_quarterly", "Government debt, share of GDP", "rate"]]],
  ["External sector", "external", [
    ["bop_o_w_workers_remittances_credit", "Remittance inflows", "flow"],
    ["bop_goods_credit", "Goods exports", "flow"],
    ["bop_goods_debit", "Goods imports", "flow"],
    ["bop_current_account_net", "Current account balance", "flow"],
    ["dcs__foreign_assets", "Gross foreign assets, banking system", "stock"],
    ["qeb_reserves__total", "International reserves of NRB", "stock"],
    ["qeb_fx__usd_period_end", "Rupees per US dollar", "stock"]]],
];

function changeCell(value, unit, suffix) {
  const cell = el("td", { class: "change" });
  if (value === null || value === undefined) return cell;
  cell.append(el("span", { class: "chg" }, el("span", { class: "arrow " + (value >= 0 ? "up" : "down"), "aria-hidden": "true" }),
    `${value >= 0 ? "+" : "−"}${fmt(Math.abs(value), unit === "pp" ? 2 : 1)}${unit === "pp" ? " pp" : "%"}`), " ", el("small", { text: suffix }));
  return cell;
}

async function boardRow(id, name, kind) {
  const s = store.series.get(id);
  if (!s || !s.active) return null;
  const data = await prepared(id, s.frequency);
  const pts = data.points;
  if (!pts.length) return null;
  const last = pts[pts.length - 1], lag = LAG[s.frequency], byKey = new Map(pts.map((p) => [p.k, p.value]));
  const row = el("tr", { class: "row" });
  const link = el("td", { class: "name" }, el("a", { href: exploreHref([id], null, kind === "flow" ? "ytd" : null), text: name }));
  let value, period, change, spark;
  if (kind === "flow") {
    const cur = pts.filter((p) => p.fy === last.fy), prev = pts.filter((p) => p.fy === last.fy - 1 && p.mi <= last.mi);
    const total = cur.reduce((n, p) => n + p.value, 0), before = prev.length === cur.length ? prev.reduce((n, p) => n + p.value, 0) : null;
    value = fmtValue(total, s.unit);
    period = `${fyLabel(last.fy)}, ${cur.length === 12 ? "full year" : `first ${cur.length} months`}`;
    change = before !== null && before > 0 && total > 0 ? changeCell(100 * (total / before - 1), "pct", "on a year earlier")
      : el("td", { class: "change" }, before !== null ? el("small", { text: `${fmtValue(before, s.unit)} a year earlier` }) : null);
    spark = transform(pts, "flow", "Monthly", "roll", s.unit).points.slice(-48);
  } else {
    const prior = byKey.get(last.k - lag);
    value = fmtValue(last.value, s.unit);
    period = last.label;
    change = prior === undefined ? el("td", { class: "change" })
      : kind === "rate" ? changeCell(last.value - prior, "pp", "on a year earlier")
      : changeCell(prior > 0 ? 100 * (last.value / prior - 1) : null, "pct", "on a year earlier");
    spark = pts.slice(-(s.frequency === "Monthly" ? 60 : s.frequency === "Quarterly" ? 24 : 20));
  }
  row.append(link, el("td", { class: "value", text: value }),
    el("td", { class: "period" }, isStale(s.frequency, last) ? staleBadge(period) : period), change, el("td", { class: "spark" }, sparkline(spark)));
  return row;
}

function renderOverview() {
  const token = store.token, page = $("#page");
  const coverage = el("div", { class: "coverage" });
  const latest = {};
  for (const s of store.series.values()) if (s.active && (!latest[s.category] || s.end > latest[s.category])) latest[s.category] = s.end;
  const nice = (d) => (d ? `mid-${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}` : "");
  coverage.append(el("span", { text: "Latest monthly data:" }), ...["Prices", "Monetary", "Financial sector", "External", "Fiscal"].map((c) =>
    el("span", {}, el("b", { text: c === "Fiscal" ? "Government finance" : c }), ` to ${nice(latest[c])}`)));
  const tbody = el("tbody", {});
  const board = el("section", { class: "card board" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), el("th", { class: "num", text: "Latest" }),
    el("th", { class: "hide-sm", text: "Period" }), el("th", { text: "Change" }), el("th", { class: "hide-sm", text: "Recent trend" }))), tbody));
  for (const [title, key, rows] of BOARD) {
    tbody.append(el("tr", { class: "group" }, el("th", { colspan: "5", scope: "colgroup" }, title, el("a", { href: `#/${key}`, text: "See charts" }))));
    for (const [id, name, kind] of rows) {
      const holder = el("tr", { class: "row" }, el("td", { class: "name", text: name }), el("td", { colspan: "4", class: "period", text: "Loading…" }));
      tbody.append(holder);
      boardRow(id, name, kind).then((row) => {
        if (token !== store.token) return;
        if (row) holder.replaceWith(row); else holder.lastChild.textContent = "Not available in the current data";
      }).catch(() => { if (token === store.token) holder.lastChild.textContent = "Could not be loaded"; });
    }
  }
  const grid = el("div", { class: "grid" });
  const picks = [CHARTS.prices[0], CHARTS.monetary[0], CHARTS.real[1], CHARTS.financial[0]].map((spec) => ({ ...spec, wide: false, years: spec.last ? undefined : 10 }));
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Nepal's economy at a glance" }),
    el("p", { text: "The latest reading of each headline indicator, how it compares with a year earlier, and its recent path. Select an indicator to chart it." }))),
    coverage, board, el("h2", { class: "section-title", text: "Four charts to start with" }), grid);
  for (const spec of picks) {
    const parts = chartCard(spec);
    parts.body.append(el("div", { class: "empty", text: "Loading…" }));
    grid.append(parts.card);
    fillChart(spec, { key: "overview", range: 10 }, parts, token);
  }
}

// ------------------------------------------------------------------ data explorer
function searchSeries(q, cat, freq) {
  const terms = norm(q).split(" ").filter(Boolean);
  let list = [...store.series.values()].filter((s) => s.active && (!cat || s.category === cat) && (!freq || s.frequency === freq));
  if (terms.length) {
    list = list.filter((s) => terms.every((t) => s.search.includes(t)));
    const score = (s) => { const n = norm(s.name); return (n.startsWith(terms[0]) ? 0 : terms.every((t) => n.includes(t)) ? 1 : 2); };
    list.sort((a, b) => score(a) - score(b) || CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.order - b.order);
  } else {
    list.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.group.localeCompare(b.group) || a.order - b.order);
  }
  return list;
}

function coverageText(s) {
  const y = (d) => (d || "").slice(0, 4);
  return `${s.frequency}, ${y(s.start)}–${y(s.end)}`;
}

function setExplorerHash() {
  const x = store.explorer, parts = [];
  if (x.ids.length) parts.push("s=" + x.ids.join(","));
  if (x.freq !== "auto") parts.push("f=" + x.freq);
  if (x.mode !== "level") parts.push("t=" + x.mode);
  if (x.range !== 10) parts.push("r=" + x.range);
  const hash = "#/explorer" + (parts.length ? "?" + parts.join("&") : "");
  if (location.hash !== hash) history.replaceState(null, "", hash);
}

function renderExplorer(params) {
  const x = store.explorer, page = $("#page");
  if (params.has("s")) x.ids = params.get("s").split(",").filter((id) => store.series.has(id)).slice(0, MAX_SELECTED);
  if (params.has("f") && FREQ_RANK[params.get("f")] !== undefined) x.freq = params.get("f"); else if (params.has("s")) x.freq = "auto";
  if (params.has("t") && MODES[params.get("t")]) x.mode = params.get("t"); else if (params.has("s")) x.mode = "level";
  if (params.has("r")) x.range = +params.get("r") || 0;
  if (params.has("c")) { x.cat = CATEGORIES.includes(params.get("c")) ? params.get("c") : ""; x.q = ""; }

  const list = el("div", { class: "picker-list" });
  const search = el("input", { class: "input", type: "search", placeholder: `Search ${Math.floor(store.series.size / 100) * 100}+ indicators, e.g. inflation, remittances`, "aria-label": "Search indicators", value: x.q });
  const catSel = el("select", { "aria-label": "Sector" }, el("option", { value: "", text: "All sectors" }), CATEGORIES.map((c) => el("option", { value: c, text: c === "Fiscal" ? "Government finance" : c, selected: c === x.cat })));
  const freqSel = el("select", { "aria-label": "Frequency published" }, el("option", { value: "", text: "Any frequency" }), Object.keys(FREQ_RANK).map((f) => el("option", { value: f, text: f, selected: f === x.f })));
  const out = el("div", {});

  const pick = (s) => {
    const on = x.ids.includes(s.id);
    return el("button", { class: "pick", type: "button", "aria-pressed": String(on), onclick: () => toggle(s.id) },
      el("span", { class: "box", "aria-hidden": "true", text: on ? "✓" : "" }), el("span", {}, s.name, el("span", { class: "meta", text: `${coverageText(s)} (${scaleOf(s.unit, 0).label || s.unit})` })));
  };
  const drawList = () => {
    const found = searchSeries(x.q, x.cat, x.f);
    put(list);
    if (!found.length) { list.append(el("div", { class: "empty", text: "No indicator matches. Try a shorter word, or clear the sector filter." })); return; }
    if (x.q.trim()) { list.append(...found.slice(0, 80).map(pick)); if (found.length > 80) list.append(el("div", { class: "note", text: `${found.length - 80} more. Add a word to narrow the search.` })); return; }
    let cat = null, group = null, box = null;
    for (const s of found) {
      if (s.category !== cat) { cat = s.category; group = null; list.append(el("div", { class: "cat", text: cat === "Fiscal" ? "Government finance" : cat })); }
      if (s.group !== group) {
        group = s.group;
        const count = found.filter((z) => z.category === cat && z.group === group).length;
        box = el("details", { open: x.ids.some((id) => { const z = store.series.get(id); return z && z.category === cat && z.group === group; }) },
          el("summary", {}, el("span", { class: "g", text: group }), el("small", { text: String(count) })));
        list.append(box);
      }
      box.append(pick(s));
    }
  };
  const toggle = (id) => {
    if (x.ids.includes(id)) x.ids = x.ids.filter((z) => z !== id);
    else if (x.ids.length >= MAX_SELECTED) { flash(`Up to ${MAX_SELECTED} indicators can be compared at once. Remove one to add another.`); return; }
    else x.ids = [...x.ids, id];
    const open = new Set([...list.querySelectorAll("details[open] .g")].map((n) => n.textContent)), top = list.scrollTop;
    drawList();
    list.querySelectorAll("details").forEach((d) => { if (open.has(d.querySelector(".g").textContent)) d.open = true; });
    list.scrollTop = top;
    setExplorerHash();
    drawOut();
  };
  let flashNode = null;
  const flash = (text) => { flashNode = el("div", { class: "msg warn", role: "alert", text }); drawOut(); };

  const drawOut = async () => {
    const token = ++store.token;
    const chosen = x.ids.map((id) => store.series.get(id)).filter(Boolean);
    const notice = flashNode; flashNode = null;
    if (!chosen.length) {
      const starters = [["Inflation: consumer and wholesale prices", ["monthly_cpi__overall_inflation", "monthly_wpi__overall_inflation"]],
        ["Money and credit growth", ["monetary_M2_growth_yoy", "monetary_private_credit_growth_yoy"]],
        ["Remittances and goods imports, 12-month totals", ["bop_o_w_workers_remittances_credit", "bop_goods_debit"], "roll"],
        ["Lending rate and inflation", ["bank_rate__weighted_average_lending_rate", "monthly_cpi__overall_inflation"]]];
      put(out, notice, el("section", { class: "card" }, el("div", { class: "empty" }, el("p", { text: "Choose indicators from the list to chart them together, change their frequency, and download the numbers." }),
        el("p", { style: "margin-top:14px", text: "Or start from one of these:" }),
        el("div", { class: "row-gap", style: "justify-content:center;margin-top:10px" }, starters.map(([text, ids, mode]) => el("a", { class: "btn", href: exploreHref(ids, null, mode), text }))))));
      return;
    }
    // Frequency: the coarsest published frequency among the selection is the finest one all can share.
    const coarsest = chosen.reduce((m, s) => Math.max(m, FREQ_RANK[s.frequency]), 0);
    const allowed = Object.keys(FREQ_RANK).filter((f) => FREQ_RANK[f] >= coarsest);
    const freq = x.freq !== "auto" && allowed.includes(x.freq) ? x.freq : allowed[0];
    const anyFlow = chosen.some((s) => s.natureNow === "flow" || s.natureNow === "cumulative");
    const modes = Object.keys(MODES).filter((m) => (m !== "roll" && m !== "ytd") || (anyFlow && freq !== "Annual"));
    const mode = modes.includes(x.mode) ? x.mode : "level";
    const freqSelect = el("select", { id: "exFreq", onchange: (e) => { x.freq = e.target.value; setExplorerHash(); drawOut(); } }, allowed.map((f) => el("option", { value: f, text: f === "Annual" ? "Annual (fiscal year)" : f, selected: f === freq })));
    const modeSelect = el("select", { id: "exMode", onchange: (e) => { x.mode = e.target.value; setExplorerHash(); drawOut(); } }, modes.map((m) => el("option", { value: m, text: m === "roll" && freq === "Quarterly" ? "Four-quarter total" : MODES[m], selected: m === mode })));
    const ranges = [[5, "5 years"], [10, "10 years"], [20, "20 years"], [0, "All"]];
    const csvBtn = el("button", { class: "btn", type: "button", text: "Download CSV", disabled: true });
    const linkBtn = el("button", { class: "btn", type: "button", text: "Copy link", onclick: () => {
      navigator.clipboard?.writeText(location.href).then(() => { linkBtn.textContent = "Link copied"; setTimeout(() => { linkBtn.textContent = "Copy link"; }, 1800); }, () => { linkBtn.textContent = "Copy the address bar"; });
    } });
    const chips = el("div", { class: "chips" }, chosen.map((s, i) => el("span", { class: "chip" }, el("i", { class: "key", style: `border-color:${PALETTE[x.ids.indexOf(s.id) % PALETTE.length]}` }),
      el("span", { class: "nm", text: s.name }), el("button", { type: "button", "aria-label": `Remove ${s.name}`, text: "×", onclick: () => toggle(s.id) }))),
      chosen.length > 1 ? el("button", { class: "btn quiet", type: "button", text: "Clear all", onclick: () => { x.ids = []; drawList(); setExplorerHash(); drawOut(); } }) : null);
    const controls = el("div", { class: "controls" },
      el("div", { class: "field" }, el("label", { for: "exFreq", text: "Frequency" }), freqSelect),
      el("div", { class: "field" }, el("label", { for: "exMode", text: "Show" }), modeSelect),
      el("div", { class: "field" }, el("label", { text: "Period shown" }), el("div", { class: "seg", role: "group", "aria-label": "Period shown" }, ranges.map(([n, text]) =>
        el("button", { type: "button", "aria-pressed": String(n === x.range), text, onclick: () => { x.range = n; setExplorerHash(); drawOut(); } })))),
      el("div", { class: "spacer" }), linkBtn, csvBtn);
    const panels = el("div", {}, el("div", { class: "empty", text: "Loading…" }));
    const card = el("section", { class: "card" }, chips, controls, panels);
    const tableCard = el("section", { class: "card", style: "margin-top:16px" });
    const details = el("section", { class: "card", style: "margin-top:16px" });
    put(out, notice, card, tableCard, details);

    let sets;
    try {
      sets = await Promise.all(chosen.map((s) => prepared(s.id, freq, mode, x.range)));
    } catch (e) {
      if (token === store.token) put(panels, el("div", { class: "msg error", text: `The observations could not be loaded. ${e.message}` }));
      return;
    }
    if (token !== store.token) return;
    sets = withinRange(sets.map((d) => ({ ...d, name: d.s.name, color: PALETTE[x.ids.indexOf(d.s.id) % PALETTE.length] })), x.range);
    const empty = sets.filter((d) => !d.points.length), shown = sets.filter((d) => d.points.length);
    put(panels);
    if (mode === "yoy" && shown.some((d) => d.unit === "pct") && shown.some((d) => d.unit === "pp"))
      panels.append(el("div", { class: "msg info", text: "Rates and ratios are shown as a change in percentage points; amounts and indices as a percent change. They are charted separately." }));
    if (empty.length) panels.append(el("div", { class: "msg warn", text: `No complete ${freq.toLowerCase()} periods in this view for: ${empty.map((d) => d.name).join("; ")}.` }));
    // One chart per unit: series in different units never share a y-axis.
    const byUnit = new Map();
    for (const d of shown) { if (!byUnit.has(d.unit)) byUnit.set(d.unit, []); byUnit.get(d.unit).push(d); }
    const t0 = Math.min(...shown.flatMap((d) => d.points.map((p) => p.t))), t1 = Math.max(...shown.flatMap((d) => d.points.map((p) => p.t)));
    const scales = new Map();
    for (const [unit, group] of byUnit) {
      const maxAbs = Math.max(...group.flatMap((d) => d.points.map((p) => Math.abs(p.value))));
      const sc = UNIT_TEXT[unit] ? { div: 1, label: UNIT_TEXT[unit] } : scaleOf(unit, maxAbs);
      scales.set(unit, { ...sc, digits: Math.max(1, digitsFor(maxAbs / sc.div)) });
      const node = el("div", {});
      panels.append(el("div", { class: "panel-unit", text: sc.label + (mode === "roll" ? `, ${freq === "Quarterly" ? "four-quarter" : "12-month"} total` : mode === "ytd" ? ", fiscal year to date" : "") }), legend(group), node);
      lineChart(node, { series: group, div: sc.div, height: byUnit.size > 1 ? 220 : 320, xDomain: shown.length ? [t0, t1] : null, label: group.map((d) => d.name).join(", "),
        suffix: unit === "Percent" || unit === "pct" ? "%" : unit === "pp" ? " pp" : "", tipDigits: 2,
        tipValue: MONEY_UNITS.includes(unit) ? (v) => fmtValue(v, unit) : null });
    }
    // Table: one column per series, in the units of its chart.
    const periods = new Map();
    shown.forEach((d, i) => d.points.forEach((p) => { if (!periods.has(p.k)) periods.set(p.k, { t: p.t, label: p.label, vals: [] }); periods.get(p.k).vals[i] = p.value; }));
    const rows = [...periods.values()].sort((a, b) => b.t - a.t);
    if (shown.length) {
      const head = shown.map((d) => `${d.name} (${scales.get(d.unit).label})`);
      const build = (n) => el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Period" }), head.map((h) => el("th", { class: "num", text: h })))),
        el("tbody", {}, rows.slice(0, n).map((r) => el("tr", {}, el("td", { text: r.label }), shown.map((d, i) => el("td", { class: "num", text: r.vals[i] === undefined ? "" : fmt(r.vals[i] / scales.get(d.unit).div, scales.get(d.unit).digits) }))))));
      const wrap = el("div", { class: "table-wrap", tabindex: "0", style: "max-height:420px" }, build(120));
      put(tableCard, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Observations" }), el("div", { class: "sub", text: `${rows.length} ${freq.toLowerCase()} periods, newest first` }))), wrap,
        rows.length > 120 ? el("button", { class: "btn quiet", type: "button", style: "margin-top:8px", text: `Show all ${rows.length} periods`, onclick: (e) => { put(wrap, build(rows.length)); e.target.remove(); } }) : null);
      csvBtn.disabled = false;
      csvBtn.onclick = () => {
        const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = [["period", ...shown.map((d) => `${d.name} [${scales.get(d.unit).div === 1 ? scales.get(d.unit).label : UNIT_TEXT[d.unit] || d.s.unit}]`)].map(q).join(",")];
        for (const r of [...rows].reverse()) lines.push([q(r.label), ...shown.map((_, i) => (r.vals[i] === undefined ? "" : String(+r.vals[i].toPrecision(12))))].join(","));
        lines.push("", q(`Source: Nepal Rastra Bank. ${freq} data; ${MODES[mode].toLowerCase()}. Downloaded from the Nepal Macroeconomic Dashboard.`));
        lines.push(...shown.map((d) => q(`${d.name}: series ${d.s.id}; published ${d.s.frequency.toLowerCase()} in ${d.s.unit}; source file ${d.s.source}.`)));
        const a = el("a", { href: URL.createObjectURL(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" })), download: "nepal-macro-data.csv" });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      };
    } else put(tableCard, el("div", { class: "empty", text: "Nothing to tabulate for this selection." }));
    const how = { flow: "a flow, summed over longer periods", stock: "an end-of-period level", rate: "a rate or ratio, averaged over longer periods", index: "an index, averaged over longer periods" };
    put(details, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "About these indicators" }))),
      el("dl", { class: "details" }, chosen.flatMap((s) => [
        el("dt", {}, el("i", { class: "key", style: `border-color:${PALETTE[x.ids.indexOf(s.id) % PALETTE.length]}` }), s.name),
        el("dd", { text: `${s.category === "Fiscal" ? "Government finance" : s.category}, ${s.group}. Published ${s.frequency.toLowerCase()} in ${s.unit}, ${(s.start || "").slice(0, 7)} to ${(s.end || "").slice(0, 7)}; treated as ${how[s.natureNow === "cumulative" ? "flow" : s.natureNow]}. Source file: ${s.source}.` }),
        s.description ? el("dd", { text: s.description }) : null,
        s.note ? el("dd", { text: s.note }) : null,
      ])));
  };

  search.addEventListener("input", () => { x.q = search.value; drawList(); });
  catSel.addEventListener("change", () => { x.cat = catSel.value; drawList(); });
  freqSel.addEventListener("change", () => { x.f = freqSel.value; drawList(); });
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Data explorer" }),
    el("p", { text: "Compare any indicators on a common frequency, switch between levels and changes, and download the result." }))),
    el("div", { class: "explorer" }, el("aside", { class: "card picker", "aria-label": "Indicators" }, el("h3", { text: "Indicators" }), search, el("div", { class: "filters" }, catSel, freqSel), list), out));
  drawList();
  drawOut();
}

// ------------------------------------------------------------------ administrator page
function renderAdmin() {
  const page = $("#page"), token = store.token;
  const msg = el("div", { role: "status" });
  const say = (text, kind) => { msg.className = "msg " + kind; msg.textContent = text; };
  const body = el("div", {});
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Administrator" }),
    el("p", { text: "Rename indicators, add definitions and search words, flag an indicator for review, or hide it from the public pages. Changes are stored in the database and are kept when NRB data is refreshed." }))), msg, body);

  const signIn = () => {
    const email = el("input", { class: "input", type: "email", placeholder: "Email", autocomplete: "username", "aria-label": "Email" });
    const password = el("input", { class: "input", type: "password", placeholder: "Password", autocomplete: "current-password", "aria-label": "Password" });
    const form = el("form", { class: "card row-gap" }, email, password, el("button", { class: "btn primary", type: "submit", text: "Sign in" }),
      el("p", { class: "note", style: "flex-basis:100%;margin:0", text: "Use a database account whose profile role is admin." }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const session = await fetchJSON(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.value, password: password.value }) });
        store.session = session;
        const profile = await rest(`/rest/v1/profiles?id=eq.${encodeURIComponent(session.user.id)}&select=role`);
        if (!profile?.length || profile[0].role !== "admin") { store.session = null; throw new Error("This account does not have the admin role."); }
        await loadLive();
        for (const s of store.series.values()) applyOverlay(s, store.live.rows.get(s.id));
        say("Signed in as administrator.", "ok");
        renderNav("admin");
        workspace();
      } catch (err) {
        store.session = null;
        let why = String(err.message).replace(/^HTTP \d+: /, "");
        try { const j = JSON.parse(why); why = j.error_description || j.msg || j.message || why; } catch (e) { /* not JSON */ }
        say(`Sign-in failed. ${why.slice(0, 200)}`, "error");
      }
    });
    put(body, form);
    if (!store.live.reachable) say("The database cannot be reached right now, so signing in will not work.", "warn");
  };

  const workspace = () => {
    let chosen = null;
    const rows = () => [...store.live.rows.values()];
    const find = el("input", { class: "input", type: "search", placeholder: "Find an indicator", style: "width:100%", "aria-label": "Find an indicator" });
    const only = el("select", { "aria-label": "Filter" }, [["", "All indicators"], ["review", "Flagged for review"], ["hidden", "Hidden"]].map(([v, t]) => el("option", { value: v, text: t })));
    const listBox = el("div", { class: "admin-list" });
    const f = { name: el("input", { class: "input" }), desc: el("textarea", { rows: "4" }), terms: el("input", { class: "input" }), note: el("input", { class: "input" }),
      review: el("select", {}, el("option", { value: "approved", text: "Approved" }), el("option", { value: "needs_review", text: "Flag for review" })),
      nature: el("select", {}, [["auto", "Automatic"], ["monthly", "Flow"], ["cumulative", "Cumulative within fiscal year"], ["stock", "Stock, end of period"]].map(([v, t]) => el("option", { value: v, text: t }))),
      type: el("select", {}, el("option", { value: "numerical", text: "Amount or rate" }), el("option", { value: "index", text: "Index" })) };
    const hide = el("button", { class: "btn danger", type: "button", text: "Hide from public pages" });
    const restore = el("button", { class: "btn", type: "button", text: "Show on public pages" });
    const source = el("p", { class: "note" });
    const label = (text, input, hint) => el("div", { class: "field" }, el("label", { text }), input, hint ? el("div", { class: "note", style: "margin-top:3px", text: hint }) : null);
    const form = el("form", { class: "card form" }, label("Name shown to the public", f.name, "The source identifier never changes."), source, label("Definition", f.desc),
      el("div", { class: "two" }, label("Review status", f.review), label("Review note", f.note)),
      el("div", { class: "two" }, label("Data nature", f.nature, "Automatic uses the pipeline's classification."), label("Value type", f.type)),
      label("Extra search words", f.terms), el("div", { class: "row-gap" }, el("button", { class: "btn primary", type: "submit", text: "Save changes" }), hide, restore,
        el("button", { class: "btn", type: "button", text: "Sign out", onclick: () => { store.session = null; say("Signed out.", "info"); renderNav("admin"); signIn(); } })));
    const drawList = () => {
      const q = norm(find.value);
      const list = rows().filter((r) => (!q || norm(`${r.display_name} ${r.indicator} ${r.id}`).includes(q)) && (only.value === "review" ? r.review_status === "needs_review" : only.value === "hidden" ? r.is_active === false : true));
      put(listBox, ...list.slice(0, 400).map((r) => el("button", { class: "admin-item", type: "button", "aria-pressed": String(chosen?.id === r.id), onclick: () => edit(r.id) },
        (r.display_name || "").trim() || r.indicator, r.review_status === "needs_review" ? el("span", { class: "flag", text: "Review" }) : null, r.is_active === false ? el("span", { class: "flag", text: "Hidden" }) : null,
        el("small", { text: `${r.frequency}, ${r.unit}` }))), list.length > 400 ? el("div", { class: "note", style: "padding:8px 10px", text: `${list.length - 400} more. Type to narrow the list.` }) : "");
    };
    const edit = (id) => {
      chosen = store.live.rows.get(id);
      f.name.value = (chosen.display_name || "").trim() || chosen.indicator || ""; f.desc.value = chosen.description || ""; f.terms.value = chosen.search_terms || "";
      f.note.value = chosen.review_note || ""; f.review.value = chosen.review_status || "approved"; f.nature.value = chosen.data_nature || "auto"; f.type.value = chosen.variable_type || "numerical";
      source.textContent = `Source label: ${chosen.indicator}. Identifier: ${chosen.id}.`;
      hide.hidden = chosen.is_active === false; restore.hidden = chosen.is_active !== false;
      form.hidden = false;
      drawList();
    };
    const patch = async (changes, done) => {
      if (!chosen) return;
      try {
        await rest(`/rest/v1/macro_series?id=eq.${encodeURIComponent(chosen.id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...changes, metadata_updated_at: new Date().toISOString() }) });
        Object.assign(chosen, changes);
        const s = store.series.get(chosen.id);
        if (s) applyOverlay(s, chosen);
        say(done, "ok"); edit(chosen.id);
      } catch (err) { say(`The change was not saved. ${String(err.message).slice(0, 220)}`, "error"); }
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!f.name.value.trim()) { say("The name cannot be blank.", "error"); return; }
      patch({ display_name: f.name.value.trim(), description: f.desc.value.trim(), search_terms: f.terms.value.trim(), review_status: f.review.value, review_note: f.note.value.trim(),
        data_nature: f.nature.value, variable_type: f.type.value }, "Changes saved.");
    });
    hide.addEventListener("click", () => { if (confirm("Hide this indicator from the public pages? Its observations are kept and it can be shown again.")) patch({ is_active: false }, "The indicator is now hidden from the public pages."); });
    restore.addEventListener("click", () => patch({ is_active: true }, "The indicator is shown on the public pages again."));
    find.addEventListener("input", drawList);
    only.addEventListener("change", drawList);
    form.hidden = true;
    put(body, el("div", { class: "admin-grid" }, el("div", { class: "card" }, find, el("div", { style: "margin-top:8px" }, only), listBox), form));
    drawList();
  };
  if (token !== store.token) return;
  store.session ? workspace() : signIn();
}

// ------------------------------------------------------------------ frame and routing
function renderNav(current) {
  put($("#nav"), ...SECTIONS.flatMap((s) => [s.gap ? el("div", { class: "nav-gap" }) : null,
    el("a", { href: `#/${s.key}`, "aria-current": s.key === current ? "page" : null, text: s.label })]).filter(Boolean));
  $("#adminLink").textContent = store.session ? "Administrator" : "Administrator sign in";
}

function renderFoot() {
  const m = store.meta.methodology || {};
  put($("#foot"), 
    el("p", {}, "Source: Nepal Rastra Bank, ", el("a", { href: "https://www.nrb.org.np/database-on-nepalese-economy/", rel: "noopener", text: "Database on the Nepalese Economy" }),
      ", Banking and Financial Statistics and the Quarterly Economic Bulletin. The fiscal year runs from mid-July to mid-July; monthly observations are dated at the middle of the Gregorian month in which the Nepali month ends."),
    el("p", { text: [m.fiscal_and_bop, m.prices].filter(Boolean).join(" ") }),
    el("p", { text: "When data are converted to a lower frequency, flows are summed, stocks take the end-of-period value, and rates and indices are averaged; only complete periods are shown. Figures are reproduced for analysis and are not official statistics of this site." }));
}

function route() {
  store.token++;
  tip.hide();
  const [path, query] = (location.hash.replace(/^#\/?/, "") || "overview").split("?");
  const params = new URLSearchParams(query || "");
  const section = SECTIONS.find((s) => s.key === path);
  renderNav(section ? section.key : path === "admin" ? "admin" : "overview");
  document.title = `${section && section.key !== "overview" ? section.label + " | " : ""}Nepal Macroeconomic Dashboard`;
  if (path === "admin") renderAdmin();
  else if (path === "explorer") renderExplorer(params);
  else if (section && CHARTS[section.key]) renderSection(section);
  else renderOverview();
  if (path !== "explorer" || !params.has("s")) window.scrollTo(0, 0);
}

async function start() {
  renderNav((location.hash.replace(/^#\/?/, "") || "overview").split("?")[0]);
  put($("#page"), el("div", { class: "empty", text: "Loading indicators…" }));
  try {
    await loadCatalog();
  } catch (e) {
    put($("#page"), el("div", { class: "card" }, el("div", { class: "msg error", text: e.message }),
      el("button", { class: "btn", type: "button", text: "Try again", onclick: () => location.reload() })));
    $("#status").textContent = "Data could not be loaded.";
    return;
  }
  showStatus();
  renderFoot();
  window.addEventListener("hashchange", route);
  route();
}

start();
})();
