/* Nepal Economic Observatory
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
const PAGES_URL = "../data/nrb/pages/";           // one file per page with the figures it shows when it opens (scripts/build_page_bundles.py)
const PAGE_FILES = new Set(["overview", "real", "prices", "monetary", "financial", "fiscal", "external"]);
const SNAPSHOT_URL = "../data/nrb/macro_database.json";
const CURRENT_MARKERS = ["monthly_cpi__overall_inflation", "gbo__revenue", "dcs__broad_money_m2", "qeb_fx__usd_period_end"];
// Chart series in fixed order, six at most: Observatory Blue, Terracotta, Teal, Plum, Sky, Umber. Red is never a series: it means negative.
const PALETTE = ["#1450b8", "#c8102e", "#0a8f84", "#a67c00", "#8a4f8f", "#4f93dd"];   // Nepal blue a step lighter, crimson, teal, gold, purple, sky: checked for colour-blind readers on white
const CONTEXT = ["#959bac", "#b3bdd0"];
const MAX_SELECTED = 6;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FISCAL_MONTHS = ["Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul"];
const FREQ_RANK = { Monthly: 0, Quarterly: 1, Annual: 2 };
const LAG = { Monthly: 12, Quarterly: 4, Annual: 1 };
const CATEGORIES = ["Real sector", "Prices", "Monetary", "Financial sector", "Fiscal", "External"];
const MONEY_UNITS = ["NPR million", "NPR billion", "Number", "USD", "Million", "USD million", "NPR per USD"];

const SECTIONS = [
  { key: "overview", label: "Nepal today" },
  { key: "explorer", label: "Data explorer" },
  { key: "daily", label: "Daily data" },
  { key: "publications", label: "Publications" },
  { key: "articles", label: "Journal articles", group: "research" },
  { key: "thinktanks", label: "Think tanks", group: "research", find: "think tank research institute policy institute IIDS SAWTEE NEF Samriddhi NIPoRe NDRI PRI ICIMOD" },
  { key: "commentary", label: "Blogs elsewhere", group: "research", find: "blogs blog posts bloggers commentary elsewhere" },
  { key: "microdata", label: "Microdata", group: "research", find: "microdata survey data census NLSS living standards labour force DHS household data price how to get" },
  { key: "releases", label: "Data releases" },
  { key: "news", label: "News" },
  { key: "real", label: "Real sector", sep: true, category: "Real sector", range: 20,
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
    lead: "Balance of payments, trade by partner, remittances, reserves, the exchange rate, tourism and labour migration." },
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
  if (unit === "Months") return `${fmt(v, 1)} months`;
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
  live: { reachable: false, current: false, pending: false, rows: new Map(), generated: null },
  liveTask: null,           // settles when the database has answered, or failed to
  packs: [],                // page files that have arrived
  packTasks: new Map(),     // page -> Promise<boolean>
  packDone: new Set(),      // pages whose file has been tried
  fromPack: new Set(),      // indicators whose figures were taken from a page file
  begun: false,
  obs: new Map(),           // id -> Promise<observations>
  snapshot: null,
  session: null,
  role: null,               // "admin" or "contributor" once signed in on the Administrator page
  tools: false,             // whether the administrator tables and functions are installed in the database
  adminTab: "",
  public: null,             // the site notice and the credited contributors
  display: { new_days: 7, new_days_articles: 7 },      // how long things are marked "New"; see readDisplay
  fellBack: false,
  range: {},                // section key -> years shown
  releases: null,
  daily: null,              // summary of the daily figures
  explorer: { ids: [], freq: "auto", range: 10, from: null, to: null, panels: {}, shown: [], view: "data", pivot: false, q: "", cat: "", f: "" },
  token: 0,
};

/** A download that index.html started while this script was still loading (window.__early), handed over once. */
function takeEarly(url) {
  const early = window.__early;
  if (!early || !early[url]) return null;
  const promise = early[url];
  delete early[url];
  return promise;
}

async function fetchJSON(url, options = {}, timeout = 20000) {
  const early = !options.method && takeEarly(url);
  if (early) {
    try { return await Promise.race([early, new Promise((_, late) => setTimeout(() => late(new Error("slow")), timeout))]); }
    catch (e) { /* ask again in the ordinary way */ }
  }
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
function limited(task) {            // at most twelve database requests at a time
  return new Promise((resolve, reject) => {
    const run = () => { active++; task().then(resolve, reject).finally(() => { active--; if (waiting.length) waiting.shift()(); }); };
    active < 12 ? run() : waiting.push(run);
  });
}

function rest(path, options = {}) {
  const headers = { apikey: KEY, Accept: "application/json", Authorization: `Bearer ${store.session?.access_token || KEY}`, ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (store.session && window.__early) window.__early = null;      // downloads started before sign-in are not used after it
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
  const select = window.__seriesSelect || "id,indicator,display_name,description,frequency,unit,source,note,observation_count,start_date,end_date,data_nature,variable_type,search_terms,review_status,review_note,is_active";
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

const sameMoment = (a, b) => !!a && !!b && Date.parse(a) === Date.parse(b);
const isLive = () => (store.live.current || store.live.pending) && !store.fellBack;

/**
 * Page files. The home page and the sector pages show 40 to 90 indicators when they open; their figures come in one
 * file from this site instead of one database request each. A file is used only while its stamp matches the catalog and,
 * once the database has answered, the database; otherwise the figures are read from the database as before.
 */
function loadPack(page) {
  if (!PAGE_FILES.has(page)) return Promise.resolve(false);
  if (!store.packTasks.has(page)) {
    store.packTasks.set(page, fetchJSON(`${PAGES_URL}${page}.json`, { cache: "no-cache" }, 20000).then((pack) => {
      store.packDone.add(page);
      if (!pack || !pack.series) return false;
      store.packs.push(pack);
      return true;
    }).catch(() => { store.packDone.add(page); return false; }));
  }
  return store.packTasks.get(page);
}
const packUsable = (pack) => sameMoment(pack.generated_utc, store.meta.generated_utc)
  && !(store.live.current && store.live.generated && !sameMoment(store.live.generated, pack.generated_utc));
function packed(id) {
  for (const pack of store.packs) if (pack.series[id] && packUsable(pack)) return pack.series[id];
  return null;
}
const pageOf = (path) => PAGE_FILES.has(path) ? path : path === "admin" || SECTIONS.some((x) => x.key === path) ? null : "overview";

/** What a page shows of the indicator list; when the database's answer changes none of it, the page is not drawn again. */
const listSignature = () => { let text = ""; for (const x of store.series.values()) text += `${x.name}|${x.active}|${x.natureNow}|${x.start}|${x.end}|${x.count}|${x.description}|${x.review}\n`; return text; };
function overlayAll() {
  for (const s of store.series.values()) {
    applyOverlay(s, store.live.rows.get(s.id));
    if (s.inLive && s.live.end_date) { s.end = String(s.live.end_date).slice(0, 10); s.start = String(s.live.start_date || s.start).slice(0, 10); s.count = s.live.observation_count || s.count; }
  }
}
/** The database answered after a page was already drawn from the files of this site. */
function applyLive() {
  const before = listSignature(), wasLive = isLive();
  store.live.pending = false;
  overlayAll();
  const stale = store.packs.some((pack) => !packUsable(pack));
  if (stale) { for (const id of store.fromPack) store.obs.delete(id); store.fromPack.clear(); }      // the database is newer: read from it
  showStatus();
  renderFoot();
  if (store.begun && (stale || wasLive !== isLive() || before !== listSignature() || currentPath() === "admin")) redraw();
}

async function loadCatalog(page) {
  let answered = false;
  const liveTask = store.liveTask = loadLive().catch(() => { store.live.reachable = false; }).then(() => { answered = true; });
  let stat = null;
  try { stat = await fetchJSON(CATALOG_URL, { cache: "no-cache" }); } catch (e) { /* fall through */ }
  if (!stat) { try { stat = await snapshot(); } catch (e) { /* fall through */ } }
  store.meta = stat || {};
  // A page whose figures arrive in one file is drawn without waiting for the database.
  let quick = false;
  if (stat && page && !answered) {
    await Promise.race([loadPack(page), liveTask]);
    quick = !answered && store.packs.some((pack) => pack.page === page && packUsable(pack));
  }
  if (quick) store.live.pending = true;
  else await liveTask;
  if (!stat && !store.live.reachable) throw new Error("Neither the database nor the data files in this site could be loaded. Check the connection and reload.");
  const entries = stat ? stat.catalog : [...store.live.rows.values()].map((r, i) => ({ id: r.id, indicator: r.indicator, frequency: r.frequency,
    unit: r.unit, ...classify(r.id, r.unit), group: "All indicators", order: i, observations: r.observation_count, start: r.start_date, end: r.end_date,
    source: r.source, note: r.note }));
  if (!stat) store.live.current = true;
  for (const c of entries) {
    store.series.set(c.id, { id: c.id, label: c.indicator, unit: c.unit, frequency: c.frequency, category: c.category, group: c.group, nature: c.nature,
      order: c.order, count: c.observations, start: c.start, end: c.end, source: c.source, note: c.note });
  }
  overlayAll();
  if (quick) liveTask.then(applyLive);
}

function getObs(id) {
  if (!store.obs.has(id)) store.obs.set(id, loadObs(id));
  return store.obs.get(id);
}

async function loadObs(id) {
  const cols = packed(id);
  if (cols) {
    store.fromPack.add(id);
    return cols.d.map((date, i) => ({ date, period: cols.p[i] || "", fy: cols.f[i] || "", value: Number(cols.v[i]) })).filter((o) => Number.isFinite(o.value));
  }
  if (store.live.pending) await store.liveTask;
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

/** '30 Dec 2026, 07:21' in Nepal time (UTC+5:45), for "refreshed" stamps. */
function nepalStamp(iso) {
  const t = new Date(iso);
  if (isNaN(t)) return "";
  const d = new Date(t.getTime() + 345 * 60000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} Nepal time`;
}
function showStatus() {
  const host = $("#status");
  put(host);
  const when = nepalStamp;
  const live = isLive();
  const stamp = when(live ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc);
  const reason = live ? "" : store.live.reachable && !store.live.current ? "The database has not been republished by the current pipeline yet."
    : store.fellBack ? "Some database requests failed." : "The database could not be reached.";
  host.append(el("span", { class: "dot" + (live ? "" : " snap"), "aria-hidden": "true" }), el("b", { text: live ? "Live database" : "Repository snapshot" }),
    stamp ? `, refreshed ${stamp}` : "", reason ? el("small", { text: reason }) : "");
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
  pop: "Change from the previous period",
  roll: "12-month total",
  ytd: "Fiscal year to date",
  ma: "12-month average",
  gdp: "Percent of GDP",
  index: "Index, first period = 100",
};
const GDP_ID = "annual_nominal_gdp";

/** Nominal GDP by fiscal year, in NPR million, for ratios to GDP. */
let gdpTask = null;
function gdpByYear() {
  if (!gdpTask) gdpTask = (async () => {
    const g = store.series.get(GDP_ID);
    if (!g) return null;
    const pts = toPoints(g, await getObs(GDP_ID)), f = g.unit === "NPR billion" ? 1000 : 1;
    return pts.length ? { map: new Map(pts.map((p) => [p.fy, p.value * f])), last: pts[pts.length - 1].fy } : null;
  })();
  return gdpTask;
}

/** Apply a transformation; returns the points and the unit they are now in. */
function transform(points, nature, freq, mode, unit, gdp) {
  const lag = LAG[freq], diff = nature === "rate" && unit !== "NPR per USD";
  if (mode === "yoy" || mode === "pop") {
    const back = mode === "yoy" ? lag : 1;
    const byKey = new Map(points.map((p) => [p.k, p.value]));
    const out = [];
    for (const p of points) {
      const prior = byKey.get(p.k - back);
      if (prior === undefined) continue;
      if (diff) out.push({ ...p, value: p.value - prior });
      else if (prior > 0) out.push({ ...p, value: 100 * (p.value / prior - 1) });
    }
    return { points: out, unit: (diff ? "pp" : "pct") + (mode === "pop" ? "p" : "") };
  }
  if (((mode === "roll" && nature === "flow") || mode === "ma") && freq !== "Annual") {
    const out = [];
    for (let i = lag - 1; i < points.length; i++) {
      if (points[i].k - points[i - lag + 1].k !== lag - 1) continue;
      let sum = 0;
      for (let j = i - lag + 1; j <= i; j++) sum += points[j].value;
      out.push({ ...points[i], value: mode === "ma" ? sum / lag : sum });
    }
    return { points: out, unit };
  }
  if (mode === "ytd" && nature === "flow" && freq !== "Annual") {
    let run = 0, fy = null;
    return { points: points.map((p) => { run = p.fy === fy ? run + p.value : p.value; fy = p.fy; return { ...p, value: run }; }), unit };
  }
  if (mode === "gdp") {
    // Stocks: the level over GDP of the fiscal year it falls in. Flows below annual frequency: the latest
    // twelve months (four quarters) over that GDP. Periods after the last GDP estimate use that estimate.
    if (!gdp || !/^NPR (million|billion)$/.test(unit)) return { points: [], unit: "gdp" };
    const f = unit === "NPR billion" ? 1000 : 1;
    const src = nature === "flow" && freq !== "Annual" ? transform(points, nature, freq, "roll", unit).points : points;
    const out = [];
    for (const p of src) {
      const base = gdp.map.get(Math.min(p.fy, gdp.last));
      if (base > 0) out.push({ ...p, value: 100 * p.value * f / base });
    }
    return { points: out, unit: "gdp" };
  }
  if (mode === "index") {
    const base = points.find((p) => p.value > 0)?.value;
    return { points: base ? points.map((p) => ({ ...p, value: 100 * p.value / base })) : [], unit: "idx" };
  }
  return { points, unit };
}

const UNIT_TEXT = { pct: "% change from a year earlier", pp: "Percentage points, change from a year earlier", pctp: "% change from the previous period",
  ppp: "Percentage points, change from the previous period", idx: "Index, first period shown = 100", gdp: "Percent of GDP" };
const suffixOf = (unit) => (["Percent", "pct", "pctp", "gdp"].includes(unit) ? "%" : unit === "pp" || unit === "ppp" ? " pp" : "");

/** Fetch a series and bring it to the requested frequency and transformation. */
async function prepared(id, freq, mode = "level", years = 0, win = null) {
  const s = store.series.get(id);
  if (!s) return null;
  const obs = await getObs(id);
  let nature = s.natureNow, points = toPoints(s, obs);
  if (nature === "cumulative") { points = decumulate(points); nature = "flow"; }
  const target = freq && freq !== "auto" ? freq : s.frequency;
  points = aggregate(points, nature, s.frequency, target);
  if (mode === "index" && points.length) {
    if (win) points = points.filter((p) => (!win.from || p.t >= win.from) && (!win.to || p.t < win.to + 1));
    else if (years) { const end = points[points.length - 1].t; points = points.filter((p) => p.t >= end - years - 1e-6); }
  }
  const gdp = mode === "gdp" ? await gdpByYear() : null;
  const result = transform(points, nature, target, mode, s.unit, gdp);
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
  return el("span", { class: "stale", title: "The published source has not been extended beyond this period." }, icon, text);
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
      const gap = x.solid ? Infinity : x.gap ?? (steps[Math.floor(steps.length / 2)] || 1) * 1.6;   // solid: join the points across gaps; gap: the longest gap, in the units of k, that is joined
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
  if (lo < 0 && hi > 0) svg.append(svgEl("line", { x1: pad, x2: W - pad, y1: Y(0), y2: Y(0), stroke: "#dce1ea", "stroke-width": 1 }));
  svg.append(svgEl("path", { d: points.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.value).toFixed(1)}`).join(""), fill: "none", stroke: CONTEXT[0], "stroke-width": 1.6, "stroke-linejoin": "round" }));
  const last = points[points.length - 1];
  svg.append(svgEl("circle", { cx: X(last.t), cy: Y(last.value), r: 3.2, fill: color, stroke: "#fff", "stroke-width": 1.5 }));
  return svg;
}

/** Grouped or stacked columns for several series; one tooltip per period. */
function barChart(host, cfg) {
  host.classList.add("chart");
  host.tabIndex = 0;
  host.setAttribute("role", "img");
  host.setAttribute("aria-label", cfg.label || "Bar chart");
  const series = cfg.series.filter((x) => x.points.length);
  if (!series.length) { put(host, el("div", { class: "empty", text: "No observations for this period." })); return; }
  const periods = new Map();
  series.forEach((x, i) => x.points.forEach((p) => {
    if (!periods.has(p.k)) periods.set(p.k, { k: p.k, t: p.t, label: p.label, vals: [] });
    periods.get(p.k).vals[i] = p.value / cfg.div;
  }));
  const xs = [...periods.values()].sort((a, b) => a.t - b.t);
  const short = (l) => l.replace(/^Mid-/, "").replace(/ \d\d(\d\d)$/, " $1").replace(/^\d\d(\d\d\/\d\d) /, "$1 ");
  let marks = [], geom = null, current = -1;

  const draw = () => {
    const W = Math.max(260, host.clientWidth), H = cfg.height || 300;
    let lo = 0, hi = 0;
    for (const p of xs) {
      if (cfg.stacked) {
        let pos = 0, neg = 0;
        p.vals.forEach((v) => { if (v > 0) pos += v; else if (v < 0) neg += v; });
        hi = Math.max(hi, pos); lo = Math.min(lo, neg);
      } else p.vals.forEach((v) => { if (v !== undefined) { hi = Math.max(hi, v); lo = Math.min(lo, v); } });
    }
    const scale = niceTicks(lo, hi > 0 ? hi * 1.04 : 0, 5), dg = tickDigits(scale.step);
    const left = Math.max(30, Math.max(...scale.ticks.map((v) => fmt(v, dg).length)) * 6.6 + 12), right = 10, top = 12, bottom = 26;
    const band = (W - left - right) / xs.length, m = series.length;
    const groupW = clamp(band * 0.78, 1, cfg.stacked ? 30 : 22 * m), bw = cfg.stacked ? groupW : groupW / m;
    const Y = (v) => top + (scale.hi - v) * (H - top - bottom) / (scale.hi - scale.lo);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, "aria-hidden": "true" });
    for (const v of scale.ticks) {
      if (v !== 0) svg.append(svgEl("line", { class: "gridline", x1: left, x2: W - right, y1: Y(v), y2: Y(v) }));
      svg.append(svgEl("text", { x: left - 8, y: Y(v) + 4, "text-anchor": "end" }, fmt(v, dg)));
    }
    const labelW = Math.max(...xs.map((p) => short(p.label).length)) * 6.4 + 12, every = Math.max(1, Math.ceil(labelW / band));
    marks = [];
    xs.forEach((p, i) => {
      const cx = left + band * (i + 0.5), rects = [];
      let pos = 0, neg = 0;
      series.forEach((s, n) => {
        const v = p.vals[n];
        if (v === undefined || v === 0) return;
        let x, y0, y1;
        if (cfg.stacked) {
          x = cx - bw / 2;
          if (v > 0) { y0 = Y(pos); pos += v; y1 = Y(pos); } else { y0 = Y(neg); neg += v; y1 = Y(neg); }
        } else { x = cx - groupW / 2 + bw * n; y0 = Y(0); y1 = Y(v); }
        const gap = !cfg.stacked && bw > 4 ? 1 : 0;
        const rect = svgEl("rect", { x: x + gap / 2, y: Math.min(y0, y1), width: Math.max(0.6, bw - gap), height: Math.max(0.6, Math.abs(y1 - y0)), fill: s.color });
        if (cfg.stacked && bw > 3) { rect.setAttribute("stroke", "#fff"); rect.setAttribute("stroke-width", 1); }
        svg.append(rect);
        rects.push(rect);
      });
      marks.push({ cx, rects });
      if ((xs.length - 1 - i) % every === 0) {
        const half = short(p.label).length * 3.3;
        svg.append(svgEl("text", { x: clamp(cx, left + half - 6, W - half - 2), y: H - 7, "text-anchor": "middle" }, short(p.label)));
      }
    });
    svg.append(svgEl("line", { class: "baseline", x1: left, x2: W - right, y1: Y(0), y2: Y(0) }));
    const hit = svgEl("rect", { x: left, y: 0, width: W - left - right, height: H - bottom, fill: "transparent" });
    svg.append(hit);
    hit.addEventListener("pointermove", (e) => {
      const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) * W / box.width;
      point(clamp(Math.floor((px - left) / band), 0, xs.length - 1), e.clientX, e.clientY);
    });
    hit.addEventListener("pointerleave", clear);
    put(host, svg);
    geom = { svg, W, top, dg };
    current = -1;
  };
  function point(i, cx, cy) {
    if (!geom) return;
    current = i;
    marks.forEach((mk, n) => mk.rects.forEach((r) => r.setAttribute("opacity", n === i ? 1 : 0.45)));
    const rows = [];
    series.forEach((s, n) => {
      const v = xs[i].vals[n];
      if (v !== undefined) rows.push({ color: s.color, value: cfg.tipValue ? cfg.tipValue(v * cfg.div) : fmt(v, cfg.tipDigits ?? Math.max(geom.dg, 1)) + (cfg.suffix || ""), name: s.name, v });
    });
    if (!cfg.stacked) rows.sort((a, b) => b.v - a.v);
    if (cx === undefined) { const box = geom.svg.getBoundingClientRect(); cx = box.left + marks[i].cx * box.width / geom.W; cy = box.top + geom.top + 30; }
    tip.show(cx, cy, xs[i].label, rows);
  }
  function clear() { marks.forEach((mk) => mk.rects.forEach((r) => r.removeAttribute("opacity"))); tip.hide(); current = -1; }
  host.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); point(clamp((current < 0 ? xs.length - 1 : current) + (e.key === "ArrowLeft" ? -1 : 1), 0, xs.length - 1)); }
    else if (e.key === "Escape") clear();
  });
  host.addEventListener("focus", () => { if (host.matches(":focus-visible")) point(xs.length - 1); });
  host.addEventListener("blur", clear);
  draw();
  observeResize(host, draw);
}

/** Save charts as one PNG with a title, legend and source line. blocks: [{ caption, series, node }]. */
function exportImage(title, blocks, file) {
  const FONT = "Arial, Helvetica, sans-serif", W = 1100, pad = 28;
  const root = svgEl("svg", { xmlns: "http://www.w3.org/2000/svg", width: W });
  const text = (s, x, y, size, weight, fill) => root.append(svgEl("text", { x, y, "font-size": size, "font-weight": weight, fill, "font-family": FONT }, s));
  let y = pad;
  text(title, pad, y + 14, 20, 700, "#14213d");
  y += 34;
  for (const b of blocks) {
    const src = b.node.querySelector("svg");
    if (!src) continue;
    text(b.caption, pad, y + 10, 13, 700, "#5b6478");
    y += 24;
    let lx = pad;
    for (const s of b.series) {
      const w = 22 + s.name.length * 6.9;
      if (lx + w > W - pad && lx > pad) { lx = pad; y += 19; }
      root.append(svgEl("rect", { x: lx, y: y + 2, width: 14, height: 4, fill: s.color }));
      text(s.name, lx + 20, y + 9, 12.5, 400, "#14213d");
      lx += w + 16;
    }
    y += 22;
    const vb = src.viewBox.baseVal, k = (W - 2 * pad) / vb.width;
    const clone = src.cloneNode(true), from = src.querySelectorAll("*"), to = clone.querySelectorAll("*");
    from.forEach((node, i) => {
      const cs = getComputedStyle(node);
      for (const prop of ["fill", "stroke", "stroke-width", "opacity", "font-size", "font-weight", "paint-order", "stroke-linejoin"]) to[i].style.setProperty(prop, cs.getPropertyValue(prop));
      to[i].style.setProperty("font-family", FONT);
    });
    const g = svgEl("g", { transform: `translate(${pad},${y}) scale(${k})` });
    g.append(...clone.childNodes);
    root.append(g);
    y += vb.height * k + 18;
  }
  text(`Source: Nepal Rastra Bank. Nepal Economic Observatory, ${location.host}${location.pathname}`, pad, y + 8, 12, 400, "#5b6478");
  y += 8 + pad;
  root.setAttribute("height", y);
  root.setAttribute("viewBox", `0 0 ${W} ${y}`);
  root.prepend(svgEl("rect", { width: W, height: y, fill: "#ffffff" }));
  const img = new Image();
  img.onload = () => {
    const canvas = el("canvas", { width: W * 2, height: y * 2 });
    canvas.getContext("2d").drawImage(img, 0, 0, W * 2, y * 2);
    canvas.toBlob((blob) => {
      const a = el("a", { href: URL.createObjectURL(blob), download: file });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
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
    { type: "stack", title: "GDP by expenditure", mode: "gdp", freq: "Annual", sub: "Percent of GDP, at current prices",
      ids: ["annual_gdp_expenditure_current__final_consumption", "annual_gdp_expenditure_current__gross_capital_formation", "annual_gdp_expenditure_current__net_exports", "annual_gdp_expenditure_current__statistical_discrepancy"],
      names: ["Final consumption", "Gross capital formation", "Net exports", "Statistical discrepancy"], colors: [PALETTE[0], PALETTE[1], PALETTE[2], CONTEXT[0]],
      note: "The four parts add up to 100. Net exports are below zero because Nepal imports more than it exports." },
    { type: "line", title: "Growth of spending by component", mode: "yoy", freq: "Annual", sub: "Percent change from a year earlier, in real terms",
      ids: ["annual_gdp_expenditure_constant__private_consumption", "annual_gdp_expenditure_constant__gross_fixed_capital_formation", "annual_gdp_expenditure_constant__exports", "annual_gdp_expenditure_constant__imports"],
      names: ["Private consumption", "Gross fixed capital formation", "Exports", "Imports"] },
    { type: "line", title: "Growth of agriculture, industry and services", ids: ["annual_agriculture_real_gdp_growth", "annual_industry_real_gdp_growth", "annual_services_real_gdp_growth"],
      names: ["Agriculture", "Industry", "Services"], freq: "Annual" },
    { type: "hbar", title: "Growth by economic activity", match: /^annual_gdp_growth_activity__[a-r]_/, strip: /^Real GDP growth, annual: /, sub: "Percent, real" },
    { type: "hbar", title: "Industries using most of their capacity", match: /^eas_capacity__(?!average|weighted_average)/, strip: /^Capacity utilisation: /, limit: 12,
      sub: "Production as a percent of installed capacity", note: "From NRB's Economic Activities Study, which surveys a sample of major industries." },
    { type: "hbar", title: "Industries using least of their capacity", match: /^eas_capacity__(?!average|weighted_average)/, strip: /^Capacity utilisation: /, limit: -12,
      sub: "Production as a percent of installed capacity", note: "Products with no production reported in the year are left out." },
    { type: "hbar", title: "Capacity utilisation by province", match: /^eas_capacity_province__/, strip: /^Industrial capacity utilisation: /, sub: "Average of the industries surveyed in each province",
      note: "A province is left out when NRB's table gives no figure for it in the latest year." },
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
    { type: "column", title: "Consumer prices, change on the previous month", id: "cme_cpi_mom__overall", freq: "Monthly", last: 36, tick: "month", sub: "Percent" },
    { type: "line", title: "Consumer price index", ids: ["monthly_cpi__overall_index", "monthly_cpi__food_and_beverages_index", "monthly_cpi__non_food_and_services_index"],
      names: ["Overall", "Food and beverages", "Non-food and services"], freq: "Monthly", sub: "2023/24 = 100",
      note: "Observations before mid-August 2024 were published on a 2014/15 base and are rescaled so that 2023/24 averages 100." },
    { type: "column", title: "Annual average inflation", id: "annual_cpi_national__overall_cpi_inflation", freq: "Annual", sub: "Percent, national CPI" },
    { type: "line", title: "Inflation by region", ids: ["annual_cpi_kathmandu_valley__overall_cpi", "annual_cpi_terai__overall_cpi", "annual_cpi_hills__overall_cpi", "annual_cpi_mountain__overall_cpi"],
      names: ["Kathmandu Valley", "Terai", "Hills", "Mountain"], freq: "Annual", mode: "yoy", sub: "Percent change in the annual average CPI" },
    { type: "hbar", title: "Price change by category", match: /^qeb_cpi__(?!.*_annual$)/, strip: /^Consumer price index: /, freq: "Monthly", mode: "yoy",
      sub: "Percent change from a year earlier" },
    { type: "line", title: "Wholesale price index", ids: ["monthly_wpi__overall_index"], names: ["Wholesale price index"], freq: "Monthly", sub: "2017/18 = 100" },
    { type: "line", title: "Salary and wage rate growth since 2005", ids: ["quarterly_swri__overall_change"], names: ["Overall index"], freq: "Quarterly", years: 0,
      sub: "Percent change from the same quarter a year earlier, 2023/24-base index" },
    { type: "hbar", title: "Wage growth by industry", match: /^cme_swri_industry__.*_change$/, strip: /^Salary and wage rate growth, year-on-year: /, freq: "Quarterly",
      sub: "Percent change from a year earlier" },
    { type: "hbar", title: "Wage growth by province", match: /^cme_swri_province__.*_change$/, strip: /^Salary and wage rate growth, year-on-year: /, freq: "Quarterly",
      sub: "Percent change from a year earlier" },
    { type: "line", title: "Salaries and wage rates on the old index", ids: ["monthly_swri__overall_salary_and_wage_rate_index_change", "monthly_swri__salary_index_change", "monthly_swri__wage_rate_index_change"],
      names: ["Overall", "Salaries", "Wage rates"], freq: "Monthly", sub: "Percent change from a year earlier, 2004/05-base index",
      note: "This index ended in mid-July 2024. NRB now publishes a quarterly index on a 2023/24 base, shown in the three charts before this one." },
  ],
  monetary: [
    { type: "line", wide: true, title: "Growth of money, credit and deposits", ids: ["monetary_M2_growth_yoy", "monetary_private_credit_growth_yoy", "monetary_bfi_deposits_growth_yoy"],
      names: ["Broad money (M2)", "Private sector credit", "Deposits"], freq: "Monthly", sub: "Percent change from a year earlier" },
    { type: "line", title: "Policy and money market rates", ids: ["qeb_rates__repo_rate", "qeb_rates__interbank_rate", "qeb_rates__tbill_91_day", "qeb_rates__bank_rate"],
      names: ["Policy rate (repo)", "Interbank rate", "91-day Treasury bill", "Bank rate"], freq: "Monthly", sub: "Percent",
      note: "Months without a Treasury bill auction or an interbank transaction are left blank." },
    { type: "line", title: "Money, credit and deposits as a share of GDP since 1974/75", ids: ["cme_money_annual__m2_share_of_gdp", "cme_money_annual__private_sector_credit_share_of_gdp", "cme_money_annual__deposits_share_of_gdp"],
      names: ["Broad money (M2)", "Private sector credit", "Deposits"], freq: "Annual", zero: true, years: 0, sub: "Percent of GDP, at mid-July",
      note: "Development banks and finance companies are counted from 2010/11 and the GDP series was rebased that year, so the lines jump there." },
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
    { type: "line", title: "Electronic payments by value", ids: ["cme_epay__mobile_banking_amount", "cme_epay__faster_payment_system_amount", "cme_epay__ips_amount", "cme_epay__qr_based_payments_amount", "cme_epay__wallet_amount"],
      names: ["Mobile banking", "Faster payment system", "Interbank payment system (IPS)", "QR payments", "Wallets"], freq: "Monthly", zero: true, sub: "Value of transactions in the month" },
    { type: "line", title: "NEPSE index", ids: ["qeb_nepse__index_quarterly"], names: ["NEPSE index"], freq: "Quarterly", sub: "End of quarter" },
    { type: "hbar", title: "Commercial bank credit by sector", match: /^qeb_credit__(?!total).*_annual$/, strip: /^Commercial bank credit: |, annual$/g },
    { type: "line", title: "Liquidity", ids: ["bank_ratio__liquid_assets_to_deposits", "bank_ratio__cash_and_bank_balance_to_deposits"], names: ["Liquid assets", "Cash and bank balance"], freq: "Monthly", sub: "Percent of deposits" },
    { type: "line", title: "CD ratio by class of institution", ids: ["bank_a__cd_ratio", "bank_b__cd_ratio", "bank_c__cd_ratio", "bank_ratio__cd_ratio"],
      names: ["Commercial banks (A)", "Development banks (B)", "Finance companies (C)", "All classes"], freq: "Monthly", sub: "Credit to deposits as the regulator counts it, percent; from NRB's monthly statistics" },
    { type: "line", title: "Capital adequacy by class of institution", ids: ["bank_a__total_capital_to_rwa", "bank_b__total_capital_to_rwa", "bank_c__total_capital_to_rwa"],
      names: ["Commercial banks (A)", "Development banks (B)", "Finance companies (C)"], freq: "Monthly", sub: "Total capital, percent of risk-weighted assets" },
    { type: "line", title: "What deposits are made of", ids: ["bank_ratio__saving_deposits_share", "bank_ratio__fixed_deposits_share", "bank_ratio__call_deposits_share", "bank_ratio__current_deposits_share"],
      names: ["Saving", "Fixed", "Call", "Current"], freq: "Monthly", zero: true, sub: "Percent of total deposits, all classes" },
    { type: "hbar", title: "Credit of banks and financial institutions by sector", match: /^bfi_credit_sector__(?!total)/, strip: /^Credit by sector: | \(BFIs\)$/g, sub: "Outstanding loans of class A, B and C institutions" },
    { type: "hbar", title: "Credit of banks and financial institutions by product", match: /^bfi_credit_product__(?!total)/, strip: /^Credit by product: | \(BFIs\)$/g, sub: "Outstanding loans of class A, B and C institutions" },
    { type: "line", title: "Loans by class of institution", ids: ["bfi_balance__loans_and_advances_b", "bfi_balance__loans_and_advances_c"], names: ["Development banks (B)", "Finance companies (C)"], freq: "Monthly", zero: true,
      sub: "Loans and advances outstanding; commercial banks hold about nine tenths of the total and are left off this scale" },
  ],
  fiscal: [
    { type: "profile", title: "Revenue through the fiscal year", id: "gbo__revenue" },
    { type: "profile", title: "Federal expenditure through the fiscal year (FCGO)", id: "cme_fcgo__total_expenditure" },
    { type: "line", title: "Federal tax and non-tax revenue", ids: ["cme_fcgo__tax_revenue", "cme_fcgo__non_tax_revenue"], names: ["Tax revenue", "Non-tax revenue"], freq: "Monthly", mode: "roll", zero: true,
      sub: "Sum of the latest twelve months" },
    { type: "line", title: "Recurrent and capital spending", ids: ["cme_fcgo__recurrent_expenditure", "cme_fcgo__capital_expenditure"], names: ["Recurrent", "Capital"], freq: "Monthly", mode: "roll", zero: true,
      sub: "Sum of the latest twelve months" },
    { type: "line", title: "Treasury cash balance", ids: ["cme_treasury_position"], names: ["Government balance at NRB"], freq: "Monthly", zero: true, sub: "End of month" },
    { type: "line", title: "Revenue and expenditure as a share of GDP since 1974/75", ids: ["cme_budget_annual__total_expenditure_share_of_gdp", "cme_budget_annual__revenue_share_of_gdp"],
      names: ["Expenditure", "Revenue"], freq: "Annual", zero: true, years: 0, sub: "Percent of GDP, Economic Survey and budget speech figures",
      note: "The latest year is a preliminary estimate. These annual figures differ from NRB's monthly cash-basis series used in the next chart." },
    { type: "line", title: "Spending by type as a share of GDP", ids: ["cme_budget_annual__recurrent_expenditure_share_of_gdp", "cme_budget_annual__capital_expenditure_share_of_gdp", "cme_budget_annual__financial_expenditure_share_of_gdp"],
      names: ["Recurrent", "Capital", "Financial"], freq: "Annual", zero: true, years: 0, sub: "Percent of GDP",
      note: "Before 2004/05 spending was classed as regular and development; NRB has mapped those years to the present headings." },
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
    { type: "line", title: "Gross foreign exchange reserves", ids: ["cme_reserves__gross_usd"], names: ["NRB and banks together"], freq: "Monthly", zero: true, sub: "End of month" },
    { type: "line", title: "Import cover of reserves", ids: ["cme_reserves__import_cover_goods", "cme_reserves__import_cover_goods_services"], names: ["Merchandise imports", "Merchandise and services imports"],
      freq: "Monthly", zero: true, sub: "Months of imports the reserves would pay for" },
    { type: "line", title: "Tourist arrivals", ids: ["cme_tourist_arrivals"], names: ["Arrivals"], freq: "Monthly", mode: "roll", zero: true, years: 20, sub: "Sum of the latest twelve months" },
    { type: "line", title: "Labour permits for foreign employment", ids: ["cme_migrants_new__total", "cme_migrants_renew__total"], names: ["New", "Renewed"], freq: "Monthly", mode: "roll", zero: true,
      sub: "Sum of the latest twelve months" },
    { type: "line", title: "International reserves of NRB", ids: ["qeb_reserves__total", "qeb_reserves__convertible", "qeb_reserves__inconvertible"],
      names: ["Total", "Convertible currencies", "Inconvertible (Indian rupee)"], freq: "Monthly", zero: true, sub: "End of month" },
    { type: "line", title: "Goods imports by partner", ids: ["qeb_trade__imports_india_annual", "qeb_trade__imports_china_annual", "qeb_trade__imports_other_annual"],
      names: ["India", "China", "Other countries"], freq: "Annual", zero: true, years: 20, sub: "By fiscal year, customs data" },
    { type: "line", title: "Goods exports by partner", ids: ["qeb_trade__exports_india_annual", "qeb_trade__exports_china_annual", "qeb_trade__exports_other_annual"],
      names: ["India", "China", "Other countries"], freq: "Annual", zero: true, years: 20, sub: "By fiscal year, customs data" },
    { type: "line", title: "Remittances and the current account since 2001/02", ids: ["qeb_bop5__remittances_annual", "qeb_bop5__current_account_annual"],
      names: ["Workers' remittances", "Current account balance"], freq: "Annual", years: 0, sub: "By fiscal year, BPM5 presentation",
      note: "NRB stopped the BPM5 presentation after 2023/24; later years are in the BPM6 charts on this page." },
    { type: "line", title: "External balances as a share of GDP since 1974/75", ids: ["cme_bop_annual__workers_remittances_share_of_gdp", "cme_bop_annual__current_account_share_of_gdp", "cme_trade_annual__balance_share_of_gdp"],
      names: ["Workers' remittances", "Current account balance", "Goods trade balance"], freq: "Annual", years: 0, sub: "Percent of GDP by fiscal year",
      note: "Remittances are reported from 2000/01. The latest year is provisional." },
    { type: "line", title: "Gross foreign exchange reserves by fiscal year", ids: ["cme_reserves__gross_usd_annual"], names: ["NRB and banks together"], freq: "Annual", zero: true, years: 0, sub: "At mid-July" },
    { type: "column", title: "Net international investment position", id: "cme_iip__net", freq: "Annual", sub: "External assets less liabilities, at mid-July" },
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
    } else if (spec.type === "stack") {
      // Parts of a whole by period, as stacked columns; parts below zero stack downwards.
      let sets = (await Promise.all(spec.ids.map((id) => prepared(id, spec.freq, spec.mode || "level")))).map((x, i) => x && { ...x, name: spec.names[i], color: (spec.colors || PALETTE)[i] }).filter(Boolean);
      sets = withinRange(sets, years).filter((x) => x.points.length);
      if (!sets.length) throw new Error("empty");
      const unit = sets[0].unit, maxAbs = Math.max(...sets.flatMap((x) => x.points.map((p) => Math.abs(p.value))));
      const sc = UNIT_TEXT[unit] ? { div: 1, label: UNIT_TEXT[unit] } : scaleOf(unit, maxAbs);
      if (!spec.sub) sub.textContent = sc.label + (spec.freq === "Annual" ? ", by fiscal year" : "");
      const node = el("div", {}), last = sets[0].points[sets[0].points.length - 1];
      finish(node, legend(sets, true), dataTable(sets, sc.div, UNIT_TEXT[unit] ? 1 : digitsFor(maxAbs / sc.div)), spec.ids, spec.freq, spec.mode,
        isStale(spec.freq, last) ? `Latest: ${last.label}` : null);
      barChart(node, { series: sets, div: sc.div, stacked: true, label: spec.title, suffix: suffixOf(unit), tipDigits: 1,
        tipValue: MONEY_UNITS.includes(unit) ? (v) => fmtValue(v, unit) : null });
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
      const ranked = sets.map((x) => ({ name: short(x), value: x.points.find((p) => p.k === latest)?.value })).filter((r) => r.value !== undefined)
        .map((r) => ({ ...r, value: r.value / sc.div })).sort((a, b) => b.value - a.value);
      const rows = spec.limit > 0 ? ranked.slice(0, spec.limit) : spec.limit < 0 ? ranked.slice(spec.limit) : ranked;   // limit: the highest or the lowest few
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

const catLabel = (c) => (c === "Fiscal" ? "Government finance" : c);
const FREQ_LETTER = { Monthly: "M", Quarterly: "Q", Annual: "A" };
/** First and latest period of a series, from its coverage dates. */
function edgeLabel(s, which) {
  const d = (which === "start" ? s.start : s.end) || "", y = +d.slice(0, 4), m = +d.slice(5, 7);
  if (!y) return "";
  return s.frequency === "Annual" ? fyLabel(y - 1) : `${MONTHS[m - 1]} ${y}`;
}

/** Every indicator of a sector as a data table that opens the explorer. */
function catalogueCard(section) {
  const all = [...store.series.values()].filter((s) => s.active && s.category === section.category).sort((a, b) => a.group.localeCompare(b.group) || a.order - b.order);
  const filter = el("input", { class: "input", type: "search", placeholder: "Filter this list", "aria-label": "Filter the indicators of this section", style: "width:200px;padding:5px 9px" });
  const tbody = el("tbody", {});
  const draw = () => {
    const terms = norm(filter.value).split(" ").filter(Boolean);
    const list = terms.length ? all.filter((s) => terms.every((t) => s.search.includes(t))) : all;
    put(tbody);
    let group = null;
    for (const s of list) {
      if (s.group !== group) { group = s.group; tbody.append(el("tr", { class: "grp" }, el("td", { colspan: "5", text: group }))); }
      tbody.append(el("tr", {}, el("td", { class: "wrapcell" }, el("a", { href: exploreHref([s.id]), text: s.name })), el("td", { text: s.frequency }),
        el("td", { text: scaleOf(s.unit, 0).label || s.unit }), el("td", { text: `${edgeLabel(s, "start")} to ${edgeLabel(s, "end")}` }), el("td", { class: "num", text: fmt(s.count || 0, 0) })));
    }
    if (!list.length) tbody.append(el("tr", {}, el("td", { colspan: "5", text: "No indicator matches this filter." })));
  };
  filter.addEventListener("input", draw);
  draw();
  return el("section", { class: "card flush", style: "margin-top:14px" },
    el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Data tables: all ${all.length} indicators in this section` }),
      el("div", { class: "sub", text: "Select an indicator to open it in the data explorer." })), el("div", { class: "card-actions" }, filter)),
    el("div", { class: "table-wrap", tabindex: "0", style: "max-height:440px" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), el("th", { text: "Frequency" }),
      el("th", { text: "Unit" }), el("th", { text: "Coverage" }), el("th", { class: "num", text: "Observations" }))), tbody)));
}

function renderSection(section) {
  const token = store.token, page = $("#page");
  const grid = el("div", { class: "grid" });
  const n = [...store.series.values()].filter((s) => s.active && s.category === section.category).length;
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: section.label }), el("p", { text: `${section.lead} ${n} indicators.` })),
    el("div", { class: "toolbar" }, rangeControl(section, () => { store.token++; renderSection(section); }),
      el("a", { class: "btn", href: `#/explorer?c=${encodeURIComponent(section.category)}`, text: "Open in data explorer" }))), grid, catalogueCard(section));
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
    ["eas_capacity__average", "Industrial capacity utilisation", "rate"],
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
    ["bank_ratio__cd_ratio", "CD ratio (regulatory)", "rate"],
    ["bank_ratio__non_performing_loans_to_total_loans", "Non-performing loans", "rate"],
    ["qeb_nepse__index_quarterly", "NEPSE index", "stock"]]],
  ["Government finance", "fiscal", [
    ["gbo__revenue", "Revenue", "flow"],
    ["cme_fcgo__total_expenditure", "Federal expenditure (FCGO, with financing)", "flow"],
    ["gbo__deficit_surplus", "Budget balance, NRB cash basis", "flow"],
    ["cme_treasury_position", "Treasury cash balance", "stock"],
    ["qeb_debt__total_quarterly", "Government debt", "stock"],
    ["qeb_debt__total_share_of_gdp_quarterly", "Government debt, share of GDP", "rate"]]],
  ["External sector", "external", [
    ["bop_o_w_workers_remittances_credit", "Remittance inflows", "flow"],
    ["qeb_trade__exports_total", "Goods exports (customs)", "flow"],
    ["qeb_trade__imports_total", "Goods imports (customs)", "flow"],
    ["bop_current_account_net", "Current account balance", "flow"],
    ["cme_reserves__gross_usd", "Gross foreign exchange reserves", "stock"],
    ["cme_reserves__import_cover_goods_services", "Import cover of reserves, goods and services", "stock"],
    ["qeb_fx__usd_period_end", "Rupees per US dollar", "stock"],
    ["cme_tourist_arrivals", "Tourist arrivals", "flow"],
    ["cme_migrants_new__total", "Labour permits for foreign employment, new", "flow"]]],
];

function changeCell(value, unit, suffix) {
  const cell = el("td", { class: "change" });
  if (value === null || value === undefined) return cell;
  const digits = unit === "pp" ? 2 : 1, shown = +value.toFixed(digits);           // a change that rounds to nothing is no change: no arrow, no colour
  cell.append(el("span", { class: "chg " + tone(shown) }, shown ? el("span", { class: "arrow " + (shown > 0 ? "up" : "down"), "aria-hidden": "true" }) : null,
    shown ? `${shown > 0 ? "+" : "−"}${fmt(Math.abs(value), digits)}${unit === "pp" ? " pp" : "%"}` : "no change"), " ", el("small", { text: suffix }));
  return cell;
}

/** The latest reading of one indicator: value, period, change on a year earlier and a recent path. */
async function reading(id, kind) {
  const s = store.series.get(id);
  if (!s || !s.active) return null;
  const pts = (await prepared(id, s.frequency)).points;
  if (!pts.length) return null;
  const last = pts[pts.length - 1], lag = LAG[s.frequency], byKey = new Map(pts.map((p) => [p.k, p.value]));
  const out = { s, last, stale: isStale(s.frequency, last), before: null, change: null };
  if (kind === "flow") {
    const cur = pts.filter((p) => p.fy === last.fy), prev = pts.filter((p) => p.fy === last.fy - 1 && p.mi <= last.mi);
    const total = cur.reduce((n, p) => n + p.value, 0), before = prev.length === cur.length ? prev.reduce((n, p) => n + p.value, 0) : null;
    Object.assign(out, { raw: total, value: fmtValue(total, s.unit), period: `${fyLabel(last.fy)}, ${cur.length === 12 ? "full year" : `first ${cur.length} months`}`,
      unit: "pct", change: before !== null && before > 0 && total > 0 ? 100 * (total / before - 1) : null, before: before !== null ? fmtValue(before, s.unit) : null,
      spark: transform(pts, "flow", "Monthly", "roll", s.unit).points.slice(-48) });
  } else {
    const prior = byKey.get(last.k - lag);
    Object.assign(out, { raw: last.value, value: fmtValue(last.value, s.unit), period: last.label, unit: kind === "rate" ? "pp" : "pct",
      change: prior === undefined ? null : kind === "rate" ? last.value - prior : prior > 0 ? 100 * (last.value / prior - 1) : null,
      spark: pts.slice(-(s.frequency === "Monthly" ? 60 : s.frequency === "Quarterly" ? 24 : 20)) });
  }
  return out;
}

async function boardRow(id, name, kind) {
  const r = await reading(id, kind);
  if (!r) return null;
  const change = r.change !== null ? changeCell(r.change, r.unit, "on a year earlier")
    : el("td", { class: "change" }, r.before ? el("small", { text: `${r.before} a year earlier` }) : null);
  return el("tr", { class: "row" }, el("td", { class: "name" }, el("a", { href: exploreHref([id], null, kind === "flow" ? "ytd" : null), text: name })),
    el("td", { class: "freq", text: r.s.frequency }), el("td", { class: "value", text: r.value }),
    el("td", { class: "period" }, r.stale ? staleBadge(r.period) : r.period), change, el("td", { class: "spark" }, sparkline(r.spark)));
}

const SOURCE_NAMES = [[/Current-Macroeconomic/i, "Current Macroeconomic and Financial Situation"], [/Quarterly-Economic-Bulletin/i, "Quarterly Economic Bulletin"], [/Quarterly-GDP/i, "Quarterly national accounts"],
  [/National-Accounts/i, "Annual national accounts"], [/Consumer-Price-Index/i, "Annual consumer price index"], [/Price-Monthly/i, "Monthly prices and wages"],
  [/Monetary-survey/i, "Monetary survey"], [/Government-budgetary/i, "Government budgetary operations"], [/Balance-of-Payments/i, "Balance of payments (BPM6)"],
  [/Banking-and-Financial-Statistics-monthly/i, "Banking and financial statistics, monthly files"], [/_Publish|Monthly.?Statistic/i, "Banking and financial statistics"],
  [/Economic-Activities/i, "Economic activities study"]];
const sourceName = (file) => (SOURCE_NAMES.find(([re]) => re.test(file || "")) || [null, (file || "Other").replace(/\.xlsx?$/i, "").replace(/[-_]+/g, " ")])[1];

// ------------------------------------------------------------------ home page
const SECTOR_COLOR = { real: "#a67c00", prices: "#c8102e", monetary: "#003893", financial: "#8a4f8f", fiscal: "#3a62b8", external: "#0a8f84" };
const NEPALI_MONTHS = ["Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra", "Baishakh", "Jestha", "Asar"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const TILES = [
  ["monthly_cpi__overall_inflation", "Consumer price inflation", "rate", "prices"],
  ["annual_real_gdp_growth_at_basic_prices", "Real GDP growth", "rate", "real"],
  ["eas_capacity__average", "Industrial capacity utilisation", "rate", "real"],
  ["monetary_M2_growth_yoy", "Broad money growth", "rate", "monetary"],
  ["bank_rate__weighted_average_lending_rate", "Average lending rate", "rate", "financial"],
  ["gbo__revenue", "Government revenue", "flow", "fiscal"],
  ["bop_o_w_workers_remittances_credit", "Remittances", "flow", "external"],
  ["cme_reserves__gross_usd", "Foreign exchange reserves", "stock", "external"],
];
const nepalNow = () => new Date(Date.now() + 5.75 * 36e5);          // read it with the UTC getters
const fullDay = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const shortDay = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}${+iso.slice(0, 4) === nepalNow().getUTCFullYear() ? "" : " " + iso.slice(0, 4)}`;
/** A change is coloured by its direction everywhere on the site: an increase is green, a decline is red. The sign stays in the text. */
const tone = (v) => (v > 0 ? "gain" : v < 0 ? "loss" : "");
const moved = (v, text) => el("span", { class: tone(v) }, text);
const delta = (v, digits = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v), digits)}`;

/** Where today falls in the Nepali fiscal year. Nepali months turn over around the 16th of a Gregorian month. */
function fiscalToday() {
  const now = nepalNow(), y = now.getUTCFullYear(), m = now.getUTCMonth() + 1, d = now.getUTCDate();
  const ends = d >= 16 ? (m % 12) + 1 : m;                                  // Gregorian month in which the current Nepali month ends
  const index = (ends + 4) % 12, fy = (m > 7 || (m === 7 && d >= 16)) ? y : y - 1;
  const frac = d >= 16 ? (d - 16) / 30 : (d + 15) / 30;
  return { now, fy, index, frac: Math.min(frac, 0.97), edge: d >= 14 && d <= 17 };
}

/** A stretchable area sparkline for the tiles. */
function sparkArea(points, color) {
  const W = 220, H = 46, pad = 3;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  if (points.length < 2) return svg;
  const vs = points.map((p) => p.value), lo = Math.min(...vs), hi = Math.max(...vs);
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const X = (t) => (t - t0) * W / (t1 - t0 || 1), Y = (v) => pad + (hi - v) * (H - 2 * pad) / (hi - lo || 1);
  const line = points.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.value).toFixed(1)}`).join("");
  svg.append(svgEl("path", { d: `${line}L${W},${H}L0,${H}Z`, fill: color, opacity: 0.12 }),
    svgEl("path", { d: line, fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round", "vector-effect": "non-scaling-stroke" }));
  return svg;
}

/** The box of daily figures: market prices, the dollar, money market, bank balances, the treasury. */
function todayBox() {
  const d = store.daily;
  const box = el("aside", { class: "today", "aria-label": "Daily updates" });
  const head = el("div", { class: "today-head" }, el("h2", { text: "Daily updates" }), d ? el("span", { text: `refreshed ${nepalStamp(d.checked) || dayText(d.checked)}` }) : null);
  if (!d) { box.append(head, el("p", { class: "today-none", text: "Daily figures appear here after the first daily collection." })); return box; }
  const row = (label, when, main, sub) => el("div", { class: "today-row" }, el("div", { class: "lbl" }, label, when ? el("small", { text: when }) : null),
    el("div", { class: "val" }, main, sub ? el("small", {}, sub) : null));
  const rows = [];
  const k = d.kalimati || {}, n = d.nrb || {}, src = d.sources || {};
  if (k.price_date && k.day) {
    const top = k.day.risers[0], low = k.day.fallers[0];
    rows.push(row("Kalimati vegetable market", shortDay(k.price_date), el("span", {}, el("b", { class: "up", text: String(k.day.up) }), " dearer, ", el("b", { class: "down", text: String(k.day.down) }), ` cheaper of ${k.day.compared} items`),
      el("span", {}, top ? moved(top.change, `${top.name} ${delta(top.change, 0)}%`) : null, top && low ? " · " : null, low ? moved(low.change, `${low.name} ${delta(low.change, 0)}%`) : null)));
  }
  if (k.arrival_total_kg) {
    const chg = k.arrival_previous_kg ? 100 * (k.arrival_total_kg / k.arrival_previous_kg - 1) : null;
    rows.push(row("Produce arriving at Kalimati", shortDay(k.arrival_date), el("b", { text: `${fmt(k.arrival_total_kg / 1000, 0)} tonnes` }), chg === null ? "" : el("span", {}, moved(chg, `${delta(chg, 0)}%`), " on the day before")));
  }
  const fx = n.forex;
  if (fx?.rates?.USD) {
    const [buy, sell] = fx.rates.USD, wk = fx.week?.USD;
    rows.push(row("US dollar", shortDay(fx.date), el("span", {}, "Rs ", el("b", { text: fmt(sell, 2) }), " selling"), el("span", {}, `Rs ${fmt(buy, 2)} buying`, wk ? " · " : null, wk ? moved(sell - wk[1], delta(sell - wk[1], 2)) : null, wk ? " in a week" : null)));
  }
  const ib = n.rates?.interbank, tb = n.rates?.tbill_91;
  if (ib) rows.push(row("Interbank rate", shortDay(ib.date), el("b", { text: `${fmt(ib.value, 2)}%` }), tb ? `91-day Treasury bill ${fmt(tb.value, 2)}% (${shortDay(tb.date)})` : ""));
  const ind = n.indicators;
  if (ind?.values?.total_deposits) {
    rows.push(row("Bank deposits and lending", shortDay(ind.date), el("span", {}, "Rs ", el("b", { text: fmt(ind.values.total_deposits, 0) }), " bn · Rs ", el("b", { text: fmt(ind.values.total_lending, 0) }), " bn"),
      ind.values.cd_ratio ? `Credit to deposit ratio ${fmt(ind.values.cd_ratio, 2)}%` : ""));
  }
  const f = d.fcgo || {};
  if (!SHOW_FCGO) { /* FCGO's daily figures are not shown for now */ }
  else if (f.date && f.receipts?.tax_revenue) rows.push(row("Government receipts (FCGO)", shortDay(f.date), el("b", { text: "received" }), "See the daily page for the figures"));
  else rows.push(row("Government receipts and payments", "FCGO", el("span", { class: "muted", text: "not available" }), src.fcgo?.ok === false ? "FCGO's site has not answered from outside Nepal" : ""));
  box.append(head, ...rows, el("a", { class: "today-more", href: "#/daily", text: "All daily data" }));
  return box;
}

/** The hero: today's date, the state of the economy in one sentence, and the daily box. */
function heroBlock(list, live, token) {
  const ft = fiscalToday(), now = ft.now;
  const month = ft.edge ? "" : `${NEPALI_MONTHS[ft.index]}, `;      // left out on the days a Nepali month turns over
  const line = el("p", { class: "hero-line", text: "Reading the latest figures…" });
  const basis = el("p", { class: "hero-basis" });
  const ridge = el("div", { class: "hero-ridge", "aria-hidden": "true" });
  const count = (f) => list.filter((s) => s.frequency === f).length;
  // The three collections of the site, each a door from the home page.
  const fresh = newPubs().length, pubs = store.recent && store.recent.total, arts = store.articles && store.articles.total;
  const door = (href, name, figure, unit, detail) => el("a", { class: "door", href }, el("span", { class: "door-name", text: name }),
    el("span", { class: "door-figure" }, el("b", { text: figure }), ` ${unit}`), el("span", { class: "door-detail", text: detail }));
  const chips = el("div", { class: "doors" },
    door("#/explorer", "Data", fmt(list.length, 0), "indicators", `${fmt(count("Monthly"), 0)} monthly, ${fmt(count("Quarterly"), 0)} quarterly, ${fmt(count("Annual"), 0)} annual${live ? "; live database" : ""}`),
    pubs ? door("#/publications", "Documents", fmt(pubs, 0), "publications", `from ${Object.keys(store.recent.by_agency || {}).length} agencies${fresh ? `; ${fresh} new in ${daysText(newDays())}` : ""}`) : null,
    arts ? door("#/articles", "Research", fmt(arts, 0), "journal articles", `on Nepal, in journals rated by the ABDC${newArticleCount() ? `; ${newArticleCount()} new in ${daysText(newDaysArticles())}` : ""}`) : null);
  const main = el("div", { class: "hero-main" },
    el("p", { class: "hero-date" }, `${WEEKDAYS[now.getUTCDay()]}, ${now.getUTCDate()} ${LONG_MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`,
      el("span", { text: `${month}fiscal year ${ft.fy + 57}/${String(ft.fy + 58).slice(2)}` })),
    el("h1", { class: "hero-title", text: "Nepal's economy today" }), line, basis, chips,
    el("div", { class: "hero-find" }, siteSearchForm(),
      el("p", {}, "Find documents: ", PUB_SHORTCUTS.slice(0, 11).flatMap(([text, query], n) => [n ? " · " : "", el("a", { href: `#/publications?${query}`, text })]))));

  const fig = (text, href, title) => el("a", { class: "fig", href, title, text });
  Promise.all([reading("annual_real_gdp_growth_at_basic_prices", "rate"), reading("monthly_cpi__overall_inflation", "rate"),
    reading("cme_reserves__import_cover_goods_services", "rate"), reading("qeb_fx__usd_period_end", "stock")].map((p) => p.catch(() => null))).then(([gdp, cpi, cover, usd]) => {
    if (token !== store.token) return;
    const parts = [], notes = [];
    if (gdp) { parts.push(["The economy grew ", fig(`${fmt(gdp.raw, 1)}%`, "#/real", gdp.period), ` in ${gdp.period}. `]); notes.push(`growth ${gdp.period}`); }
    const tail = [];
    if (cpi) { tail.push(["consumer prices are ", fig(`${fmt(cpi.raw, 1)}%`, "#/prices", cpi.period), " higher than a year ago"]); notes.push(`prices ${cpi.period.replace("Mid-", "mid-")}`); }
    if (cover) { tail.push(["reserves cover ", fig(`${fmt(cover.raw, 1)} months`, "#/external", cover.period), " of imports"]); notes.push(`reserves ${cover.period.replace("Mid-", "mid-")}`); }
    const fx = store.daily?.nrb?.forex;
    if (fx?.rates?.USD) { tail.push(["a US dollar sells for ", fig(`Rs ${fmt(fx.rates.USD[1], 2)}`, "#/daily", fullDay(fx.date))]); notes.push(`dollar ${shortDay(fx.date)}`); }
    else if (usd) { tail.push(["a US dollar costs ", fig(`Rs ${fmt(usd.raw, 2)}`, "#/external", usd.period)]); notes.push(`dollar ${usd.period.replace("Mid-", "mid-")}`); }
    const joined = tail.flatMap((t, i) => [i === 0 ? "" : i === tail.length - 1 ? (tail.length > 2 ? ", and " : " and ") : ", ", ...t]);
    if (joined.length) { const first = joined.find((x) => typeof x === "string" && x); const at = joined.indexOf(first); joined[at] = first.charAt(0).toUpperCase() + first.slice(1); joined.push("."); }
    if (!parts.length && !joined.length) { line.textContent = "The latest figures could not be read just now."; return; }
    put(line, ...parts.flat(), ...joined);
    basis.textContent = `Latest available: ${notes.join(" · ")}.`;
  });
  // The backdrop is data too: the path of consumer price inflation, drawn as a ridge line.
  prepared("monthly_cpi__overall_inflation", "Monthly").then((data) => {
    if (token !== store.token) return;
    const pts = data.points.slice(-240);
    if (pts.length < 24) return;
    const W = 1200, H = 120, vs = pts.map((p) => p.value), lo = Math.min(...vs), hi = Math.max(...vs);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${(i * W / (pts.length - 1)).toFixed(1)},${(8 + (hi - p.value) * (H - 16) / (hi - lo || 1)).toFixed(1)}`).join("");
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none" });
    svg.append(svgEl("path", { d: `${d}L${W},${H}L0,${H}Z`, class: "fill" }), svgEl("path", { d, class: "line", "vector-effect": "non-scaling-stroke" }));
    put(ridge, svg);
    ridge.after(el("span", { class: "hero-credit", text: `Backdrop: consumer price inflation, ${pts[0].label.replace("Mid-", "")} to ${pts[pts.length - 1].label.replace("Mid-", "")}` }));
  }).catch(() => {});
  return el("section", { class: "hero" }, ridge, main, todayBox());
}

/** The fiscal year as a ribbon of twelve Nepali months, with how far each sector's data reaches. */
function fiscalRibbon(list) {
  const ft = fiscalToday(), fyText = `${ft.fy + 57}/${String(ft.fy + 58).slice(2)} (${fyLabel(ft.fy)})`;
  const months = el("div", { class: "rib-months" }, NEPALI_MONTHS.map((name, i) => el("div", { class: "rib-month" + (i === ft.index ? " now" : i < ft.index ? " past" : "") },
    el("b", { text: name }), el("small", { text: `to mid-${FISCAL_MONTHS[i]}` }))));
  const rows = CATEGORIES.map((c) => {
    const key = SECTIONS.find((z) => z.category === c).key, mine = list.filter((s) => s.category === c);
    const newest = (f) => mine.filter((s) => s.frequency === f && s.end).reduce((best, s) => (!best || s.end > best.end ? s : best), null);
    const m = newest("Monthly"), q = newest("Quarterly"), a = newest("Annual");
    let span = 0, text;
    if (m) {
      const y = +m.end.slice(0, 4), mo = +m.end.slice(5, 7), fy = mo >= 8 ? y : y - 1, mi = (mo + 4) % 12;
      span = fy === ft.fy ? mi + 1 : fy > ft.fy ? 12 : 0;
      text = fy === ft.fy ? `monthly data to ${NEPALI_MONTHS[mi]} (mid-${MONTHS[mo - 1]})` : `latest monthly data: ${edgeLabel(m, "end")}`;
    } else text = q ? `quarterly data to ${edgeLabel(q, "end")}` : a ? `annual data to ${edgeLabel(a, "end")}` : "no data";
    return el("a", { class: "rib-row", href: `#/${key}` }, el("span", { class: "rib-name", text: catLabel(c) }),
      el("span", { class: "rib-track" }, span ? el("i", { style: `width:${(span / 12 * 100).toFixed(2)}%;background:${SECTOR_COLOR[key]}` }) : null), el("span", { class: "rib-text", text }));
  });
  const body = el("div", { class: "rib-body" }, el("div", { class: "rib-grid" }, months, rows,
    el("div", { class: "rib-now", style: `--at:${((ft.index + ft.frac) / 12).toFixed(4)}`, title: "Today" }, el("span", { text: "today" }))));
  return el("section", { class: "card flush ribbon" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Fiscal year ${fyText}${ft.edge ? "" : `: month ${ft.index + 1} of 12`}` }),
    el("div", { class: "sub", text: "The twelve Nepali months of the fiscal year, and how far the published monthly data of each sector has reached." }))), body);
}

/** Home page: one card for each sector page, with what it covers and how many indicators it holds. */
function sectorCards(list) {
  return el("div", { class: "sector-cards" }, SECTIONS.filter((x) => x.category).map((x) => {
    const mine = list.filter((z) => z.category === x.category);
    return el("a", { class: "sector-card", href: `#/${x.key}`, style: `--c:${SECTOR_COLOR[x.key] || "var(--navy)"}` }, el("b", { text: x.label }),
      el("span", { text: x.lead }), el("small", { text: `${fmt(mine.length, 0)} indicators` }));
  }));
}
function pulseTiles(token) {
  const grid = el("div", { class: "tiles" });
  for (const [id, name, kind, sector] of TILES) {
    const color = SECTOR_COLOR[sector];
    const tile = el("a", { class: "tile", href: exploreHref([id], null, kind === "flow" ? "ytd" : null), style: `--c:${color}` },
      el("span", { class: "tile-sector", text: SECTIONS.find((z) => z.key === sector).label }), el("span", { class: "tile-name", text: name }), el("span", { class: "tile-value", text: "…" }));
    grid.append(tile);
    reading(id, kind).then((r) => {
      if (token !== store.token) return;
      if (!r) { tile.lastChild.textContent = "n/a"; return; }
      tile.lastChild.textContent = r.value;
      const change = r.change === null ? (r.before ? `${r.before} a year earlier` : "")
        : el("span", {}, moved(r.change, `${delta(r.change, r.unit === "pp" ? 2 : 1)}${r.unit === "pp" ? " points" : "%"}`), " on a year earlier");
      tile.append(el("span", { class: "tile-period", text: r.period.replace("Mid-", "mid-") }), el("span", { class: "tile-change" }, change), el("span", { class: "tile-spark" }, sparkArea(r.spark, color)));
    }).catch(() => { if (token === store.token) tile.lastChild.textContent = "n/a"; });
  }
  return grid;
}

function renderOverview() {
  const token = store.token, page = $("#page");
  keepHomeForNextVisit(token);
  const list = [...store.series.values()].filter((s) => s.active);
  const live = isLive();
  const of = (rows, f) => rows.filter((s) => s.frequency === f);
  const newest = (rows) => rows.reduce((best, s) => (!best || (s.end || "") > (best.end || "") ? s : best), null);
  const oldest = (rows) => rows.reduce((best, s) => (!best || (s.start && s.start < best.start) ? s : best), null);
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const fact = (value, label, sub, lead) => el("div", { class: "fact" + (lead ? " lead" : "") }, el("b", { text: value }), el("span", { text: label }), sub ? el("small", { text: sub }) : null);
  const freqFact = (f) => { const rows = of(list, f); return fact(fmt(rows.length, 0), `${f} indicators`, rows.length ? `latest ${edgeLabel(newest(rows), "end")}` : ""); };
  const first = oldest(list), last = newest(list);
  const files = new Set(list.map((s) => s.source).filter(Boolean));
  const facts = el("div", { class: "facts" },
    fact(fmt(list.length, 0), live ? "Indicators live" : "Indicators", live ? "served from the live database" : "read from the repository snapshot", true),
    freqFact("Monthly"), freqFact("Quarterly"), freqFact("Annual"),
    fact(fmt(list.reduce((n, s) => n + (s.count || 0), 0), 0), "Observations", "data points in all"),
    fact(`${(first?.start || "").slice(0, 4)}–${(last?.end || "").slice(0, 4)}`, "Years covered", `${files.size} NRB publications`),
    fact(when(live ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc) || "n/a", "Data refreshed",
      `${nepalStamp(live ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc).split(", ")[1] || ""}; sources checked every day`),
    store.recent && store.recent.total ? el("a", { class: "fact factlink", href: "#/publications" }, el("b", { text: fmt(store.recent.total, 0) }), el("span", { text: "Publications" }),
      el("small", { text: `${Object.keys(store.recent.by_agency || {}).length} agencies; refreshed ${nepalStamp(store.recent.generated_utc)}` })) : null);

  // What the database holds, by sector and by source publication.
  const num = (n) => el("td", { class: "num", text: n ? fmt(n, 0) : "–" });
  const coverRow = (name, rows, href, cls) => el("tr", { class: cls || null }, el("td", {}, href ? el("a", { href, text: name }) : name), num(rows.length), num(of(rows, "Monthly").length),
    num(of(rows, "Quarterly").length), num(of(rows, "Annual").length), el("td", { text: (oldest(rows)?.start || "").slice(0, 4) }), el("td", { text: rows.length ? edgeLabel(newest(rows), "end") : "" }));
  const coverage = el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Indicators by sector and frequency" }),
    el("div", { class: "sub", text: "Select a sector for its charts and data tables." }))),
    el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Sector" }), el("th", { class: "num", text: "Indicators" }), el("th", { class: "num", text: "Monthly" }),
      el("th", { class: "num", text: "Quarterly" }), el("th", { class: "num", text: "Annual" }), el("th", { text: "Data from" }), el("th", { text: "Latest data" }))),
      el("tbody", {}, CATEGORIES.map((c) => coverRow(catLabel(c), list.filter((s) => s.category === c), `#/${SECTIONS.find((z) => z.category === c).key}`)), coverRow("All sectors", list, null, "total")))));
  const bySource = new Map();
  for (const s of list) { const k = sourceName(s.source); if (!bySource.has(k)) bySource.set(k, []); bySource.get(k).push(s); }
  const sources = el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Source publications" }),
    el("div", { class: "sub", text: "Workbooks of Nepal Rastra Bank and the National Statistics Office behind the database." }))),
    el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Publication" }), el("th", { class: "num", text: "Indicators" }), el("th", { text: "Frequency" }), el("th", { text: "Latest data" }))),
      el("tbody", {}, [...bySource.entries()].sort((a, b) => b[1].length - a[1].length).map(([name, rows]) => el("tr", {}, el("td", { text: name }), num(rows.length),
        el("td", {}, Object.keys(FREQ_RANK).filter((f) => of(rows, f).length).flatMap((f) => [el("span", { class: "fq", title: f, text: FREQ_LETTER[f] }), " "])), el("td", { text: edgeLabel(newest(rows), "end") })))))));

  const tbody = el("tbody", {});
  const board = el("section", { class: "card flush board" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), el("th", { class: "c-freq", text: "Frequency" }), el("th", { class: "num", text: "Latest" }),
    el("th", { class: "c-period", text: "Period" }), el("th", { text: "Change" }), el("th", { class: "c-spark", text: "Recent trend" }))), tbody));
  for (const [title, key, rows] of BOARD) {
    tbody.append(el("tr", { class: "group" }, el("th", { colspan: "6", scope: "colgroup" }, title, el("a", { href: `#/${key}`, text: "Charts and data tables" }))));
    for (const [id, name, kind] of rows) {
      const holder = el("tr", { class: "row" }, el("td", { class: "name", text: name }), el("td", { colspan: "5", class: "period", text: "Loading…" }));
      tbody.append(holder);
      boardRow(id, name, kind).then((row) => {
        if (token !== store.token) return;
        if (row) holder.replaceWith(row); else holder.lastChild.textContent = "Not available in the current data";
      }).catch(() => { if (token === store.token) holder.lastChild.textContent = "Could not be loaded"; });
    }
  }
  const grid = el("div", { class: "grid" });
  const picks = [CHARTS.prices[0], CHARTS.monetary[0], CHARTS.real[1], CHARTS.financial[0]].map((spec) => ({ ...spec, wide: false, years: spec.last ? undefined : 10 }));
  const title = (text, small) => el("h2", { class: "section-title" }, text, small ? el("small", { text: small }) : null);
  put(page, heroBlock(list, live, token), releaseNotice(), forecastBox(), newPublications(), newsBox(), fiscalRibbon(list),
    title("The economy at a glance", "Eight readings, each with its change on a year earlier. Select one to chart it."), pulseTiles(token),
    title("The economy by sector", "Six sectors, each with its charts and the full list of its indicators."), sectorCards(list),
    title("Charts to start with"), grid,
    title("Key indicators", "Latest reading, change on a year earlier and recent path. Select an indicator to chart it."), board,
    title("What the database holds", "How many indicators are live, at what frequency, and where they come from."), facts, el("div", { class: "split" }, coverage, sources), colophon());
  for (const spec of picks) {
    const parts = chartCard(spec);
    parts.body.append(el("div", { class: "empty", text: "Loading…" }));
    grid.append(parts.card);
    fillChart(spec, { key: "overview", range: 10 }, parts, token);
  }
}

// ------------------------------------------------------------------ data explorer
/* Indicators are charted by type of data: each type gets its own panel, its own controls and its own
   y-axis, so that amounts, rates and indices are never forced onto one scale or one transformation. */
const TYPES = [
  { key: "npr", label: "Amounts in rupees", test: (u) => u === "NPR million" || u === "NPR billion", modes: ["level", "yoy", "pop", "roll", "ytd", "ma", "gdp", "index"] },
  { key: "usd", label: "Amounts in US dollars", test: (u) => u === "USD million" || u === "USD", modes: ["level", "yoy", "pop", "roll", "ytd", "ma", "index"] },
  { key: "pct", label: "Rates and ratios", test: (u) => u === "Percent", modes: ["level", "yoy", "pop", "ma"] },
  { key: "idx", label: "Indices", test: (u) => u === "Index", modes: ["level", "yoy", "pop", "ma", "index"] },
  { key: "fx", label: "Exchange rates", test: (u) => u === "NPR per USD", modes: ["level", "yoy", "pop", "ma", "index"] },
  { key: "num", label: "Counts and other units", test: () => true, modes: ["level", "yoy", "pop", "ma", "index"] },
];
const typeOf = (unit) => TYPES.find((t) => t.test(unit));
const CHART_KINDS = { line: "Lines", bar: "Bars", stack: "Stacked" };
const isFlow = (s) => s.natureNow === "flow" || s.natureNow === "cumulative";
const spanWord = (freq) => (freq === "Quarterly" ? "four-quarter" : "12-month");
const signed = (v, digits) => `${v >= 0 ? "+" : "−"}${fmt(Math.abs(v), digits)}`;

function modeText(mode, freq, type) {
  const step = { Monthly: "month", Quarterly: "quarter", Annual: "year" }[freq], points = type.key === "pct";
  if (mode === "yoy") return points ? "Change from a year earlier (percentage points)" : "Percent change from a year earlier";
  if (mode === "pop") return points ? `Change from the previous ${step} (percentage points)` : `Percent change from the previous ${step}`;
  if (mode === "roll") return `${spanWord(freq)[0].toUpperCase()}${spanWord(freq).slice(1)} total`;
  if (mode === "ma") return `${spanWord(freq)[0].toUpperCase()}${spanWord(freq).slice(1)} average`;
  if (mode === "index") return "Index, first period shown = 100";
  return MODES[mode];
}

function unitCaption(unit, freq) {
  const step = { Monthly: "month", Quarterly: "quarter", Annual: "year" }[freq];
  return { pct: "Percent change from a year earlier", pp: "Change from a year earlier, percentage points", pctp: `Percent change from the previous ${step}`,
    ppp: `Change from the previous ${step}, percentage points`, idx: "Index, first period shown = 100", gdp: "Percent of GDP" }[unit];
}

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

function setExplorerHash() {
  const x = store.explorer, parts = [];
  if (x.ids.length) parts.push("s=" + x.ids.join(","));
  if (x.freq !== "auto") parts.push("f=" + x.freq);
  if (x.from || x.to) parts.push(`a=${x.from || ""}`, `b=${x.to || ""}`);
  else if (x.range !== 10) parts.push("r=" + x.range);
  const panels = (x.shown || []).map((k) => [k, x.panels[k]]).filter(([, st]) => st && (st.mode !== "level" || st.chart !== "line" || st.zero))
    .map(([k, st]) => `${k}.${st.mode}.${st.chart}${st.zero ? ".z" : ""}`);
  if (panels.length) parts.push("p=" + panels.join(","));
  const hash = "#/explorer" + (parts.length ? "?" + parts.join("&") : "");
  if (location.hash !== hash) history.replaceState(null, "", hash);
}

function renderExplorer(params) {
  const x = store.explorer, page = $("#page");
  if (params.has("s")) { x.ids = params.get("s").split(",").filter((id) => store.series.has(id)).slice(0, MAX_SELECTED); x.panels = {}; }
  if (params.has("f") && FREQ_RANK[params.get("f")] !== undefined) x.freq = params.get("f"); else if (params.has("s")) x.freq = "auto";
  if (params.has("t") && MODES[params.get("t")]) for (const type of TYPES) x.panels[type.key] = { mode: params.get("t"), chart: "line", zero: false };
  if (params.has("p")) for (const part of params.get("p").split(",")) {
    const [k, mode, chart, z] = part.split(".");
    if (TYPES.some((type) => type.key === k) && MODES[mode]) x.panels[k] = { mode, chart: CHART_KINDS[chart] ? chart : "line", zero: z === "z" };
  }
  if (params.has("r")) { x.range = +params.get("r") || 0; x.from = x.to = null; }
  if (params.has("a") || params.has("b")) { x.from = +params.get("a") || null; x.to = +params.get("b") || null; }
  if (params.has("c")) { x.cat = CATEGORIES.includes(params.get("c")) ? params.get("c") : ""; x.q = ""; }
  if (params.has("q")) { x.q = params.get("q"); x.cat = ""; }

  const list = el("div", { class: "picker-list" });
  const search = el("input", { class: "input", type: "search", placeholder: "Search, e.g. inflation, remittances, debt", "aria-label": "Search indicators", value: x.q });
  const catSel = el("select", { "aria-label": "Sector" }, el("option", { value: "", text: "All sectors" }), CATEGORIES.map((c) => el("option", { value: c, text: catLabel(c), selected: c === x.cat })));
  const freqSel = el("select", { "aria-label": "Frequency published" }, el("option", { value: "", text: "Any frequency" }), Object.keys(FREQ_RANK).map((f) => el("option", { value: f, text: f, selected: f === x.f })));
  const found = el("div", { class: "sub" });
  const out = el("div", {});

  const pick = (s) => {
    const on = x.ids.includes(s.id);
    return el("button", { class: "pick", type: "button", "aria-pressed": String(on), title: s.note || null, onclick: () => toggle(s.id) },
      el("span", { class: "box", "aria-hidden": "true", text: on ? "✓" : "" }), el("span", {}, s.name,
        el("span", { class: "meta" }, el("span", { class: "fq", title: s.frequency, text: FREQ_LETTER[s.frequency] }), `${scaleOf(s.unit, 0).label || s.unit}, ${edgeLabel(s, "start")} to ${edgeLabel(s, "end")}`)));
  };
  const drawList = () => {
    const hits = searchSeries(x.q, x.cat, x.f);
    found.textContent = `${fmt(hits.length, 0)} of ${fmt([...store.series.values()].filter((s) => s.active).length, 0)} indicators`;
    put(list);
    if (!hits.length) { list.append(el("div", { class: "empty", text: "No indicator matches. Try a shorter word, or clear the filters." })); return; }
    if (x.q.trim()) { list.append(...hits.slice(0, 80).map(pick)); if (hits.length > 80) list.append(el("div", { class: "note", text: `${hits.length - 80} more. Add a word to narrow the search.` })); return; }
    let cat = null, group = null, box = null;
    for (const s of hits) {
      if (s.category !== cat) { cat = s.category; group = null; list.append(el("div", { class: "cat", text: catLabel(cat) })); }
      if (s.group !== group) {
        group = s.group;
        const count = hits.filter((z) => z.category === cat && z.group === group).length;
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
    drawOut();
  };
  let flashNode = null;
  const flash = (text) => { flashNode = el("div", { class: "msg warn", role: "alert", text }); drawOut(); };

  const starters = () => {
    const items = [
      ["Government debt and revenue as a percent of GDP", "Two rupee amounts, shown against the size of the economy", "#/explorer?s=qeb_debt__total_quarterly,gbo__revenue&f=Quarterly&r=0&p=npr.gdp.line"],
      ["Inflation against the lending rate and the policy rate", "Three rates on one axis, monthly", exploreHref(["monthly_cpi__overall_inflation", "bank_rate__weighted_average_lending_rate", "qeb_rates__repo_rate"])],
      ["Remittances and goods imports", "12-month totals, with the exchange rate in its own panel", "#/explorer?s=bop_o_w_workers_remittances_credit,bop_goods_debit,qeb_fx__usd_average&p=npr.roll.line"],
      ["Imports by trading partner", "India, China and other countries as stacked annual bars", "#/explorer?s=qeb_trade__imports_india_annual,qeb_trade__imports_china_annual,qeb_trade__imports_other_annual&r=20&p=npr.level.stack"],
      ["Money and credit growth", "Broad money, private credit and deposits, percent change on a year earlier", "#/explorer?s=monetary_M2,monetary_private_credit,monetary_bfi_deposits&p=npr.yoy.line"],
      ["Reserves in US dollars and the NEPSE index", "Different kinds of data, each with its own controls", exploreHref(["qeb_reserves__total", "qeb_nepse__index_quarterly"], "Quarterly")],
    ];
    return el("section", { class: "card" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Start a comparison" }),
      el("div", { class: "sub", text: "Choose up to six indicators from the list, or open one of these." }))),
      el("div", { class: "starters", style: "margin-top:0" }, items.map(([title, text, href]) => el("a", { class: "starter", href }, el("b", { text: title }), el("span", { text })))),
      el("p", { class: "note", text: "Each type of data (rupee amounts, rates, indices, US dollar amounts) is charted in its own panel with its own choices: as published, change on a year earlier or on the previous period, 12-month totals and averages, fiscal year to date, percent of GDP, or rebased to 100. Results can be viewed as a table or summary statistics and saved as CSV or as an image." }));
  };

  const drawOut = async () => {
    const token = ++store.token;
    const chosen = x.ids.map((id) => store.series.get(id)).filter(Boolean);
    const notice = flashNode; flashNode = null;
    if (!chosen.length) { x.shown = []; setExplorerHash(); put(out, notice, starters()); return; }
    // Frequency: the coarsest published frequency among the selection is the finest one all can share.
    const coarsest = chosen.reduce((m, s) => Math.max(m, FREQ_RANK[s.frequency]), 0);
    const allowed = Object.keys(FREQ_RANK).filter((f) => FREQ_RANK[f] >= coarsest);
    const freq = x.freq !== "auto" && allowed.includes(x.freq) ? x.freq : allowed[0];
    const groups = [];
    for (const s of chosen) {
      const type = typeOf(s.unit);
      let g = groups.find((z) => z.type === type);
      if (!g) groups.push(g = { type, items: [] });
      g.items.push(s);
    }
    for (const g of groups) {
      const flows = g.items.some(isFlow);
      g.modes = g.type.modes.filter((m) => ((m !== "roll" && m !== "ytd") || (flows && freq !== "Annual")) && ((m !== "ma" && m !== "pop") || freq !== "Annual") && (m !== "gdp" || store.series.has(GDP_ID)));
      g.st = x.panels[g.type.key] || (x.panels[g.type.key] = { mode: "level", chart: "line", zero: false });
      if (!g.modes.includes(g.st.mode)) g.st.mode = "level";
    }
    x.shown = groups.map((g) => g.type.key);
    setExplorerHash();
    const redraw = () => drawOut();

    const custom = !!(x.from || x.to);
    const freqSelect = el("select", { id: "exFreq", onchange: (e) => { x.freq = e.target.value; redraw(); } }, allowed.map((f) => el("option", { value: f, text: f === "Annual" ? "Annual (fiscal year)" : f, selected: f === freq })));
    const fromIn = el("input", { class: "input", type: "number", min: "1950", max: "2100", placeholder: "From", "aria-label": "From year", value: x.from || "" });
    const toIn = el("input", { class: "input", type: "number", min: "1950", max: "2100", placeholder: "To", "aria-label": "To year", value: x.to || "" });
    const applyYears = () => { const a = Math.round(+fromIn.value), b = Math.round(+toIn.value); x.from = a >= 1900 && a <= 2200 ? a : null; x.to = b >= 1900 && b <= 2200 ? b : null; redraw(); };
    fromIn.addEventListener("change", applyYears);
    toIn.addEventListener("change", applyYears);
    const csvBtn = el("button", { class: "btn", type: "button", text: "Download CSV", disabled: true });
    const linkBtn = el("button", { class: "btn", type: "button", text: "Copy link", onclick: () => {
      navigator.clipboard?.writeText(location.href).then(() => { linkBtn.textContent = "Link copied"; setTimeout(() => { linkBtn.textContent = "Copy link"; }, 1800); }, () => { linkBtn.textContent = "Copy the address bar"; });
    } });
    const chips = el("div", { class: "chips" }, chosen.map((s) => el("span", { class: "chip" }, el("i", { class: "key", style: `border-color:${PALETTE[x.ids.indexOf(s.id) % PALETTE.length]}` }),
      el("span", { class: "nm", text: s.name }), el("button", { type: "button", "aria-label": `Remove ${s.name}`, text: "×", onclick: () => toggle(s.id) }))));
    const controls = el("div", { class: "controls ex-bar" },
      el("div", { class: "field" }, el("label", { for: "exFreq", text: "Frequency" }), freqSelect),
      el("div", { class: "field" }, el("span", { class: "lbl", text: "Period" }), el("div", { class: "seg", role: "group", "aria-label": "Period shown" }, [[5, "5 years"], [10, "10 years"], [20, "20 years"], [0, "All"]].map(([n, text]) =>
        el("button", { type: "button", "aria-pressed": String(!custom && n === x.range), text, onclick: () => { x.range = n; x.from = x.to = null; redraw(); } })))),
      el("div", { class: "field" }, el("span", { class: "lbl", text: "Or choose years" }), el("div", { class: "years" }, fromIn, "to", toIn)));
    const panels = el("div", {}, el("div", { class: "card", style: "margin-top:14px" }, el("div", { class: "empty", text: "Loading…" })));
    const card = el("section", { class: "card" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Selected indicators" }),
      el("div", { class: "sub", text: `${chosen.length} of ${MAX_SELECTED}${groups.length > 1 ? `, in ${groups.length} types of data, each with its own controls below` : ""}` })),
      el("div", { class: "card-actions", style: "gap:6px" }, linkBtn, csvBtn, el("button", { class: "btn", type: "button", text: "Clear", onclick: () => { x.ids = []; drawList(); drawOut(); } }))), chips, controls);
    const tableCard = el("section", { class: "card", style: "margin-top:14px" });
    put(out, notice, card, panels, tableCard);

    const win = custom ? { from: x.from, to: x.to } : null;
    let sets, gdp = null;
    try {
      sets = await Promise.all(chosen.map((s) => prepared(s.id, freq, groups.find((g) => g.items.includes(s)).st.mode, x.range, win)));
      if (groups.some((g) => g.st.mode === "gdp")) gdp = await gdpByYear();
    } catch (e) {
      if (token === store.token) put(panels, el("div", { class: "msg error", text: `The observations could not be loaded. ${e.message}` }));
      return;
    }
    if (token !== store.token) return;
    sets = sets.map((d) => {
      const big = d.unit === "NPR billion";          // one rupee scale for every amount
      return { ...d, points: big ? d.points.map((p) => ({ ...p, value: p.value * 1000 })) : d.points, unit: big ? "NPR million" : d.unit, name: d.s.name,
        color: PALETTE[x.ids.indexOf(d.s.id) % PALETTE.length], type: typeOf(d.s.unit) };
    });
    sets = win ? sets.map((d) => ({ ...d, points: d.points.filter((p) => (!win.from || p.t >= win.from) && (!win.to || p.t < win.to + 1)) })) : withinRange(sets, x.range);
    const shown = sets.filter((d) => d.points.length), empty = sets.filter((d) => !d.points.length);
    put(panels);
    if (empty.length) panels.append(el("div", { class: "msg warn", text: `Nothing to show in this view for: ${empty.map((d) => d.name).join("; ")}. Try a longer period, another frequency or “As published”.` }));
    const single = groups.length === 1;

    for (const g of groups) {
      const st = g.st, mine = shown.filter((d) => d.type === g.type), body = el("div", { class: "panel-body" }), blocks = [];
      const modeSel = el("select", { "aria-label": `Show ${g.type.label.toLowerCase()} as`, onchange: (e) => { st.mode = e.target.value; redraw(); } },
        g.modes.map((m) => el("option", { value: m, text: modeText(m, freq, g.type), selected: m === st.mode })));
      const kinds = el("div", { class: "seg", role: "group", "aria-label": `Chart type for ${g.type.label.toLowerCase()}` }, Object.entries(CHART_KINDS).map(([k, text]) =>
        el("button", { type: "button", "aria-pressed": String(k === st.chart), text, onclick: () => { st.chart = k; redraw(); } })));
      const zero = st.chart === "line" ? el("label", { class: "check" }, el("input", { type: "checkbox", checked: st.zero, onchange: (e) => { st.zero = e.target.checked; redraw(); } }), "Axis from zero") : null;
      const imgBtn = el("button", { class: "btn", type: "button", text: "Save image", disabled: !mine.length,
        onclick: () => exportImage(mine.length === 1 ? mine[0].name : `Nepal: ${g.type.label.toLowerCase()}`, blocks, `nepal-${g.type.key}-chart.png`) });
      panels.append(el("section", { class: "panel", "data-type": g.type.key }, el("div", { class: "panel-head" },
        el("div", { class: "panel-title" }, el("b", { text: g.type.label }), el("span", { text: `${g.items.length} indicator${g.items.length === 1 ? "" : "s"}` })),
        el("div", { class: "field" }, el("span", { class: "lbl", text: "Show as" }), modeSel),
        el("div", { class: "field" }, el("span", { class: "lbl", text: "Chart" }), kinds), zero, imgBtn), body));
      if (!mine.length) { body.append(el("div", { class: "empty", text: "No observations in this view." })); continue; }
      const byUnit = new Map();
      for (const d of mine) { if (!byUnit.has(d.unit)) byUnit.set(d.unit, []); byUnit.get(d.unit).push(d); }
      for (const [unit, rows] of byUnit) {
        const maxAbs = Math.max(...rows.flatMap((d) => d.points.map((p) => Math.abs(p.value))));
        const derived = unitCaption(unit, freq), base = derived ? { div: 1, label: derived } : scaleOf(unit, maxAbs);
        const extra = st.mode === "roll" ? `, ${spanWord(freq)} total` : st.mode === "ytd" ? ", fiscal year to date" : st.mode === "ma" ? `, ${spanWord(freq)} average`
          : st.mode === "gdp" && freq !== "Annual" && rows.some((d) => isFlow(d.s)) ? `; flows as ${spanWord(freq)} totals` : "";
        const sc = { div: base.div, label: base.label + extra, raw: (derived || unit) + extra, digits: Math.max(1, digitsFor(maxAbs / base.div)) };
        rows.forEach((d) => { d.sc = sc; });
        const node = el("div", {});
        let kind = st.chart;
        const cells = new Set(rows.flatMap((d) => d.points.map((p) => p.k))).size * (kind === "stack" ? 1 : rows.length);
        body.append(el("div", { class: "panel-unit", text: sc.label }), legend(rows, kind !== "line"));
        if (kind !== "line" && cells > 420) {
          kind = "line";
          body.append(el("div", { class: "msg info", text: "There are too many periods to draw as bars, so lines are shown. Shorten the period or choose a lower frequency for bars." }));
        }
        body.append(node);
        const cfg = { series: rows, div: sc.div, height: single && byUnit.size === 1 ? 340 : 250, label: rows.map((d) => d.name).join(", "), suffix: suffixOf(unit), tipDigits: 2,
          tipValue: MONEY_UNITS.includes(unit) ? (v) => fmtValue(v, unit) : null };
        if (kind === "line") lineChart(node, { ...cfg, zero: st.zero }); else barChart(node, { ...cfg, stacked: kind === "stack" });
        blocks.push({ caption: sc.label, series: rows, node });
      }
      if (st.mode === "gdp" && gdp) body.append(el("p", { class: "note", text: `Each figure is divided by nominal GDP of the fiscal year it falls in${freq !== "Annual" ? `; flows are first summed over the latest ${spanWord(freq).replace("-", " ")}s` : ""}. Periods after ${fyLabel(gdp.last)} use ${fyLabel(gdp.last)} GDP until NRB publishes a new estimate.` }));
    }

    // Table, statistics and definitions for everything shown, in the units of the charts.
    const periods = new Map();
    shown.forEach((d, i) => d.points.forEach((p) => { if (!periods.has(p.k)) periods.set(p.k, { t: p.t, label: p.label, vals: [] }); periods.get(p.k).vals[i] = p.value; }));
    const rows = [...periods.values()].sort((a, b) => b.t - a.t);
    const cell = (d, v) => (v === undefined ? "" : fmt(v / d.sc.div, d.sc.digits));
    const how = { flow: "a flow, summed over longer periods", stock: "an end-of-period level", rate: "a rate or ratio, averaged over longer periods", index: "an index, averaged over longer periods" };
    const tabBody = el("div", {});
    const drawTab = () => {
      if (x.view === "about" || !shown.length) {
        put(tabBody, el("dl", { class: "details" }, chosen.flatMap((s) => [
          el("dt", {}, el("i", { class: "key", style: `border-color:${PALETTE[x.ids.indexOf(s.id) % PALETTE.length]}` }), s.name),
          el("dd", { text: `${catLabel(s.category)}, ${s.group}. Published ${s.frequency.toLowerCase()} in ${s.unit}, ${edgeLabel(s, "start")} to ${edgeLabel(s, "end")}; treated as ${how[s.natureNow === "cumulative" ? "flow" : s.natureNow]}. Source: ${sourceName(s.source)} (${s.source}).` }),
          s.description ? el("dd", { text: s.description }) : null,
          s.note ? el("dd", { text: s.note }) : null,
        ])));
        return;
      }
      if (x.view === "stats") {
        const ratey = (u) => ["Percent", "pp", "ppp", "pct", "pctp", "gdp"].includes(u);
        const line = (d) => {
          const v = d.points.map((p) => p.value / d.sc.div), n = v.length, lag = LAG[freq], byKey = new Map(d.points.map((p) => [p.k, p.value / d.sc.div]));
          const change = (prior) => (prior === undefined ? "" : ratey(d.unit) ? `${signed(v[n - 1] - prior, 2)} pts` : prior > 0 ? `${signed(100 * (v[n - 1] / prior - 1), 1)}%` : "");
          const lo = Math.min(...v), hi = Math.max(...v), mean = v.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
          const at = (val) => d.points[v.indexOf(val)].label.replace("Mid-", "");
          const k = d.points[n - 1].k;
          return el("tr", {}, el("td", { class: "wrapcell" }, el("i", { class: "key", style: `border-color:${d.color};margin-right:7px;vertical-align:middle` }), d.name), el("td", { text: d.sc.label }),
            el("td", { class: "num", text: fmt(v[n - 1], d.sc.digits) }), el("td", { text: d.points[n - 1].label.replace("Mid-", "") }), el("td", { class: "num", text: change(byKey.get(k - 1)) }),
            el("td", { class: "num", text: lag > 1 ? change(byKey.get(k - lag)) : "" }), el("td", { class: "num", text: `${fmt(lo, d.sc.digits)} (${at(lo)})` }), el("td", { class: "num", text: `${fmt(hi, d.sc.digits)} (${at(hi)})` }),
            el("td", { class: "num", text: fmt(mean, d.sc.digits) }), el("td", { class: "num", text: fmt(sd, d.sc.digits) }), el("td", { class: "num", text: String(n) }));
        };
        put(tabBody, el("div", { class: "table-wrap", tabindex: "0", style: "max-height:none" }, el("table", {}, el("thead", {}, el("tr", {}, ["Indicator", "Unit shown"].map((h) => el("th", { text: h })),
          el("th", { class: "num", text: "Latest" }), el("th", { text: "Period" }), ["On previous period", "On a year earlier", "Lowest", "Highest", "Average", "Std. deviation", "Periods"].map((h) => el("th", { class: "num", text: h })))),
          el("tbody", {}, shown.map(line)))),
          el("p", { class: "note", text: "Statistics describe the periods and the transformation shown in the charts. Changes are in percent for amounts and indices, and in percentage points for rates and ratios." }));
        return;
      }
      const wrap = el("div", { class: "table-wrap", tabindex: "0", style: "max-height:440px" });
      const more = el("div", {});
      const matrix = () => (x.pivot
        ? [["Indicator", "Unit", ...[...rows].reverse().map((r) => r.label)], ...shown.map((d, i) => [d.name, d.sc.label, ...[...rows].reverse().map((r) => cell(d, r.vals[i]))])]
        : [["Period", ...shown.map((d) => `${d.name} (${d.sc.label})`)], ...rows.map((r) => [r.label, ...shown.map((d, i) => cell(d, r.vals[i]))])]);
      const build = (limit) => {
        if (x.pivot) {
          const cols = [...rows].reverse().slice(-limit);
          put(wrap, el("table", { class: "pivot" }, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), cols.map((r) => el("th", { class: "num", text: r.label.replace("Mid-", "") })))),
            el("tbody", {}, shown.map((d, i) => el("tr", {}, el("td", {}, d.name, el("div", { class: "note", style: "margin:0", text: d.sc.label })), cols.map((r) => el("td", { class: "num", text: cell(d, r.vals[i]) })))))));
          requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
        } else {
          put(wrap, el("table", { class: "zebra" }, el("thead", {}, el("tr", {}, el("th", { text: "Period" }), shown.map((d) => el("th", { class: "num", text: `${d.name} (${d.sc.label})` })))),
            el("tbody", {}, rows.slice(0, limit).map((r) => el("tr", {}, el("td", { text: r.label }), shown.map((d, i) => el("td", { class: "num", text: cell(d, r.vals[i]) })))))));
        }
        put(more, rows.length > limit ? el("button", { class: "btn quiet", type: "button", style: "margin-top:8px", text: `Show all ${rows.length} periods`, onclick: () => build(rows.length) }) : null);
      };
      const copyBtn = el("button", { class: "btn", type: "button", text: "Copy table", onclick: () => {
        const text = matrix().map((r) => r.map((c) => String(c).replace(/,/g, "").replace("−", "-")).join("\t")).join("\n");
        navigator.clipboard?.writeText(text).then(() => { copyBtn.textContent = "Copied, paste into a spreadsheet"; setTimeout(() => { copyBtn.textContent = "Copy table"; }, 2200); }, () => { copyBtn.textContent = "Copying is blocked here"; });
      } });
      put(tabBody, el("div", { class: "tabrow" }, el("div", { class: "seg", role: "group", "aria-label": "Table layout" }, [[false, "Periods in rows"], [true, "Periods in columns"]].map(([v, text]) =>
        el("button", { type: "button", "aria-pressed": String(x.pivot === v), text, onclick: () => { x.pivot = v; drawTab(); } }))),
        el("div", { class: "row-gap" }, el("span", { class: "note", style: "margin:0", text: `${rows.length} ${freq.toLowerCase()} periods${x.pivot ? ", oldest to newest" : ", newest first"}` }), copyBtn)), wrap, more);
      build(120);
    };
    const tabs = el("div", { class: "seg", role: "group", "aria-label": "View" }, [["data", "Data table"], ["stats", "Summary statistics"], ["about", "About the indicators"]].map(([k, text]) =>
      el("button", { type: "button", "data-view": k, "aria-pressed": String(x.view === k), text, onclick: () => { x.view = k; tabs.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === k))); drawTab(); } })));
    put(tableCard, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Numbers behind the charts" })), el("div", { class: "card-actions" }, tabs)), tabBody);
    drawTab();

    if (shown.length) {
      csvBtn.disabled = false;
      csvBtn.onclick = () => {
        const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = [["period", ...shown.map((d) => `${d.name} [${d.sc.raw}]`)].map(q).join(",")];
        for (const r of [...rows].reverse()) lines.push([q(r.label), ...shown.map((_, i) => (r.vals[i] === undefined ? "" : String(+r.vals[i].toPrecision(12))))].join(","));
        lines.push("", q(`Source: Nepal Rastra Bank. ${freq} data. Downloaded from the Nepal Economic Observatory.`));
        lines.push(...shown.map((d) => q(`${d.name}: series ${d.s.id}; shown as ${modeText(groups.find((g) => g.type === d.type).st.mode, freq, d.type).toLowerCase()}; published ${d.s.frequency.toLowerCase()} in ${d.s.unit}; source file ${d.s.source}.`)));
        const a = el("a", { href: URL.createObjectURL(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" })), download: "nepal-macro-data.csv" });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      };
    }
  };

  search.addEventListener("input", () => { x.q = search.value; drawList(); });
  catSel.addEventListener("change", () => { x.cat = catSel.value; drawList(); });
  freqSel.addEventListener("change", () => { x.f = freqSel.value; drawList(); });
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", {}, "Data explorer ", el("span", { class: "pill run beta", text: "Beta", title: "Still being improved" })),
    el("p", { text: "Build your own comparison: choose indicators, set the frequency and period, pick how each type of data is shown, then save the chart or the numbers." }),
    el("p", { class: "beta-note", text: "The data explorer is still being improved, so some options and indicator names may change. If a figure looks wrong, check it against the source named under \u201cAbout the indicators\u201d." }))),
    el("div", { class: "explorer" }, el("aside", { class: "card picker", "aria-label": "Indicators" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Indicators" }), found)),
      el("div", { class: "picker-tools" }, search, el("div", { class: "filters" }, catSel, freqSel)), list), out));
  drawList();
  drawOut();
}

// ------------------------------------------------------------------ administrator page
/* Administrators (accounts whose profile role is admin) start and schedule the updates, add contributors,
   approve documents, set the site notice and read the activity log. Contributors improve how indicators are
   described and propose documents. Every change goes through a database function that checks who is asking
   and records it: supabase/migrations/20261230090000_observatory_admin.sql. The updates themselves are
   started by scripts/update_scheduler.py, which reads the schedule and the "run now" requests. */
const REPO = "rohanbyanjankar/rohanbyanjankar.github.io";
const JOBS_URL = "../config/update-jobs.json";
const ADMIN_SQL_URL = "../supabase/migrations/20261230090000_observatory_admin.sql";
const WAKE_SQL_URL = "../supabase/migrations/20261230100000_observatory_wake_scheduler.sql";
const DISPLAY_SQL_URL = "../supabase/migrations/20261230110000_observatory_display.sql";
const PROJECT_CONSOLE = "https://supabase.com/dashboard/project/subseknorsuwopwozgkv";
const FREQUENCIES = [["every_3_hours", "Every 3 hours"], ["every_6_hours", "Every 6 hours"], ["twice_daily", "Twice a day"], ["daily", "Every day"],
  ["every_2_days", "Every 2 days"], ["weekly", "Once a week"], ["paused", "Paused"]];
const WEEK_FROM_MONDAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const NEPAL_MS = 345 * 60000;

const rpc = (name, args) => rest(`/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(args || {}) });
/** The database's own sentence out of an error. */
function reason(err) {
  let why = String(err?.message || err).replace(/^HTTP \d+: /, "");
  try { const j = JSON.parse(why); why = j.error_description || j.msg || j.message || why; }
  catch (e) { const m = why.match(/"(?:message|msg|error_description)":"((?:[^"\\]|\\.)*)"/); if (m) why = m[1].replace(/\\"/g, '"'); }
  return why.slice(0, 260);
}
/** True when the administrator tables or functions have not been installed in the database. */
const notInstalled = (err) => /^HTTP 404|PGRST202|PGRST205|Could not find the (function|table)/.test(String(err?.message || ""));

/** The start times on one Nepali calendar day, in milliseconds on a clock moved to Nepal time. Mirrors scripts/update_scheduler.py. */
function daySlots(s, day) {
  if (s.frequency === "paused") return [];
  const on = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return day * 864e5 + h * 36e5 + m * 6e4; };
  const first = on(s.at), sameDay = (x) => Math.floor(x / 864e5) === day;
  if (s.frequency === "every_3_hours" || s.frequency === "every_6_hours") {
    const step = s.frequency === "every_3_hours" ? 3 : 6, out = [];
    for (let k = -24 / step; k <= 24 / step; k++) if (sameDay(first + k * step * 36e5)) out.push(first + k * step * 36e5);
    return out;
  }
  if (s.frequency === "twice_daily") return [first, s.at2 ? on(s.at2) : first + 12 * 36e5].filter(sameDay).sort((a, b) => a - b);
  if (s.frequency === "every_2_days") return (day + 719163) % 2 === 0 ? [first] : [];
  if (s.frequency === "weekly") return (day + 3) % 7 === Number(s.weekday) ? [first] : [];
  return [first];
}
function nextRun(s, now = Date.now()) {
  const shifted = now + NEPAL_MS, today = Math.floor(shifted / 864e5);
  for (let d = today; d < today + 9; d++) { const hit = daySlots(s, d).find((x) => x > shifted); if (hit) return new Date(hit - NEPAL_MS); }
  return null;
}
function scheduleText(s) {
  if (s.frequency === "paused") return "Paused";
  if (s.frequency === "twice_daily") return `Twice a day, at ${s.at} and ${s.at2 || "12 hours later"}`;
  if (s.frequency === "weekly") return `Once a week, ${WEEK_FROM_MONDAY[s.weekday] || "Monday"} at ${s.at}`;
  if (s.frequency === "every_2_days") return `Every 2 days at ${s.at}`;
  if (s.frequency === "daily") return `Every day at ${s.at}`;
  return `${FREQUENCIES.find((f) => f[0] === s.frequency)?.[1] || s.frequency}, counted from ${s.at}`;
}
const stampOrDash = (iso) => (iso ? nepalStamp(iso).replace(" Nepal time", "") : "");

function renderAdmin() {
  const page = $("#page"), token = store.token;
  const msg = el("div", { role: "status", "aria-live": "polite" });
  const say = (text, kind = "info") => { msg.className = text ? "msg " + kind : ""; msg.textContent = text || ""; if (text) msg.scrollIntoView({ block: "nearest" }); };
  const lead = el("p", { text: "Sign in to run and schedule the data updates, add contributors, approve documents and edit how indicators are described." });
  const body = el("div", {});
  const head = el("div", { class: "head" }, el("div", {}, el("h1", { text: "Administrator" }), lead));
  put(page, head, msg, body);
  const isAdmin = () => store.role === "admin";
  const alive = () => token === store.token;

  // ---------------------------------------------------------------- signing in and out
  const signIn = () => {
    head.style.display = "none";                                   // the sign-in page carries its own heading
    const email = el("input", { class: "input", id: "signin-email", type: "email", name: "email", autocomplete: "username", inputmode: "email", autocapitalize: "none", spellcheck: "false", required: true });
    const password = el("input", { class: "input", id: "signin-password", type: "password", name: "password", autocomplete: "current-password", required: true });
    const reveal = el("button", { type: "button", class: "signin-reveal", "aria-pressed": "false", "aria-controls": "signin-password", text: "Show" });
    reveal.addEventListener("click", () => { const show = password.type === "password"; password.type = show ? "text" : "password"; reveal.textContent = show ? "Hide" : "Show"; reveal.setAttribute("aria-pressed", String(show)); password.focus(); });
    const caps = el("p", { class: "signin-caps", hidden: "", text: "Caps Lock is on." });
    const capsCheck = (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState("CapsLock"); };
    password.addEventListener("keydown", capsCheck); password.addEventListener("keyup", capsCheck); password.addEventListener("blur", () => { caps.hidden = true; });
    const told = el("div", { class: "signin-told", role: "alert" });
    const tell = (text, kind = "error") => { told.className = "signin-told" + (text ? " msg " + kind : ""); told.textContent = text || ""; };
    const go = el("button", { class: "btn primary signin-go", type: "submit", text: "Sign in" });
    const form = el("form", { class: "signin-form", novalidate: "" },
      el("h2", { text: "Sign in" }),
      el("p", { class: "signin-who", text: "For the administrator and the contributors the administrator has added." }),
      told,
      el("div", { class: "signin-field" }, el("label", { for: "signin-email", text: "Email" }), email),
      el("div", { class: "signin-field" }, el("label", { for: "signin-password", text: "Password" }), el("div", { class: "signin-input" }, password, reveal), caps),
      go,
      el("ul", { class: "signin-notes" },
        el("li", { text: "There is no sign-up. Accounts are created by the administrator." }),
        el("li", { text: "Forgotten your password? Ask the administrator to set a new one." }),
        el("li", { text: "Sign-in attempts are recorded." })),
      el("p", { class: "signin-open" }, "Not a contributor? Nothing on the Observatory needs an account. ", el("a", { href: "#/", text: "Go to Nepal today" })));
    const why = (err) => {                                         // what went wrong, in words a person can act on
      const text = String(err?.message || err);
      if (/Invalid login credentials|invalid_grant|invalid_credentials/i.test(text)) return "That email and password do not match an account.";
      if (/not confirmed/i.test(text)) return "This account's email address has not been confirmed yet. Ask the administrator.";
      if (/^HTTP 429|rate limit|too many/i.test(text)) return "Too many tries. Wait a minute, then try again.";
      if (/Failed to fetch|NetworkError|Load failed|timed? ?out/i.test(text)) return "The database could not be reached. Check the connection and try again.";
      if (/neither an administrator/.test(text)) return text;
      return `Sign-in failed. ${reason(err)}`;
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!email.value.trim()) { tell("Enter your email address."); email.focus(); return; }
      if (!email.checkValidity()) { tell("That does not look like an email address."); email.focus(); return; }
      if (!password.value) { tell("Enter your password."); password.focus(); return; }
      go.disabled = true; go.textContent = "Signing in…"; tell("");
      try {
        const session = await fetchJSON(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.value.trim(), password: password.value }) });
        store.session = session;
        let role = null, tools = true;
        try { role = await rpc("observatory_role"); }
        catch (err) {                       // the administrator tools are not installed yet: administrators can still sign in
          if (!notInstalled(err)) throw err;
          tools = false;
          const profile = await rest(`/rest/v1/profiles?id=eq.${encodeURIComponent(session.user.id)}&select=role`);
          role = profile?.[0]?.role === "admin" ? "admin" : null;
        }
        if (role !== "admin" && role !== "contributor") { store.session = null; throw new Error("This account is neither an administrator nor a contributor of the Observatory."); }
        store.role = role; store.tools = tools;
        await loadLive();
        for (const s of store.series.values()) applyOverlay(s, store.live.rows.get(s.id));
        if (!alive()) return;
        say(`Signed in as ${role === "admin" ? "administrator" : "contributor"}.`, "ok");
        renderNav("admin");
        workspace();
      } catch (err) {
        store.session = null; store.role = null;
        tell(why(err));
        go.disabled = false; go.textContent = "Sign in";
        password.focus(); password.select();
      }
    });

    // The other half of the page: what is looked after from this desk, in today's own figures.
    const ledger = el("dl", { class: "signin-ledger" });
    const row = (name, figure, when) => el("div", {}, el("dt", { text: name }), el("dd", { class: "figure", text: figure }), el("dd", { class: "when", text: when || "" }));
    const fill = () => {
      const stamp = (iso) => { const t = iso && nepalStamp(iso); return t ? `refreshed ${t.replace(" Nepal time", "")}` : ""; };
      const indicators = [...store.series.values()].filter((x) => x.active).length, recent = store.recent, arts = store.articles, news = store.news;
      put(ledger,
        indicators ? row("Indicators", fmt(indicators, 0), stamp(store.live.current ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc)) : null,
        recent && recent.total ? row("Publications", fmt(recent.total, 0), stamp(recent.generated_utc)) : null,
        arts && arts.total ? row("Journal articles", fmt(arts.total, 0), stamp(arts.generated_utc)) : null,
        news && news.total ? row("News headlines", fmt(news.last_24_hours || 0, 0), "in the last 24 hours") : null);
    };
    fill();
    Promise.all([store.recent ? null : loadRecent(), store.articles ? null : loadArticleSummary(), store.news ? null : loadNewsLatest()]).then(() => { if (alive() && ledger.isConnected) fill(); });
    const ridge = el("div", { class: "hero-ridge", "aria-hidden": "true" });
    // Two blue blocks, so that on a phone the form can sit between them and be reached without scrolling.
    const intro = el("div", { class: "signin-desk signin-intro" },
      el("h1", { text: "The Observatory's desk" }),
      el("p", { text: "Where the data updates are run and scheduled, documents are approved, indicators are described and NEO Blog is written." }));
    const desk = el("div", { class: "signin-desk signin-care" }, ridge, el("h2", { text: "In its care today" }), ledger);
    prepared("monthly_cpi__overall_inflation", "Monthly").then((data) => {     // the same backdrop as the home page: the path of inflation
      const pts = data.points.slice(-240);
      if (!alive() || !ridge.isConnected || pts.length < 24) return;
      const W = 1200, H = 120, vs = pts.map((p) => p.value), lo = Math.min(...vs), hi = Math.max(...vs);
      const d = pts.map((p, i) => `${i ? "L" : "M"}${(i * W / (pts.length - 1)).toFixed(1)},${(8 + (hi - p.value) * (H - 16) / (hi - lo || 1)).toFixed(1)}`).join("");
      const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none" });
      svg.append(svgEl("path", { d: `${d}L${W},${H}L0,${H}Z`, class: "fill" }), svgEl("path", { d, class: "line", "vector-effect": "non-scaling-stroke" }));
      put(ridge, svg);
      desk.append(el("span", { class: "hero-credit", text: `Backdrop: consumer price inflation, ${pts[0].label.replace("Mid-", "")} to ${pts[pts.length - 1].label.replace("Mid-", "")}` }));
    }).catch(() => {});
    put(body, el("section", { class: "signin" }, intro, form, desk));
    if (!store.live.reachable) tell("The database cannot be reached right now, so signing in will not work.", "warn");
    if (window.matchMedia("(min-width: 900px) and (pointer: fine)").matches) email.focus({ preventScroll: true });
  };
  const signOut = () => {
    const access = store.session?.access_token;
    if (access) fetch(`${API}/auth/v1/logout`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${access}` } }).catch(() => {});
    store.session = null; store.role = null;
    say("Signed out.", "info");
    renderNav("admin");
    signIn();
  };

  const copyButton = (url, text, done) => {
    const copy = el("button", { class: "btn primary", type: "button", text });
    copy.addEventListener("click", async () => {
      try {
        const parts = [];
        for (const one of [].concat(url)) {                     // one script, or several to be run in this order
          const response = await fetch(one, { cache: "no-cache" });
          if (!response.ok) throw new Error("not found");
          parts.push(await response.text());
        }
        await navigator.clipboard.writeText(parts.join("\n\n"));
        say(done, "ok");
      } catch (e) { say("The script could not be copied here. Open it with “View the script” and copy it from there.", "warn"); }
    });
    return copy;
  };
  /** Shown to an administrator until the database script has been run. */
  const setupCard = () => {
    const copy = copyButton([ADMIN_SQL_URL, DISPLAY_SQL_URL], "Copy the script", "The script is copied. Paste it into the SQL Editor, press Run, then reload this page.");
    return el("div", { class: "card setup" }, el("h3", { text: "One step is left: run the database script" }),
      el("p", { text: "Run now, schedules, contributors, added documents, the site notice and the activity log keep their settings in the database. The script that creates them has to be run once by the owner of the database; it changes no existing table or account." }),
      el("ol", {}, el("li", { text: "Copy the script." }), el("li", { text: "Open the SQL Editor of the database project, paste it and press Run." }), el("li", { text: "Reload this page and sign in again." })),
      el("div", { class: "row-gap" }, copy, el("a", { class: "btn", href: ADMIN_SQL_URL, target: "_blank", rel: "noopener", text: "View the script" }),
        el("a", { class: "btn", href: `${PROJECT_CONSOLE}/sql/new`, target: "_blank", rel: "noopener", text: "Open the SQL Editor" })),
      el("p", { class: "note", text: "Until then the updates keep to their usual schedule, and each can be started from its page on GitHub." }));
  };
  /** GitHub starts timed workflows late; the database can wake the scheduler instead. Shown until that is set up. */
  const wakeCard = (wake) => el("div", { class: "card setup", style: "margin-top:14px" }, el("h3", { text: wake && wake.token ? "Finish the wake-up" : "Make updates start on time (optional)" }),
    el("p", { text: "The scheduler is a GitHub workflow. GitHub is asked to start it every ten minutes, but it starts timed workflows late when it is busy, by hours at times, and now and then not at all. The database can wake the scheduler instead: every ten minutes, and at once when you press Run now." }),
    el("ol", {}, el("li", {}, "At GitHub, create a fine-grained access token for this repository only, with the single permission Actions: Read and write. ",
        el("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener", text: "Open GitHub's token page" }), "."),
      el("li", { text: "Store the token in the database's vault with the one line given at the top of the wake-up script. The token never passes through this page." }),
      el("li", { text: "Run the wake-up script in the SQL Editor, then press Refresh here." })),
    el("div", { class: "row-gap" }, copyButton(WAKE_SQL_URL, "Copy the wake-up script", "The wake-up script is copied. Its first lines say how to store the token; then paste the script into the SQL Editor and press Run."),
      el("a", { class: "btn", href: WAKE_SQL_URL, target: "_blank", rel: "noopener", text: "View the script" }),
      el("a", { class: "btn", href: `${PROJECT_CONSOLE}/sql/new`, target: "_blank", rel: "noopener", text: "Open the SQL Editor" })),
    el("p", { class: "note", text: "Without it everything still works: updates start at the scheduler's next look, and “On GitHub” starts one at once for whoever is signed in to GitHub as the owner." }));

  // ---------------------------------------------------------------- updates: status, run now, schedule
  const panelUpdates = async (host) => {
    put(host, el("div", { class: "empty", text: "Reading the update jobs…" }));
    let config;
    try { config = await fetchJSON(JOBS_URL, { cache: "no-cache" }); }
    catch (e) { put(host, el("div", { class: "msg error", text: "The list of update jobs could not be read." })); return; }
    const can = isAdmin() && store.tools;
    let saved = {}, requests = [], wake = null;      // wake: null until the wake-up script is installed
    const runs = {};
    // GitHub answers 60 such questions an hour from one internet address (an office shares one), and this table asks one
    // for each update. So what it last said is kept in the browser: it is shown again within two minutes without asking,
    // and it stands in, marked with its time, when GitHub refuses.
    const RUNS_KEY = "neoRunStates";
    const kept = () => { try { return JSON.parse(localStorage.getItem(RUNS_KEY)) || {}; } catch (e) { return {}; } };
    let runsAsOf = 0, runsRefused = "";
    const read = async (again = false) => {
      const before = kept(), files = [...config.jobs.map((j) => [j.key, j.workflow]), ["scheduler", "update-scheduler.yml"]];
      const recent = before.at && Date.now() - before.at < (again ? 30 : 120) * 1000 && files.every(([key]) => key in (before.runs || {}));
      runsRefused = "";
      const tasks = recent ? [] : files.map(async ([key, file]) => {
        try {
          const r = (await fetchJSON(`https://api.github.com/repos/${REPO}/actions/workflows/${file}/runs?per_page=1`, { headers: { Accept: "application/vnd.github+json" } }, 15000)).workflow_runs?.[0] || null;
          runs[key] = r && { status: r.status, conclusion: r.conclusion, created_at: r.created_at, run_started_at: r.run_started_at, updated_at: r.updated_at, html_url: r.html_url };
        } catch (e) { runs[key] = undefined; runsRefused = /rate limit|HTTP 403|HTTP 429/i.test(String(e.message)) ? "limit" : runsRefused || "other"; }
      });
      if (recent) { Object.assign(runs, before.runs); runsAsOf = before.at; }
      tasks.push(Promise.resolve());
      if (store.tools) tasks.push(rest("/rest/v1/observatory_jobs?select=job,frequency,at_time,at_time_2,weekday,updated_at,updated_by").then((rows) => { saved = Object.fromEntries((rows || []).map((r) => [r.job, r])); }).catch(() => {}));
      if (can) tasks.push(rest("/rest/v1/observatory_run_requests?select=id,job,requested_email,requested_at,status,note,run_url&order=requested_at.desc&limit=10").then((rows) => { requests = rows || []; }).catch(() => {}));
      if (can) tasks.push(rpc("observatory_wake_status").then((w) => { wake = w || null; }).catch(() => { wake = null; }));
      await Promise.all(tasks);
      if (!recent) {
        const missing = files.filter(([key]) => runs[key] === undefined);
        for (const [key] of missing) if (before.runs && key in before.runs) runs[key] = before.runs[key];      // what GitHub said last time
        runsAsOf = missing.length ? (before.at || 0) : Date.now();
        if (!missing.length) { try { localStorage.setItem(RUNS_KEY, JSON.stringify({ at: runsAsOf, runs: Object.fromEntries(files.map(([key]) => [key, runs[key]])) })); } catch (e) { /* private mode */ } }
      }
    };
    /** True when the database wakes the scheduler and GitHub accepted the last wake-up (or none has been answered yet). */
    const prompt = () => !!(wake && wake.token && wake.timer && (wake.last_answer === null || wake.last_answer === undefined || wake.last_answer === 204));
    const setting = (job) => { const r = saved[job.key]; return { frequency: r?.frequency || job.frequency, at: r?.at_time || job.at, at2: r?.at_time_2 || job.at2 || null, weekday: r?.weekday ?? job.weekday ?? 0 }; };
    const label = (key) => config.jobs.find((j) => j.key === key)?.label || key;
    const pill = (run, file) => {
      // Not read and nothing kept: GitHub's own badge for the workflow still shows whether its last run passed.
      if (run === undefined) return file ? el("img", { class: "run-badge", src: `https://github.com/${REPO}/actions/workflows/${file}/badge.svg`, alt: "State of the last run, from GitHub", height: "20", loading: "lazy" }) : el("span", { class: "pill", text: "Not read" });
      if (!run) return el("span", { class: "pill", text: "Never run" });
      const done = run.status === "completed";
      const [text, kind] = !done ? ["Running", "run"] : run.conclusion === "success" ? ["Succeeded", "ok"] : run.conclusion === "failure" ? ["Failed", "bad"] : [run.conclusion === "cancelled" ? "Cancelled" : "Ended", ""];
      return el("span", { class: "pill " + kind, text });
    };
    const took = (run) => { const a = new Date(run.run_started_at || run.created_at), b = new Date(run.updated_at); const m = Math.round((b - a) / 60000); return run.status === "completed" && m >= 0 ? (m < 1 ? "under a minute" : `${m} min`) : ""; };

    const draw = () => {
      if (!alive()) return;
      const unread = Object.values(runs).some((r) => r === undefined);
      const rows = config.jobs.map((job) => {
        const now = setting(job), run = runs[job.key];
        const next = el("td", { class: "when", "data-label": "Next start" });
        const showNext = (s) => { const n = nextRun(s); put(next, n ? stampOrDash(n.toISOString()) : "Paused"); };
        showNext(now);
        let schedule;
        if (can) {
          const freq = el("select", { "aria-label": `How often: ${job.label}` }, FREQUENCIES.map(([v, t]) => el("option", { value: v, text: t })));
          const t1 = el("input", { class: "input time", type: "time", required: true, "aria-label": `Start time in Nepal: ${job.label}` });
          const t2 = el("input", { class: "input time", type: "time", "aria-label": `Second start time in Nepal: ${job.label}` });
          const day = el("select", { "aria-label": `Day of the week: ${job.label}` }, WEEK_FROM_MONDAY.map((d, i) => el("option", { value: String(i), text: d })));
          const save = el("button", { class: "btn primary", type: "button", text: "Save" });
          freq.value = now.frequency; t1.value = now.at; t2.value = now.at2 || "17:00"; day.value = String(now.weekday);
          const picked = () => ({ frequency: freq.value, at: t1.value || now.at, at2: freq.value === "twice_daily" ? t2.value : null, weekday: Number(day.value) });
          const sync = () => {
            t1.hidden = freq.value === "paused"; t2.hidden = freq.value !== "twice_daily"; day.hidden = freq.value !== "weekly";
            const p = picked(), s = setting(job);
            save.hidden = p.frequency === s.frequency && p.at === s.at && (p.at2 || null) === (p.frequency === "twice_daily" ? s.at2 : null) && (p.frequency !== "weekly" || p.weekday === s.weekday);
          };
          for (const part of [freq, t1, t2, day]) part.addEventListener("change", sync);
          save.addEventListener("click", async () => {
            const p = picked();
            save.disabled = true;
            try {
              await rpc("observatory_set_schedule", { p_job: job.key, p_frequency: p.frequency, p_at: p.at, p_at2: p.at2, p_weekday: p.weekday });
              saved[job.key] = { job: job.key, frequency: p.frequency, at_time: p.at, at_time_2: p.at2, weekday: p.weekday };
              const n = nextRun(p);
              say(`${job.label}: ${scheduleText(p).toLowerCase()}, Nepal time. ${n ? `Next start ${nepalStamp(n.toISOString())}.` : "No runs will start until you choose a frequency again."}`, "ok");
              showNext(p);
            } catch (err) { say(`The schedule was not saved. ${reason(err)}`, "error"); }
            save.disabled = false; sync();
          });
          sync();
          schedule = el("div", { class: "sched" }, freq, day, t1, t2, save);
        } else schedule = scheduleText(now);
        const go = can ? el("button", { class: "btn", type: "button", text: "Run now" }) : null;
        if (go) go.addEventListener("click", async () => {
          go.disabled = true;
          try {
            const r = await rpc("observatory_request_run", { p_job: job.key });
            say(r?.already ? `${job.label}: a run is already waiting to start.` : prompt() ? `${job.label}: run requested and the scheduler is woken. It starts within a minute or two; press Refresh to follow it.`
              : `${job.label}: run requested. It starts at the scheduler's next look, which GitHub may delay, by hours at times. To start it at once use “On GitHub”, or set up the wake-up below.`, "ok");
            requests = await rest("/rest/v1/observatory_run_requests?select=id,job,requested_email,requested_at,status,note,run_url&order=requested_at.desc&limit=10").catch(() => requests);
            draw();
          } catch (err) { say(`${job.label} was not started. ${reason(err)}`, "error"); go.disabled = false; }
        });
        return el("tr", {}, el("th", { scope: "row" }, job.label, el("small", { text: job.what })),
          el("td", { "data-label": "Schedule" }, schedule),
          el("td", { class: "when", "data-label": "Last run" }, pill(run, job.workflow), run ? [el("span", { text: ` ${stampOrDash(run.run_started_at || run.created_at)}` }), took(run) ? el("small", { text: `took ${took(run)}` }) : null] : null),
          next,
          el("td", { class: "acts" }, go, run ? el("a", { class: "btn quiet", href: run.html_url, target: "_blank", rel: "noopener", text: "Log" }) : null,
            el("a", { class: "btn quiet", href: `https://github.com/${REPO}/actions/workflows/${job.workflow}`, target: "_blank", rel: "noopener", text: "On GitHub" })));
      });
      const look = runs.scheduler, lookAge = look ? (Date.now() - new Date(look.run_started_at || look.created_at)) / 60000 : null;
      const health = look === undefined ? null
        : !look ? el("div", { class: "msg warn", text: "The scheduler has not run yet. It starts by itself within ten minutes of being published." })
        : look.status === "completed" && look.conclusion === "failure" ? el("div", { class: "msg error" }, "The scheduler's last look failed, so scheduled runs may not start. ", el("a", { href: look.html_url, target: "_blank", rel: "noopener", text: "Open its log" }), ".")
        : lookAge > 50 ? el("div", { class: "msg warn" }, `The scheduler last looked ${lookAge > 150 ? `${Math.round(lookAge / 60)} hours` : `${Math.round(lookAge)} minutes`} ago, at ${nepalStamp(look.run_started_at || look.created_at)}. `,
            prompt() ? "The database's wake-ups are not getting through; open the scheduler's page on GitHub." : "GitHub is starting it late. Updates that are due start at its next look; “On GitHub” starts one at once.")
        : el("p", { class: "note", style: "margin:0 0 10px", text: `The scheduler last looked at ${nepalStamp(look.run_started_at || look.created_at)}. ${prompt() ? "The database wakes it every ten minutes, and at once after Run now." : "GitHub is asked to start it every ten minutes."} All times are Nepal time.` });
      const refused = wake && wake.token && [401, 403, 404, 422].includes(wake.last_answer)
        ? el("div", { class: "msg error", text: `GitHub refused the last wake-up (answer ${wake.last_answer}). The stored token is wrong, has expired, or lacks the permission Actions: Read and write for this repository. Create a new one and replace it as the wake-up script describes.` }) : null;
      const refresh = el("button", { class: "btn", type: "button", text: "Refresh" });
      refresh.addEventListener("click", async () => { refresh.disabled = true; await read(true); draw(); });
      const all = can ? el("button", { class: "btn", type: "button", text: "Run every update now" }) : null;
      if (all) all.addEventListener("click", async () => {
        if (!confirm(`Start all ${config.jobs.length} updates? They read the source sites again and take up to an hour in all.`)) return;
        all.disabled = true;
        const failed = [];
        for (const job of config.jobs) { try { await rpc("observatory_request_run", { p_job: job.key }); } catch (err) { failed.push(`${job.label}: ${reason(err)}`); } }
        say(failed.length ? `Some updates were not requested. ${failed.join(" ")}` : prompt() ? "All updates are requested and start within a minute or two." : "All updates are requested and start at the scheduler's next look.", failed.length ? "warn" : "ok");
        await read(); draw();
      });
      put(host,
        isAdmin() && !store.tools ? setupCard() : null,
        health, refused,
        runsRefused ? el("div", { class: "msg warn", text: `${runsRefused === "limit" ? "GitHub has stopped answering about the last runs for now: it allows 60 questions an hour from one internet address, which a whole office shares, and that allowance is used up. It opens again within the hour." : "GitHub could not be reached for the state of the last runs."} The updates themselves are not affected and keep to their schedule. ${runsAsOf && !unread ? `The table shows what GitHub said at ${nepalStamp(new Date(runsAsOf).toISOString())}.` : "Where nothing was kept from an earlier look, GitHub's own badge shows whether the last run passed; “On GitHub” opens the run."}` }) : null,
        el("div", { class: "card flush" },
          el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Data updates" }),
            el("div", { class: "sub", text: can ? "Start an update, or change how often and when it runs." : isAdmin() ? "The usual schedule is in force." : "When each part of the site was last updated." })),
            el("div", { class: "card-actions" }, all, refresh)),
          el("div", { class: "table-wrap" }, el("table", { class: "flat updates" },
            el("thead", {}, el("tr", {}, ["Update", "Schedule", "Last run", "Next start", ""].map((t) => el("th", { scope: "col", text: t })))),
            el("tbody", {}, rows)))),
        can && requests.length ? el("div", { class: "card flush", style: "margin-top:14px" },
          el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Run now requests" }), el("div", { class: "sub", text: "The last ten, newest first." }))),
          el("div", { class: "table-wrap" }, el("table", { class: "flat" },
            el("thead", {}, el("tr", {}, ["Asked", "Update", "By", "State", "Note"].map((t) => el("th", { scope: "col", text: t })))),
            el("tbody", {}, requests.map((r) => el("tr", {}, el("td", { class: "when", text: stampOrDash(r.requested_at) }), el("td", { text: label(r.job) }), el("td", { text: r.requested_email || "" }),
              el("td", {}, el("span", { class: "pill " + ({ queued: "run", started: "ok", failed: "bad" }[r.status] || ""), text: { queued: "Waiting", started: "Started", skipped: "Skipped", expired: "Dropped", failed: "Not started" }[r.status] || r.status })),
              el("td", {}, r.note || (r.status === "queued" ? "Starts at the scheduler's next look." : ""), /^https:\/\/github\.com\//.test(r.run_url || "") ? [" ", el("a", { href: r.run_url, target: "_blank", rel: "noopener", text: "Open" })] : null))))))) : null,
        can && !prompt() ? wakeCard(wake) : null);
    };
    await read();
    draw();
  };

  // ---------------------------------------------------------------- indicators
  const panelIndicators = (host) => {
    let chosen = null;
    const admin = isAdmin();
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
    const field = (text, input, hint) => el("div", { class: "field" }, el("label", { text }), input, hint ? el("div", { class: "note", style: "margin-top:3px", text: hint }) : null);
    const form = el("form", { class: "card form" }, field("Name shown to the public", f.name, "The source identifier never changes."), source, field("Definition", f.desc),
      el("div", { class: "two" }, field("Review status", f.review), field("Review note", f.note)),
      admin ? el("div", { class: "two" }, field("Data nature", f.nature, "Automatic uses the pipeline's classification."), field("Value type", f.type)) : null,
      field("Extra search words", f.terms), el("div", { class: "row-gap" }, el("button", { class: "btn primary", type: "submit", text: "Save changes" }), admin ? [hide, restore] : null));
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
    /** Save through the checked, logged functions; before they are installed an administrator writes the row directly, as before. */
    const store_ = async (changes, done) => {
      if (!chosen) return;
      try {
        if (store.tools) {
          if ("display_name" in changes) await rpc("observatory_edit_indicator", { p_id: chosen.id, p_name: changes.display_name, p_description: changes.description, p_terms: changes.search_terms, p_review: changes.review_status, p_note: changes.review_note });
          const treatment = admin && ("data_nature" in changes) && (changes.data_nature !== (chosen.data_nature || "auto") || changes.variable_type !== (chosen.variable_type || "numerical"));
          if (admin && ("is_active" in changes || treatment)) await rpc("observatory_admin_indicator", { p_id: chosen.id, p_active: "is_active" in changes ? changes.is_active : null, p_nature: treatment ? changes.data_nature : null, p_type: treatment ? changes.variable_type : null });
        } else {
          await rest(`/rest/v1/macro_series?id=eq.${encodeURIComponent(chosen.id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...changes, metadata_updated_at: new Date().toISOString() }) });
        }
        Object.assign(chosen, changes);
        const s = store.series.get(chosen.id);
        if (s) applyOverlay(s, chosen);
        say(done, "ok"); edit(chosen.id);
      } catch (err) { say(`The change was not saved. ${reason(err)}`, "error"); }
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!f.name.value.trim()) { say("The name cannot be blank.", "error"); return; }
      const changes = { display_name: f.name.value.trim(), description: f.desc.value.trim(), search_terms: f.terms.value.trim(), review_status: f.review.value, review_note: f.note.value.trim() };
      if (admin) Object.assign(changes, { data_nature: f.nature.value, variable_type: f.type.value });
      store_(changes, "Changes saved.");
    });
    hide.addEventListener("click", () => { if (confirm("Hide this indicator from the public pages? Its observations are kept and it can be shown again.")) store_({ is_active: false }, "The indicator is now hidden from the public pages."); });
    restore.addEventListener("click", () => store_({ is_active: true }, "The indicator is shown on the public pages again."));
    find.addEventListener("input", drawList);
    only.addEventListener("change", drawList);
    form.hidden = true;
    put(host, el("div", { class: "admin-grid" }, el("div", { class: "card" }, find, el("div", { style: "margin-top:8px" }, only), listBox), form));
    drawList();
  };

  // ---------------------------------------------------------------- documents added by hand
  const panelDocuments = async (host) => {
    if (!store.tools) { put(host, setupCard()); return; }
    const admin = isAdmin();
    const f = { title: el("input", { class: "input", required: true, maxlength: "400" }), en: el("input", { class: "input", maxlength: "400" }),
      agency: el("select", {}, [...Object.entries(AGENCY_NAMES).filter(([k]) => k !== "Other"), ["", "Another publisher"]].map(([v, t]) => el("option", { value: v, text: t }))),
      other: el("input", { class: "input", maxlength: "120", placeholder: "Name of the publisher" }), category: el("input", { class: "input", maxlength: "120", placeholder: "For example: Reports" }),
      date: el("input", { class: "input", type: "date" }), url: el("input", { class: "input", type: "url", required: true, maxlength: "1000", placeholder: "https://" }) };
    const field = (text, input, hint) => el("div", { class: "field" }, el("label", { text }), input, hint ? el("div", { class: "note", style: "margin-top:3px", text: hint }) : null);
    const otherField = field("Publisher", f.other);
    const send = el("button", { class: "btn primary", type: "submit", text: admin ? "Add the document" : "Send for approval" });
    const form = el("form", { class: "card form" }, el("h3", { class: "form-title", text: "Add a document the collectors missed" }),
      field("Title, as the publisher wrote it", f.title), field("English name", f.en, "Only when the title is in Nepali."),
      el("div", { class: "two" }, field("Published by", f.agency), otherField), el("div", { class: "two" }, field("Category", f.category), field("Date published", f.date)),
      field("Web address of the document or its page", f.url), el("div", { class: "row-gap" }, send),
      el("p", { class: "note", style: "margin:0", text: admin ? "It joins the Publications page at the next publications update; start one from Updates to see it sooner." : "An administrator reads it first. Once approved it joins the Publications page at the next publications update." }));
    const syncOther = () => { otherField.hidden = f.agency.value !== ""; f.other.required = f.agency.value === ""; };
    f.agency.addEventListener("change", syncOther); syncOther();
    const listHost = el("div", {});
    const list = async () => {
      let rows;
      try { rows = await rest("/rest/v1/observatory_publications?select=id,title,title_en,agency,category,published,url,status,submitted_email,submitted_at,note&order=submitted_at.desc&limit=200"); }
      catch (err) { put(listHost, el("div", { class: "msg error", text: `The list could not be read. ${reason(err)}` })); return; }
      if (!alive()) return;
      const act = (row, status, text, cls = "") => { const b = el("button", { class: "btn " + cls, type: "button", text }); b.addEventListener("click", async () => {
        b.disabled = true;
        try { await rpc("observatory_review_publication", { p_id: row.id, p_status: status }); say(status === "approved" ? "Approved. It joins the Publications page at the next publications update." : status === "rejected" ? "Rejected. It will not be shown." : "Moved back to waiting.", "ok"); list(); }
        catch (err) { say(`Not changed. ${reason(err)}`, "error"); b.disabled = false; } }); return b; };
      const waiting = rows.filter((r) => r.status === "pending").length;
      put(listHost, el("div", { class: "card flush", style: "margin-top:14px" },
        el("div", { class: "card-head" }, el("div", {}, el("h3", { text: admin ? "Documents added by hand" : "Documents you have sent" }),
          el("div", { class: "sub", text: rows.length ? `${rows.length} in all${waiting ? `; ${waiting} waiting for approval` : ""}` : "None yet." }))),
        rows.length ? el("div", { class: "table-wrap" }, el("table", { class: "flat" },
          el("thead", {}, el("tr", {}, ["Document", "Publisher", "Published", admin ? "Sent by" : null, "State", admin ? "" : null].filter((t) => t !== null).map((t) => el("th", { scope: "col", text: t })))),
          el("tbody", {}, rows.map((r) => el("tr", {},
            el("td", {}, el("a", { href: /^https?:\/\//.test(r.url) ? r.url : "#", target: "_blank", rel: "noopener noreferrer", text: r.title }), r.title_en ? el("small", { text: r.title_en }) : null),
            el("td", {}, AGENCY_NAMES[r.agency] || r.agency, r.category ? el("small", { text: r.category }) : null), el("td", { class: "when", text: r.published || "" }),
            admin ? el("td", {}, r.submitted_email || "", el("small", { text: stampOrDash(r.submitted_at) })) : null,
            el("td", {}, el("span", { class: "pill " + ({ pending: "run", approved: "ok", rejected: "bad" }[r.status] || ""), text: { pending: "Waiting", approved: "Approved", rejected: "Rejected" }[r.status] || r.status })),
            admin ? el("td", { class: "acts" }, r.status !== "approved" ? act(r, "approved", "Approve") : null, r.status !== "rejected" ? act(r, "rejected", r.status === "approved" ? "Take down" : "Reject", "danger") : null) : null))))) : null));
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      send.disabled = true;
      try {
        const r = await rpc("observatory_submit_publication", { p_title: f.title.value, p_title_en: f.en.value || null, p_agency: f.agency.value || f.other.value, p_category: f.category.value || null, p_published: f.date.value || null, p_url: f.url.value });
        say(r?.status === "approved" ? "Added. It joins the Publications page at the next publications update." : "Sent. An administrator will read it.", "ok");
        for (const k of ["title", "en", "other", "category", "date", "url"]) f[k].value = "";
        list();
      } catch (err) { say(`Not added. ${reason(err)}`, "error"); }
      send.disabled = false;
    });
    put(host, form, listHost);
    list();
  };

  // ---------------------------------------------------------------- contributors
  const panelPeople = async (host) => {
    if (!store.tools) { put(host, setupCard()); return; }
    const email = el("input", { class: "input", type: "email", required: true, placeholder: "name@example.org", autocomplete: "off" });
    const name = el("input", { class: "input", maxlength: "120", placeholder: "As it should appear" });
    const credit = el("input", { type: "checkbox", id: "creditBox" });
    const add = el("button", { class: "btn primary", type: "submit", text: "Add contributor" });
    const field = (text, input) => el("div", { class: "field" }, el("label", { text }), input);
    const form = el("form", { class: "card form" }, el("h3", { class: "form-title", text: "Add a contributor" }),
      el("p", { class: "note", style: "margin:0" }, "A contributor signs in on this page with their own account. They can improve the names, definitions and search words of indicators and propose documents for your approval. They cannot start updates, change schedules, hide indicators, approve documents or add people."),
      el("div", { class: "two" }, field("Email address of their account", email), field("Name", name)),
      el("label", { class: "check", for: "creditBox" }, credit, " Show this name in the site's credits, in the footer"),
      el("div", { class: "row-gap" }, add, el("a", { class: "btn", href: `${PROJECT_CONSOLE}/auth/users`, target: "_blank", rel: "noopener", text: "Open the list of accounts" })),
      el("p", { class: "note", style: "margin:0", text: "The person needs an account in the database first: create or invite it in the list of accounts, then add its email address here. Accounts are never created from this page. Add only accounts you created or invited yourself, and remember that an account can read whatever the database lets any signed-in account read." }));
    const listHost = el("div", {});
    const list = async () => {
      let rows;
      try { rows = await rest("/rest/v1/observatory_members?select=user_id,email,name,credit,active,added_by,added_at&order=added_at.asc"); }
      catch (err) { put(listHost, el("div", { class: "msg error", text: `The list could not be read. ${reason(err)}` })); return; }
      if (!alive()) return;
      const change = (row, patch, done) => async () => {
        try { await rpc("observatory_update_contributor", { p_user: row.user_id, p_name: row.name, p_credit: row.credit, p_active: row.active, ...patch }); say(done, "ok"); list(); loadPublic(); }
        catch (err) { say(`Not changed. ${reason(err)}`, "error"); }
      };
      const button = (text, fn, cls = "") => { const b = el("button", { class: "btn " + cls, type: "button", text }); b.addEventListener("click", fn); return b; };
      put(listHost, el("div", { class: "card flush", style: "margin-top:14px" },
        el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Contributors" }), el("div", { class: "sub", text: rows.length ? `${rows.filter((r) => r.active).length} active of ${rows.length}` : "None yet. Administrators are not listed here: they are the accounts whose profile role is admin." }))),
        rows.length ? el("div", { class: "table-wrap" }, el("table", { class: "flat" },
          el("thead", {}, el("tr", {}, ["Name", "Account", "In the credits", "State", "Added", ""].map((t) => el("th", { scope: "col", text: t })))),
          el("tbody", {}, rows.map((r) => el("tr", {}, el("td", { text: r.name || "" }), el("td", { text: r.email }), el("td", { text: r.credit ? "Yes" : "No" }),
            el("td", {}, el("span", { class: "pill " + (r.active ? "ok" : ""), text: r.active ? "Active" : "Paused" })), el("td", { class: "when" }, stampOrDash(r.added_at), r.added_by ? el("small", { text: `by ${r.added_by}` }) : null),
            el("td", { class: "acts" }, button(r.credit ? "Remove from credits" : "Show in credits", change(r, { p_credit: !r.credit }, r.credit ? "The name is no longer in the credits." : "The name is now in the credits.")),
              button(r.active ? "Pause" : "Resume", change(r, { p_active: !r.active }, r.active ? "Paused: this account can no longer contribute." : "Resumed.")),
              button("Remove", async () => { if (!confirm(`Remove ${r.email} from the contributors? Their account stays; only the contributor role goes.`)) return;
                try { await rpc("observatory_remove_contributor", { p_user: r.user_id }); say("Removed.", "ok"); list(); loadPublic(); } catch (err) { say(`Not removed. ${reason(err)}`, "error"); } }, "danger"))))))) : null));
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      add.disabled = true;
      try {
        await rpc("observatory_add_contributor", { p_email: email.value, p_name: name.value || null, p_credit: credit.checked });
        say(`${email.value.trim()} is now a contributor and can sign in on this page.`, "ok");
        email.value = ""; name.value = ""; credit.checked = false;
        list(); loadPublic();
      } catch (err) { say(`Not added. ${reason(err)}`, "error"); }
      add.disabled = false;
    });
    put(host, form, listHost);
    list();
  };

  // ---------------------------------------------------------------- site notice
  const panelNotice = async (host) => {
    if (!store.tools) { put(host, setupCard()); return; }
    put(host, el("div", { class: "empty", text: "Reading the notice…" }));
    let now = null;
    try { now = (await rest("/rest/v1/observatory_settings?key=eq.notice&select=value,updated_at,updated_by"))?.[0] || null; } catch (e) { /* none set */ }
    if (!alive()) return;
    const text = el("textarea", { rows: "3", maxlength: "300", placeholder: "For example: NRB has delayed this month's tables; figures are to mid-November." });
    const kind = el("select", {}, el("option", { value: "info", text: "Information" }), el("option", { value: "warning", text: "Warning" }));
    const until = el("input", { class: "input", type: "date" });
    const left = el("span", { class: "note" });
    text.value = now?.value?.text || ""; kind.value = now?.value?.kind === "warning" ? "warning" : "info";
    if (now?.value?.until) until.value = new Date(new Date(now.value.until).getTime() + NEPAL_MS).toISOString().slice(0, 10);
    const count = () => { left.textContent = `${text.value.length} of 300 characters`; };
    text.addEventListener("input", count); count();
    const field = (label, input, hint) => el("div", { class: "field" }, el("label", { text: label }), input, hint ? el("div", { class: "note", style: "margin-top:3px", text: hint }) : null);
    const save = el("button", { class: "btn primary", type: "submit", text: "Show the notice" });
    const clear = el("button", { class: "btn danger", type: "button", text: "Remove the notice" });
    const put_ = async (value, done) => {
      try {
        // "until" is the end of that day in Nepal
        const end = value && until.value ? new Date(Date.parse(`${until.value}T23:59:59Z`) - NEPAL_MS).toISOString() : null;
        await rpc("observatory_set_notice", { p_text: value, p_kind: kind.value, p_until: end });
        say(done, "ok");
        await loadPublic();
        panelNotice(host);
      } catch (err) { say(`Not saved. ${reason(err)}`, "error"); }
    };
    const form = el("form", { class: "card form" }, el("h3", { class: "form-title", text: "Notice shown at the top of every page" }),
      field("Text", text), left, el("div", { class: "two" }, field("Kind", kind), field("Show until the end of", until, "Leave empty to show it until you remove it.")),
      el("div", { class: "row-gap" }, save, now?.value?.text ? clear : null),
      now?.value?.text ? el("p", { class: "note", style: "margin:0", text: `In force since ${nepalStamp(now.updated_at)}${now.updated_by ? `, set by ${now.updated_by}` : ""}.` }) : el("p", { class: "note", style: "margin:0", text: "No notice is shown now." }));
    form.addEventListener("submit", (e) => { e.preventDefault(); if (!text.value.trim()) { say("Write the notice first.", "error"); return; } put_(text.value.trim(), "The notice is now shown on every page."); });
    clear.addEventListener("click", () => put_("", "The notice is removed."));
    put(host, form);
  };

  // ---------------------------------------------------------------- display: how long things are marked New
  const panelDisplay = (host) => {
    if (!store.tools) { put(host, setupCard()); return; }
    const ready = !store.public || "display" in store.public;      // an earlier database script answers without "display"
    const pubs = el("input", { class: "input", type: "number", min: "1", max: "30", step: "1", required: true, inputmode: "numeric", style: "width:110px" });
    const arts = el("input", { class: "input", type: "number", min: "1", max: "90", step: "1", required: true, inputmode: "numeric", style: "width:110px" });
    pubs.value = String(newDays()); arts.value = String(newDaysArticles());
    const field = (label, input, hint) => el("div", { class: "field" }, el("label", { text: label }), input, el("div", { class: "note", style: "margin-top:3px", text: hint }));
    const save = el("button", { class: "btn primary", type: "submit", text: "Save" });
    const more = el("div", {});
    const needScript = () => put(more, el("div", { class: "card setup", style: "margin-top:14px" }, el("h3", { text: "One short script is needed for this setting" }),
      el("p", { text: "The periods are kept in the database so that every visitor's page reads them. Run this script once in the SQL Editor; it adds one function and changes nothing else. Until then the site uses 7 days for both." }),
      el("div", { class: "row-gap" }, copyButton(DISPLAY_SQL_URL, "Copy the script", "The script is copied. Paste it into the SQL Editor, press Run, then reload this page."),
        el("a", { class: "btn", href: DISPLAY_SQL_URL, target: "_blank", rel: "noopener", text: "View the script" }),
        el("a", { class: "btn", href: `${PROJECT_CONSOLE}/sql/new`, target: "_blank", rel: "noopener", text: "Open the SQL Editor" }))));
    const form = el("form", { class: "card form" }, el("h3", { class: "form-title", text: "How long things are marked New" }),
      el("div", { class: "two" },
        field("Publications and data releases: days", pubs, "1 to 30. Counted from the day a document was published, or first seen if it carries no date."),
        field("Journal articles: days", arts, "1 to 90. Counted from the day the article's DOI was registered, since issue dates run ahead or behind.")),
      el("div", { class: "row-gap" }, save),
      el("p", { class: "note", style: "margin:0", text: "The red New mark, the counts beside Publications and Journal articles in the menu, the New publications box on the home page and the New filters all follow these periods, for every visitor." }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const a = Number(pubs.value), b = Number(arts.value);
      if (!Number.isInteger(a) || a < 1 || a > 30 || !Number.isInteger(b) || b < 1 || b > 90) { say("Give whole numbers: 1 to 30 days for publications and releases, 1 to 90 for journal articles.", "error"); return; }
      save.disabled = true;
      try {
        await rpc("observatory_set_display", { p_new_days: a, p_new_days_articles: b });
        setDisplay({ new_days: a, new_days_articles: b });
        if (store.public) store.public.display = { new_days: a, new_days_articles: b };
        renderNav("admin");
        say(`Saved. Publications and releases are marked New for ${daysText(a)}, journal articles for ${daysText(b)}.`, "ok");
      } catch (err) {
        if (notInstalled(err)) { needScript(); say("Not saved yet: the database needs one short script first. It is shown below.", "warn"); }
        else say(`Not saved. ${reason(err)}`, "error");
      }
      save.disabled = false;
    });
    put(host, form, more);
    if (!ready) needScript();
  };

  // ---------------------------------------------------------------- activity log
  const panelActivity = async (host) => {
    if (!store.tools) { put(host, setupCard()); return; }
    put(host, el("div", { class: "empty", text: "Reading the activity log…" }));
    let rows;
    try { rows = await rest("/rest/v1/observatory_activity?select=at,actor_email,action,detail&order=at.desc&limit=200"); }
    catch (err) { put(host, el("div", { class: "msg error", text: `The log could not be read. ${reason(err)}` })); return; }
    if (!alive()) return;
    const q = (s) => `“${String(s || "").slice(0, 90)}”`;
    const told = {
      run_requested: (d) => `asked for a run of the ${d.job} update`, run_started: (d) => `started the ${d.job} update (${d.reason === "requested" ? `asked for by ${d.requested_by || "an administrator"}` : "on schedule"})`,
      schedule_changed: (d) => `set the ${d.job} update to ${scheduleText({ frequency: d.frequency, at: d.at, at2: d.at2, weekday: d.weekday ?? 0 }).toLowerCase()}`,
      contributor_added: (d) => `added the contributor ${d.email}`, contributor_changed: (d) => `changed the contributor ${d.email} (${d.active ? "active" : "paused"}, ${d.credit ? "in the credits" : "not in the credits"})`,
      contributor_removed: (d) => `removed the contributor ${d.email}`, indicator_edited: (d) => `edited the indicator ${q(d.name || d.id)}`, indicator_hidden: (d) => `hid the indicator ${d.id}`,
      indicator_shown: (d) => `showed the indicator ${d.id} again`, indicator_treatment_changed: (d) => `changed how the indicator ${d.id} is treated`,
      publication_added: (d) => `added the document ${q(d.title)} (${d.status === "approved" ? "shown" : "waiting for approval"})`, publication_approved: (d) => `approved the document ${q(d.title)}`,
      publication_rejected: (d) => `rejected the document ${q(d.title)}`, publication_pending: (d) => `moved the document ${q(d.title)} back to waiting`,
      display_changed: (d) => `set the New period to ${daysText(d.new_days)} for publications and releases and ${daysText(d.new_days_articles)} for journal articles`,
      notice_set: (d) => `set the site notice ${q(d.text)}`, notice_removed: () => "removed the site notice" };
    put(host, el("div", { class: "card flush" },
      el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Activity" }), el("div", { class: "sub", text: "The last 200 actions of administrators, contributors and the scheduler, newest first. The log cannot be edited or cleared from this page." }))),
      rows.length ? el("div", { class: "table-wrap", style: "max-height:560px" }, el("table", { class: "flat" },
        el("thead", {}, el("tr", {}, ["When (Nepal time)", "Who", "What"].map((t) => el("th", { scope: "col", text: t })))),
        el("tbody", {}, rows.map((r) => el("tr", {}, el("td", { class: "when", text: stampOrDash(r.at) }), el("td", { text: r.actor_email || "" }), el("td", { text: (told[r.action] || (() => r.action.replace(/_/g, " ")))(r.detail || {}) }))))))
        : el("div", { class: "empty", text: "Nothing has been recorded yet." })));
  };

  // ---------------------------------------------------------------- security
  // What the six-hourly check of the access logs has recorded. The Observatory, Revenue Intelligence and Suggestions share one database, so this is the record for all three.
  const SECURITY_KINDS = { password_signin_ok: "Sign-in with a password", password_signin_failed: "Failed sign-in", signup_ok: "Account created", registration_refused: "Registration refused",
    code_attempt: "Access code tried", revenue_read: "Revenue data read", request_refused: "Request refused", table_write: "Write to a table", admin_function_refused: "Administrator function refused",
    account_email_request: "Account email requested", owner_key_use: "Owner key used", control_panel_use: "Supabase control panel used" };
  const SECURITY_LEVELS = { alert: ["Alert", "bad"], notice: ["Notice", "warn"], info: ["Normal", ""] };
  const panelSecurity = async (host) => {
    const state = { level: "notice", days: 30, q: "" };
    const kindName = (k) => SECURITY_KINDS[k] || String(k || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    const from = (e) => (e.address || (["owner_key_use", "control_panel_use", "signup_ok"].includes(e.kind) ? "Several addresses" : "Not recorded")) + (e.country ? `, ${e.country}` : "");
    const when = (e) => { const a = stampOrDash(e.first_seen), b = stampOrDash(e.last_seen); return Math.abs(new Date(e.last_seen) - new Date(e.first_seen)) < 6e4 ? a : `${a} to ${a.slice(0, -7) === b.slice(0, -7) ? b.slice(-5) : b}`; };
    const read = async () => {
      put(host, el("div", { class: "empty", text: "Reading the security record…" }));
      const since = encodeURIComponent(new Date(Date.now() - 90 * 864e5).toISOString()), soft = (promise) => promise.catch(() => null);
      let data;
      try {
        const [events, checks, accounts, members, codes, blog] = await Promise.all([
          rest(`/rest/v1/security_events?select=first_seen,last_seen,kind,severity,summary,who,address,country,requests&last_seen=gte.${since}&order=last_seen.desc&limit=1000`),
          rest("/rest/v1/security_checks?select=checked_at,window_start,window_end,events,alerts,source&order=checked_at.desc&limit=60"),
          soft(rest("/rest/v1/profiles?select=id,display_name,email,role,created_at&email=not.is.null&order=created_at.asc&limit=200")),
          soft(rest("/rest/v1/observatory_members?select=user_id,email,active,blog_role")), soft(rpc("list_viewer_access_codes")), soft(rpc("neo_blog_state"))]);
        data = { events: events || [], checks: checks || [], accounts, members: members || [], codes, blog };
      } catch (err) { if (alive()) put(host, el("div", { class: "msg error", text: `The security record could not be read. ${reason(err)}` })); return; }
      if (alive()) draw(data);
    };
    const draw = ({ events, checks, accounts, members, codes, blog }) => {
      const now = Date.now(), last = checks[0], lateHours = last ? (now - new Date(last.checked_at)) / 36e5 : null;
      const within = (days) => events.filter((e) => now - new Date(e.last_seen) <= days * 864e5);
      const alerts7 = within(7).filter((e) => e.severity === "alert").length, failed7 = within(7).filter((e) => e.kind === "password_signin_failed").reduce((n, e) => n + (e.requests || 1), 0);
      const activeMember = new Set(members.filter((m) => m.active).map((m) => m.user_id));
      const canEnter = (accounts || []).filter((a) => a.role !== "pending" || activeMember.has(a.id));      // a contributor may have no access to the revenue app
      const liveCodes = (codes || []).filter((c) => !c.revoked_at && new Date(c.expires_at) > new Date() && c.use_count < c.max_uses);
      const fact = (value_, label, sub, lead) => el("div", { class: "fact" + (lead ? " lead" : "") }, el("b", { text: value_ }), el("span", { text: label }), sub ? el("small", { text: sub }) : null);

      // what was found
      const rowsHost = el("div", {}), count = el("span", { class: "note", style: "margin:0" });
      const shown = () => { const keep = state.level === "alert" ? ["alert"] : state.level === "notice" ? ["alert", "notice"] : ["alert", "notice", "info"], q = state.q.trim().toLowerCase();
        return within(state.days).filter((e) => keep.includes(e.severity) && (!q || [e.summary, e.who, e.address, e.country, kindName(e.kind)].join(" ").toLowerCase().includes(q))); };
      const list = () => {
        const rows = shown();
        count.textContent = `${fmt(rows.length, 0)} of ${fmt(within(state.days).length, 0)} records in the last ${state.days} days`;
        put(rowsHost, rows.length ? el("div", { class: "table-wrap", style: "max-height:620px" }, el("table", { class: "flat security" },
          el("thead", {}, el("tr", {}, ["When (Nepal time)", "Level", "Kind", "What happened", "Who", "From", "Requests"].map((t, i) => el("th", { scope: "col", class: i === 6 ? "num" : null, text: t })))),
          el("tbody", {}, rows.map((e) => el("tr", {}, el("td", { class: "when", text: when(e) }),
            el("td", {}, el("span", { class: `pill ${(SECURITY_LEVELS[e.severity] || ["", ""])[1]}`, text: (SECURITY_LEVELS[e.severity] || [e.severity])[0] })),
            el("td", { text: kindName(e.kind) }), el("td", { class: "wide", text: e.summary || "" }), el("td", { text: e.who || "" }), el("td", { text: from(e) }), el("td", { class: "num", text: fmt(e.requests || 0, 0) }))))))
          : el("div", { class: "empty", text: checks.length ? "Nothing at this level in this period." : "No check has run yet." }));
      };
      const seg = (key, options, label) => el("div", { class: "seg", role: "group", "aria-label": label }, options.map(([value_, text]) => {
        const b = el("button", { type: "button", text, "aria-pressed": String(state[key] === value_) });
        b.addEventListener("click", () => { state[key] = value_; for (const x of b.parentNode.children) x.setAttribute("aria-pressed", String(x === b)); list(); });
        return b; }));
      const find = el("input", { class: "input", type: "search", placeholder: "Find a person, address or word", "aria-label": "Find in the security record", style: "min-width:220px" });
      find.addEventListener("input", () => { state.q = find.value; list(); });
      const csv = el("button", { class: "btn", type: "button", text: "Download as CSV" });
      csv.addEventListener("click", () => {
        const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = [["First seen (UTC)", "Last seen (UTC)", "Level", "Kind", "What happened", "Who", "Address", "Country", "Requests"],
          ...shown().map((e) => [e.first_seen, e.last_seen, (SECURITY_LEVELS[e.severity] || [e.severity])[0], kindName(e.kind), e.summary, e.who, e.address, e.country, e.requests])];
        const link = el("a", { href: URL.createObjectURL(new Blob(["\ufeff" + lines.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" })), download: "observatory-security-record.csv" });
        document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      });

      // how many of each kind, so a pattern is visible without reading every line
      const kinds = () => { const by = new Map();
        for (const e of within(30)) { const k = by.get(e.kind) || { alert: 0, notice: 0, info: 0, requests: 0 }; k[e.severity] = (k[e.severity] || 0) + 1; k.requests += e.requests || 0; by.set(e.kind, k); }
        return [...by].sort((a, b) => b[1].alert - a[1].alert || b[1].notice - a[1].notice || b[1].info - a[1].info); };

      // who can sign in, across the three products
      const member = new Map(members.map((m) => [m.user_id, m]));
      const revenueRole = { admin: "Administrator", editor: "Editor", viewer: "Viewer", pending: "No access" };
      const day = (iso) => stampOrDash(iso).replace(/, \d\d:\d\d$/, "");
      const refresh = el("button", { class: "btn", type: "button", text: "Read again" });
      refresh.addEventListener("click", read);

      put(host,
        el("div", { class: "head", style: "margin-bottom:12px" }, el("p", { class: "note", style: "margin:0;max-width:62em;font-size:13px" },
          "Attempts to register, sign in or read data without permission. The Observatory, Revenue Intelligence and Suggestions share one database, so this is the record for all three. The access logs are checked every six hours, and anything serious is emailed to you."), refresh),
        el("div", { class: "facts" },
          fact(last ? stampOrDash(last.checked_at) : "Not yet", "Last check", last ? (lateHours > 13 ? "Overdue: a check is expected every 6 hours" : `covers ${stampOrDash(last.window_start)} to ${stampOrDash(last.window_end)}`) : "The first check has not run", true),
          fact(fmt(alerts7, 0), "Alerts in the last 7 days", alerts7 ? "listed below" : "nothing serious found"),
          fact(fmt(failed7, 0), "Failed sign-ins in the last 7 days", "wrong email or password"),
          accounts ? fact(fmt(canEnter.length, 0), "Accounts that can sign in", `${fmt(accounts.length - canEnter.length, 0)} more with no access`) : null,
          codes ? fact(fmt(liveCodes.length, 0), "Revenue access codes in use", liveCodes.length ? `latest expires ${day(new Date(Math.max(...liveCodes.map((c) => +new Date(c.expires_at)))).toISOString())}` : "no active code") : null),
        last && lateHours > 13 ? el("div", { class: "msg warn", text: `No check has been recorded for ${fmt(lateHours, 0)} hours. The check runs as a scheduled task in Claude; if it has stopped, attempts are still refused by the database but nobody is told.` }) : null,
        el("div", { class: "card flush" },
          el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "What was found" }), el("div", { class: "sub", text: "An alert is something you did not do yourself. A notice is usually harmless, such as a signed-out page still open in a browser." })), csv),
          el("div", { class: "security-tools" }, seg("level", [["alert", "Alerts only"], ["notice", "Alerts and notices"], ["info", "Everything"]], "Which findings to show"),
            seg("days", [[7, "7 days"], [30, "30 days"], [90, "90 days"]], "How far back"), find, count),
          rowsHost),
        el("div", { class: "card flush" },
          el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "By kind, last 30 days" }), el("div", { class: "sub", text: "Each record groups the requests of one person or address within one check." }))),
          kinds().length ? el("div", { class: "table-wrap" }, el("table", { class: "flat" },
            el("thead", {}, el("tr", {}, ["Kind", "Alerts", "Notices", "Normal", "Requests"].map((t, i) => el("th", { scope: "col", class: i ? "num" : null, text: t })))),
            el("tbody", {}, kinds().map(([k, n]) => el("tr", {}, el("td", { text: kindName(k) }), el("td", { class: "num" + (n.alert ? " neg" : ""), text: fmt(n.alert, 0) }), el("td", { class: "num", text: fmt(n.notice, 0) }), el("td", { class: "num", text: fmt(n.info, 0) }), el("td", { class: "num", text: fmt(n.requests, 0) }))))))
            : el("div", { class: "empty", text: "Nothing has been recorded in the last 30 days." })),
        el("div", { class: "card flush" },
          el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Who can sign in" }), el("div", { class: "sub", text: "Nobody can register an account: the database refuses it. Accounts are made by the administrator." }))),
          accounts ? (accounts.length ? el("div", { class: "table-wrap" }, el("table", { class: "flat" },
            el("thead", {}, el("tr", {}, ["Account", "Observatory", "NEO Blog", "Revenue Intelligence", "Created"].map((t) => el("th", { scope: "col", text: t })))),
            el("tbody", {}, accounts.map((a) => { const m = member.get(a.id), obs = a.role === "admin" ? "Administrator" : m ? (m.active ? "Contributor" : "Contributor, paused") : "";
              const blogRole = a.role === "admin" ? "Administrator" : m && m.active && m.blog_role ? m.blog_role.replace(/^./, (c) => c.toUpperCase()) : "";
              return el("tr", {}, el("td", {}, a.email || a.display_name || "Account", a.display_name && a.display_name !== a.email ? el("div", { class: "note", style: "margin:0", text: a.display_name }) : null),
                el("td", { text: obs || "No access" }), el("td", { text: blogRole || "No access" }),
                el("td", {}, el("span", { class: "pill" + (a.role === "pending" ? "" : " ok"), text: revenueRole[a.role] || a.role })), el("td", { class: "when", text: day(a.created_at) })); }))))
            : el("div", { class: "empty", text: "No accounts with a password." }))
            : el("div", { class: "empty", text: "The list of accounts could not be read." }),
          el("p", { class: "note", style: "margin:0;padding:10px 16px 12px" },
            blog ? `NEO Blog is ${blog.staff_open ? "open to its authors and editors" : "closed to everyone but administrators"} and ${blog.public_open ? "open to readers" : "not yet open to readers"}. ` : "",
            "Revenue data can be read only by an approved account or with a valid access code. Change a person's access to Revenue Intelligence on its User administration page, and Observatory contributors on the Contributors tab.")),
        el("details", { class: "card flush security-checks" }, el("summary", { text: `The checks themselves (${fmt(checks.length, 0)} most recent)` }),
          checks.length ? el("div", { class: "table-wrap", style: "max-height:360px" }, el("table", { class: "flat" },
            el("thead", {}, el("tr", {}, ["Checked (Nepal time)", "Period covered", "Records", "Alerts", "Run by"].map((t, i) => el("th", { scope: "col", class: i === 2 || i === 3 ? "num" : null, text: t })))),
            el("tbody", {}, checks.map((c) => el("tr", {}, el("td", { class: "when", text: stampOrDash(c.checked_at) }), el("td", { text: `${stampOrDash(c.window_start)} to ${stampOrDash(c.window_end)}` }),
              el("td", { class: "num", text: fmt(c.events || 0, 0) }), el("td", { class: "num" + (c.alerts ? " neg" : ""), text: fmt(c.alerts || 0, 0) }), el("td", { text: String(c.source || "").replace(/_/g, " ") }))))))
            : el("div", { class: "empty", text: "No check has run yet." }),
          el("p", { class: "note", style: "margin:0;padding:10px 16px 12px", text: "The access logs keep 24 hours, so each check covers the time since the one before it. A gap of more than a day between checks means some hours were never looked at." })));
      list();
    };
    read();
  };

  // ---------------------------------------------------------------- visitors
  const VISIT_SOURCES = [[/^direct$/, "Direct, or not known"], [/(^|\.)mail\.|gmail|outlook|com\.google\.android\.gm/, "Email"], [/facebook|^fb\.|fb\.me|messenger/, "Facebook"], [/instagram/, "Instagram"],
    [/linkedin|lnkd\.in/, "LinkedIn"], [/^t\.co$|twitter|^x\.com$|^x$/, "X (Twitter)"], [/whatsapp|^wa\.me$/, "WhatsApp"], [/viber/, "Viber"], [/telegram|^t\.me$/, "Telegram"],
    [/youtube|youtu\.be/, "YouTube"], [/reddit/, "Reddit"], [/tiktok/, "TikTok"], [/google/, "Google"], [/bing\./, "Bing"], [/duckduckgo/, "DuckDuckGo"], [/yahoo/, "Yahoo"],
    [/^rohanbyanjankar\.github\.io$/, "Other pages of rohanbyanjankar.github.io"], [/github/, "GitHub"]];
  const panelVisitors = (host) => {
    const state = { days: store.visitDays || 30 }, body = el("div", {});
    const share = (n, of) => (of ? `${fmt(100 * n / of, 1)}%` : "");
    const table = (title, sub, heads, rows) => el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: title }), el("div", { class: "sub", text: sub }))),
      rows.length ? el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, heads.map((h, i) => el("th", { class: i ? "num" : null, text: h })))),
        el("tbody", {}, rows.map((r) => el("tr", {}, r.map((c, i) => el("td", { class: i ? "num" : null, text: c })))))))
        : el("div", { class: "empty", text: "Nothing in this period." }));
    const draw = (d) => {
      if (!d.first_day) {
        put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "No visits have been counted yet. Counting starts with the first visitor after the counter was installed; pages you open while signed in here are not counted." })));
        return;
      }
      const T = d.totals, n = (x) => fmt(x || 0, 0);
      const fact = (t, label, lead) => el("div", { class: "fact" + (lead ? " lead" : "") }, el("b", { text: n(t.visitors) }), el("span", { text: label }), el("small", { text: `${n(t.visits)} visits, ${n(t.views)} page views` }));
      const busiest = [...(d.hours || [])].sort((a, b) => b[1] - a[1])[0], P = T.period, pad = (h) => String(h).padStart(2, "0");
      const small = (value, label, sub) => el("div", { class: "fact" }, el("b", { text: value }), el("span", { text: label }), sub ? el("small", { text: sub }) : null);
      const days = d.by_day.map(([day, visitors, visits, views]) => ({ day, visitors, visits, views }));
      const chart = el("div", {}), lines = [["visitors", "Visitors", PALETTE[0]], ["visits", "Visits", PALETTE[2]], ["views", "Page views", PALETTE[1]]];
      const names = new Map();
      for (const [host_, visits] of d.sources) { const hit = VISIT_SOURCES.find(([re]) => re.test(host_)); const name = hit ? hit[1] : host_; names.set(name, (names.get(name) || 0) + visits); }
      const sources = [...names.entries()].sort((a, b) => b[1] - a[1]), sourceTotal = sources.reduce((t, r) => t + r[1], 0);
      let region = null;
      try { region = new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) { /* codes are shown instead */ }
      const country = (c) => { if (c === "??") return "Not known"; try { return (region && region.of(c)) || c; } catch (e) { return c; } };
      const deviceNames = { phone: "Phone", tablet: "Tablet", computer: "Computer", unknown: "Not known" };
      const deviceTotal = d.devices.reduce((t, r) => t + r[1], 0), countryTotal = d.countries.reduce((t, r) => t + r[1], 0);
      put(body,
        el("div", { class: "facts" }, fact(T.today, "Visitors today", true), fact(T.yesterday, "Visitors yesterday"), fact(T.week, "Visitors, last 7 days"),
          fact(P, `Visitors, last ${d.days} days`), fact(T.all, `Visitors since ${fullDay(d.first_day)}`)),
        el("div", { class: "facts" }, small(n(P.new_visitors), "New visitors", `first visit in the last ${d.days} days`), small(n(Math.max(0, P.visitors - P.new_visitors)), "Returning visitors", "had visited before"),
          small(P.visits ? fmt(P.views / P.visits, 1) : "0", "Pages per visit", `last ${d.days} days`),
          small(busiest ? `${pad(busiest[0])}:00 to ${pad((busiest[0] + 1) % 24)}:00` : "n/a", "Busiest hour", "Nepal time, by page views"),
          small(d.last_view ? nepalStamp(d.last_view).replace(" Nepal time", "") : "n/a", "Latest page view", "Nepal time")),
        el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Visitors, visits and page views by day" }),
          el("div", { class: "sub", text: `${fullDay(days[0].day)} to ${fullDay(days[days.length - 1].day)}; days are counted in Nepal time` }))),
          el("div", { class: "daily-body" }, legend(lines.map(([, name, color]) => ({ name, color }))), chart)),
        el("div", { class: "split even" },
          table("Pages", "Which pages were opened", ["Page", "Page views", "Share", "Visitors"], d.pages.map(([key, views, visitors]) => [SECTIONS.find((x) => x.key === key)?.label || "Other", n(views), share(views, P.views), n(visitors)])),
          table("Where visits came from", "The site a visit arrived from. Apps often do not say, so shared links show up as “Direct, or not known”.", ["Source", "Visits", "Share"], sources.map(([name, visits]) => [name, n(visits), share(visits, sourceTotal)]))),
        el("div", { class: "split even" },
          table("Devices", "By the width of the screen", ["Device", "Visitors", "Share"], d.devices.map(([key, v]) => [deviceNames[key] || key, n(v), share(v, deviceTotal)])),
          table("Countries", "Where visitors were", ["Country", "Visitors", "Share"], d.countries.map(([c, v]) => [country(c), n(v), share(v, countryTotal)]))),
        el("p", { class: "note" }, "A visitor is a browser: one person on a phone and on a computer counts twice, and someone who clears their browser's data counts again. A visit ends after 30 minutes without a page being opened. ",
          "Pages opened while signed in here, and pages opened by crawlers and automated browsers, are not counted. To see which link brought people, add a tag to the link you share, for example ",
          el("code", { text: "…/macro-dashboard/?from=facebook" }), "."));
      lineChart(chart, { label: "Visitors, visits and page views by day", div: 1, zero: true, height: 280, tipDigits: 0, xTicks: monthTicks(days.map((x) => dayPoint(x.day, 0))),
        series: lines.map(([key, name, color]) => ({ name, color, solid: true, points: days.map((x) => dayPoint(x.day, x[key])) })) });
    };
    const load = async () => {
      put(body, el("div", { class: "empty", text: "Reading the visitor counts…" }));
      let d;
      try { d = await rpc("observatory_visit_stats", { p_days: state.days }); }
      catch (err) {
        if (alive() && body.isConnected) put(body, notInstalled(err) ? el("div", { class: "msg warn", text: "The visitor counter has not been installed in the database yet." }) : el("div", { class: "msg error", text: `The counts could not be read. ${reason(err)}` }));
        return;
      }
      if (alive() && body.isConnected) draw(d);
    };
    const seg = el("div", { class: "seg", role: "group", "aria-label": "Period" }, [[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "1 year"]].map(([days, label]) => el("button", { type: "button", "aria-pressed": String(days === state.days), text: label,
      onclick: (e) => { state.days = store.visitDays = days; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); load(); } })));
    put(host, el("div", { class: "visit-bar" }, seg, el("button", { class: "btn", type: "button", text: "Refresh", onclick: load })), body);
    load();
  };

  // ---------------------------------------------------------------- researcher ranking (a pilot: only administrators are shown it)
  const panelResearchers = (host) => {
    const state = store.researcherView || (store.researcherView = { show: "ranked", sort: "score", q: "", open: "" }), body = el("div", {});
    const COLS = [["papers", "Papers", "Papers on the researcher's Google Scholar profile page"], ["c", "Citations", "All citations, as Google Scholar counts them"],
      ["h", "h-index", "Google Scholar's own h-index"], ["avg", "Per paper", "Citations ÷ papers"], ["self", "Self-cited", "Share of the citations taken out as self-citation"],
      ["cc", "Corrected", "Citations after self-citations are taken out"], ["cavg", "Corrected per paper", "Corrected citations ÷ papers"],
      ["score", "Score", "For each paper: corrected citations × journal weight ÷ authors; added up"]];
    const RATING = { "A*": "ABDC A*", A: "ABDC A", B: "ABDC B", C: "ABDC C", nepal_top: "Top domestic", other: "Other" };
    const shown = (g, key) => (key === "self" ? `${fmt(100 * g.self, 0)}%` : fmt(g[key], key === "avg" || key === "cavg" || key === "score" || key === "cc" ? 1 : 0));
    const draw = (d) => {
      const rules = d.rules || {}, W = rules.weights || {}, people = (d.people || []).filter((p) => p.oa || p.gs), counts = d.counts || {};
      const why = (p) => (p.flags && p.flags.length ? "May be several people of the same name" : !p.np ? "Recent works are not from an institution in Nepal"
        : p.works && p.econ / p.works < (rules.min_share || 0) ? `Economics is under ${fmt(100 * rules.min_share, 0)}% of their works` : `Fewer than ${rules.min_works} economics works`);
      for (const p of people) p.ht = p.ht || plainText(`${p.n} ${p.at || ""}`);
      const ranked = people.filter((p) => p.listed && p.gs && p.gs.lines), waiting = people.filter((p) => p.listed && !(p.gs && p.gs.lines)), others = people.filter((p) => !p.listed);
      const sets = { ranked, waiting, others }, table = el("div", {}), count = el("span", { class: "note" });
      const person = (p) => el("td", {}, el("a", { href: p.id.startsWith("A") ? `https://openalex.org/${p.id}` : (p.scholar ? `https://scholar.google.com/citations?user=${p.scholar}` : "#"), target: "_blank", rel: "noopener", text: p.n, title: "Open this researcher's record" }),
        p.confirmed ? el("span", { class: "tag", text: "confirmed" }) : null, el("div", { class: "sub", text: p.at || "" }));
      const detail = (p) => {
        const g = p.gs, total = (key) => g.lines.reduce((t, x) => t + x[key], 0);
        const basis = { paper: "", researcher: " †", none: " ‡" };
        return el("div", { class: "paper-lines" },
          el("p", { class: "note" }, `${p.n}: ${fmt(g.c, 0)} citations on Google Scholar, from the profile page added on ${fullDay(g.read)}. `,
            el("a", { href: `https://scholar.google.com/citations?user=${p.scholar}`, target: "_blank", rel: "noopener", text: "Open the Google Scholar profile" }),
            p.scholar_from === "orcid" ? " (the researcher links it from their ORCID record)" : p.scholar_from === "saved page" ? " (matched to the researcher by name)" : " (entered by the administrator)", p.name_differs ? ` The profile is in the name “${g.name}”: check that it is the same person.` : "",
            g.more ? `. The profile has more papers than the ${g.papers} the page lists; their citations are in the total, but the per-paper figures and the score use the listed papers only.` : ".",
            g.corrected ? "" : " Self-citations could not be measured: the researcher's works were not found in OpenAlex."),
          el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat" },
            el("thead", {}, el("tr", {}, ["Paper", "Citations", "Self-cited", "Corrected", "Authors", "Journal", "Weight", "Score"].map((h, i) => el("th", { class: i && i !== 5 ? "num" : null, text: h })))),
            el("tbody", {}, g.lines.map((x) => el("tr", {}, el("td", {}, x.t, el("div", { class: "sub", text: [x.j, x.y || ""].filter(Boolean).join(", ") })),
              el("td", { class: "num", text: fmt(x.c, 0) }), el("td", { class: "num", text: `${fmt(100 * x.s, 0)}%${basis[x.sb] || ""}` }), el("td", { class: "num", text: fmt(x.cc, 1) }),
              el("td", { class: "num", text: `${x.n}${x.nm ? "+" : ""}` }), el("td", { text: RATING[x.r] || x.r }), el("td", { class: "num", text: fmt(x.w, 2) }), el("td", { class: "num", text: fmt(x.x, 2) }))),
              el("tr", { class: "total" }, el("td", { text: `${g.papers} papers` }), el("td", { class: "num", text: fmt(total("c"), 0) }), el("td", {}), el("td", { class: "num", text: fmt(total("cc"), 1) }),
                el("td", {}), el("td", {}), el("td", {}), el("td", { class: "num", text: fmt(g.score, 2) }))))),
          el("p", { class: "note", text: "Score of a paper = citations × (1 − self-cited share) × journal weight ÷ authors. † the paper was not found in OpenAlex, so the researcher's overall self-cited share is used. ‡ not measured. A + after the authors means Google Scholar shows only some of them, so the true number is higher." }));
      };
      const rowsNow = () => {
        const q = plainText(state.q).trim().split(/\s+/).filter(Boolean), set = sets[state.show].filter((p) => q.every((w) => p.ht.includes(w)));
        return state.show === "ranked" ? set.sort((x, y) => y.gs[state.sort] - x.gs[state.sort] || x.n.localeCompare(y.n)) : set.sort((x, y) => (y.scholar ? 1 : 0) - (x.scholar ? 1 : 0) || x.n.localeCompare(y.n));
      };
      const fill = () => {
        const rows = rowsNow();
        count.textContent = `${fmt(rows.length, 0)} ${rows.length === 1 ? "researcher" : "researchers"}`;
        if (!rows.length) {
          put(table, el("div", { class: "empty", text: state.show === "ranked" && !ranked.length ? "No researcher's Google Scholar page has been added yet. See “Add a researcher's Google Scholar page” above." : "No researcher matches." }));
          return;
        }
        const head = state.show === "ranked"
          ? [el("th", { class: "num", text: "#" }), el("th", { text: "Researcher" }), ...COLS.map(([key, label, title]) => el("th", { class: "num", "aria-sort": state.sort === key ? "descending" : null },
            el("button", { type: "button", class: "sort" + (state.sort === key ? " on" : ""), title: `${title}. Click to rank by it.`, text: label + (state.sort === key ? " ↓" : ""), onclick: () => { state.sort = key; fill(); } }))), el("th", {})]
          : [el("th", { text: "Researcher" }), el("th", { class: "num", text: "Works" }), el("th", { class: "num", text: "In economics" }), el("th", { text: state.show === "waiting" ? "Google Scholar profile" : "Why not listed" })];
        const line = (p, i) => {
          if (state.show !== "ranked") {
            return [el("tr", {}, person(p), el("td", { class: "num", text: fmt(p.works || 0, 0) }), el("td", { class: "num", text: fmt(p.econ || 0, 0) }),
              state.show === "others" ? el("td", { text: why(p) }) : el("td", {}, p.scholar ? el("a", { href: `https://scholar.google.com/citations?user=${p.scholar}&hl=en`, target: "_blank", rel: "noopener", text: "Open the profile" }) : "Profile not known",
                p.scholar ? ` (${p.scholar_from === "orcid" ? "linked from the researcher's ORCID record" : "entered by the administrator"}); page not added yet` : "; page not added yet"))];
          }
          const open = state.open === p.id;
          return [el("tr", { class: open ? "open" : null }, el("td", { class: "num", text: String(i + 1) }), person(p),
            COLS.map(([key]) => el("td", { class: "num" + (state.sort === key ? " on" : ""), text: shown(p.gs, key) })),
            el("td", {}, el("button", { type: "button", class: "btn quiet", "aria-expanded": String(open), text: open ? "Hide papers" : "Show papers", onclick: () => { state.open = open ? "" : p.id; fill(); } }))),
          open ? el("tr", { class: "lines" }, el("td", { colspan: String(COLS.length + 3) }, detail(p))) : null];
        };
        put(table, el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat researchers" }, el("thead", {}, el("tr", {}, head)), el("tbody", {}, rows.flatMap(line)))));
      };
      const download = (name, head, lines) => {
        const cell = (v) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
        const link = el("a", { href: URL.createObjectURL(new Blob(["\ufeff" + [head, ...lines].map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" })), download: name });
        document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 4000);
      };
      const byScore = () => [...ranked].sort((x, y) => y.gs.score - x.gs.score);
      const csvRanking = () => download("researcher-ranking-pilot.csv", ["Rank by score", "Researcher", "Institution", "Papers", "Citations", "h-index", "i10-index", "Citations per paper", "Self-cited share", "Corrected citations", "Corrected per paper", "Score", "Scholar profile", "Profile from", "Read on", "ORCID"],
        byScore().map((p, i) => { const g = p.gs; return [i + 1, p.n, p.at, g.papers, g.c, g.h, g.i10, g.avg, g.self, g.cc, g.cavg, g.score, `https://scholar.google.com/citations?user=${p.scholar}`, p.scholar_from, g.read, p.orcid]; }));
      const csvPapers = () => download("researcher-ranking-papers-pilot.csv", ["Researcher", "Paper", "Year", "Journal", "Citations", "Self-cited share", "Share measured on", "Corrected citations", "Authors", "More authors than shown", "Journal rating", "Weight", "Score"],
        byScore().flatMap((p) => p.gs.lines.map((x) => [p.n, x.t, x.y || "", x.j, x.c, x.s, x.sb, x.cc, x.n, x.nm ? "yes" : "", RATING[x.r] || x.r, x.w, x.x])));
      const fact = (value_, label, sub, lead) => el("div", { class: "fact" + (lead ? " lead" : "") }, el("b", { text: value_ }), el("span", { text: label }), sub ? el("small", { text: sub }) : null);
      const seg = el("div", { class: "seg", role: "group", "aria-label": "Which researchers" }, [["ranked", `Ranked (${fmt(ranked.length, 0)})`], ["waiting", `Waiting for a Scholar profile (${fmt(waiting.length, 0)})`], ["others", `Not listed (${fmt(others.length, 0)})`]].map(([key, label]) =>
        el("button", { type: "button", "aria-pressed": String(state.show === key), text: label, onclick: (e) => { state.show = key; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); fill(); } })));
      const search = el("input", { class: "input", type: "search", placeholder: "Name or institution", "aria-label": "Search researchers", value: state.q, style: "max-width:240px" });
      search.addEventListener("input", () => { state.q = search.value; fill(); });
      const weightRow = (key, what) => el("tr", {}, el("td", { text: what }), el("td", { class: "num", text: fmt(W[key], 2) }));
      put(body,
        el("div", { class: "msg warn", text: "A pilot that only administrators are shown. No record has been checked by hand; open a researcher's papers and profile before relying on a row." }),
        el("details", { class: "card method", open: "" }, el("summary", { text: "How the ranking is worked out" }),
          el("ol", {},
            el("li", { text: "Citations come only from Google Scholar: the figures on the researcher's own profile page, and the citations of each paper listed on it." }),
            el("li", { text: "Self-citation: for each paper, the share of its citations that come from the researcher's own other papers is taken out. Google Scholar does not say who cites a paper, so the share is measured in OpenAlex and applied to Scholar's count." }),
            el("li", { text: "Authors: a paper's corrected citations are divided by its number of authors, so a paper with five authors counts one fifth for each of them and a paper with ten counts one tenth." }),
            el("li", {}, "Journal: the result is multiplied by the journal's weight.",
              el("table", { class: "flat weights" }, el("tbody", {}, weightRow("A*", "ABDC A*"), weightRow("A", "ABDC A"), weightRow("B", "ABDC B"), weightRow("C", "ABDC C"),
                weightRow("nepal_top", `Top domestic journals: ${(rules.nepal_top_journals || []).filter((n) => !/^Nepal Rastra Bank/.test(n)).join(" and ")}`), weightRow("other", "Every other journal, working paper, report or book"))))),
          el("p", { class: "note" }, "Score of a paper = citations × (1 − self-cited share) × journal weight ÷ authors; a researcher's score is the sum over their papers. The table can be ranked by any column: citations, citations per paper, corrected citations, corrected citations per paper, or the score. ",
            "“Show papers” gives every paper's line, so each figure can be checked. A researcher is ranked once their Google Scholar profile page has been added; Google Scholar is not read automatically. ",
            `Who is counted: at least ${rules.min_works || 3} economics works written at an institution in Nepal, recent works mainly from Nepal, and economics as at least ${fmt(100 * (rules.min_share || 0), 0)}% of their works; researchers of Nepali origin abroad are added by the administrator. The rules and weights are in `,
            el("code", { text: "data/research/researchers.json" }), ".")),
        el("details", { class: "card method", open: ranked.length && !(d.unmatched || []).length ? null : "" }, el("summary", { text: "Add a researcher's Google Scholar page" }),
          el("p", { class: "note", text: "Google Scholar gives no bulk access and refused most of the update's requests, so its pages are not read automatically. A person adds each profile:" }),
          el("ol", {}, el("li", { text: "Open the researcher's profile on Google Scholar in your browser." }),
            el("li", { text: "Press “Show more” under the list of papers until every paper is shown." }),
            el("li", { text: "Save the page: “Save page as…”, type “Web page, HTML only”. Any file name will do." }),
            el("li", {}, "Upload the file to ", el("a", { href: "https://github.com/rohanbyanjankar/rohanbyanjankar.github.io/upload/main/data/research/scholar_saved", target: "_blank", rel: "noopener", text: "the scholar_saved folder on GitHub" }),
              " (several files can be uploaded at once).")),
          el("p", { class: "note", text: "A few minutes later the update reads the figures from the file, removes the file and ranks the researcher. The page itself says whose profile it is; it is matched to a researcher by name. To bring someone's figures up to date, upload their page again." }),
          (d.unmatched || []).length ? el("div", { class: "msg warn" }, "Pages that could not be matched to a researcher: ",
            d.unmatched.map((u) => `${u.name}${u.place ? ` (${u.place})` : ""}: ${u.why}`).join("; "), ". To rank someone who is not found automatically, add them to the register with their ORCID and this profile's id.") : null),
        el("div", { class: "facts" }, fact(fmt(ranked.length, 0), "Researchers ranked", "Google Scholar page added", true), fact(fmt(ranked.length + waiting.length, 0), "Meet the rules", "economists at institutions in Nepal"),
          fact(fmt(counts.pages ?? ranked.length, 0), "Scholar pages held", "saved by hand and uploaded"), fact(d.generated_utc ? nepalStamp(d.generated_utc).replace(" Nepal time", "") : "n/a", "Last worked out", "Nepal time")),
        counts.scholar_refused ? el("div", { class: "msg info", text: `At the last update: ${counts.scholar_refused}. The profiles still to read are tried again at the next update.` }) : null,
        el("div", { class: "visit-bar" }, seg, search, count, el("button", { class: "btn", type: "button", text: "Download the ranking (CSV)", onclick: csvRanking }), el("button", { class: "btn", type: "button", text: "Download every paper's line (CSV)", onclick: csvPapers })),
        table);
      fill();
    };
    put(host, body);
    put(body, el("div", { class: "empty", text: "Reading the researcher ranking…" }));
    fetchJSON(`${RESEARCH_URL}researchers_pilot.json?d=${hourStamp()}`, { cache: "no-cache" }).then((d) => { if (alive() && body.isConnected) draw(d); })
      .catch((err) => { if (alive() && body.isConnected) put(body, el("div", { class: "msg error", text: `The researcher ranking could not be read. ${reason(err)}` })); });
  };

  // ---------------------------------------------------------------- the signed-in workspace
  const workspace = () => {
    head.style.display = "";
    const admin = isAdmin();
    lead.textContent = admin ? "Run and schedule the data updates, add contributors, approve documents, set a notice for visitors, edit how indicators are described, see how many people visit and review the security record."
      : "Improve how indicators are named and described, and propose documents the Publications page is missing.";
    const tabs = admin ? [["updates", "Updates", panelUpdates], ["indicators", "Indicators", panelIndicators], ["documents", "Documents", panelDocuments], ["people", "Contributors", panelPeople], ["notice", "Site notice", panelNotice], ["display", "Display", panelDisplay], ["visitors", "Visitors", panelVisitors], ["security", "Security", panelSecurity], ["researchers", "Researchers", panelResearchers], ["activity", "Activity", panelActivity]]
      : [["indicators", "Indicators", panelIndicators], ["documents", "Documents", panelDocuments], ["updates", "Updates", panelUpdates]];
    const host = el("div", { class: "admin-panel", role: "tabpanel" });
    const bar = el("div", { class: "admin-tabs", role: "tablist", "aria-label": "Administrator sections" });
    const open = (key) => {
      const tab = tabs.find((t) => t[0] === key) || tabs[0];
      store.adminTab = tab[0];
      for (const b of bar.querySelectorAll("button[role=tab]")) b.setAttribute("aria-selected", String(b.dataset.key === tab[0]));
      put(host);
      tab[2](host);
    };
    put(bar, tabs.map(([key, text]) => { const b = el("button", { type: "button", role: "tab", "data-key": key, text }); b.addEventListener("click", () => { say(""); open(key); }); return b; }),
      el("span", { class: "who" }, `${store.session?.user?.email || ""} · ${admin ? "administrator" : "contributor"}`, el("button", { class: "btn quiet", type: "button", text: "Sign out", onclick: signOut })));
    put(body, bar, host);
    open(store.adminTab);
  };

  if (!alive()) return;
  store.session && store.role ? workspace() : signIn();
}

// ------------------------------------------------------------------ frame and routing
// ------------------------------------------------------------------ data releases
/* A daily job (scripts/check_releases.py) reads the release pages of NRB, NSO and the Ministry of Finance
   and writes data/releases/releases.json. Items it found after it started watching a source are "new". */
const RELEASES_URL = "../data/releases/releases.json";
/* How long a data release, a publication or a journal article is marked "New". An administrator sets the two periods
   on the Administrator page (Display); the last periods read are remembered in this browser so pages open with them. */
function readDisplay(v) {
  const whole = (x, max, otherwise) => (Number.isInteger(x) && x >= 1 && x <= max ? x : otherwise);
  return { new_days: whole(v && v.new_days, 30, 7), new_days_articles: whole(v && v.new_days_articles, 90, 7) };
}
function setDisplay(v) {
  const next = readDisplay(v), changed = next.new_days !== store.display.new_days || next.new_days_articles !== store.display.new_days_articles;
  store.display = next;
  try { localStorage.setItem("neoDisplay", JSON.stringify(next)); } catch (e) { /* remembering is optional */ }
  return changed;
}
const newDays = () => store.display.new_days;
const newDaysArticles = () => store.display.new_days_articles;
const daysText = (n) => `${n} day${n === 1 ? "" : "s"}`;
/** A journal article is new for newDaysArticles() days after its DOI was registered (issue dates run months ahead or behind). */
const isNewArticle = (i) => !!i.cr && (Date.now() - Date.parse(i.cr + "T00:00:00Z")) / 864e5 <= newDaysArticles() + 1;
function newArticleCount() {
  const by = store.articles && store.articles.new_by_day;
  if (!by) return 0;
  const cut = new Date(Date.now() - (newDaysArticles() + 1) * 864e5).toISOString().slice(0, 10);
  return Object.entries(by).reduce((n, [day, count]) => n + (day > cut ? count : 0), 0);
}
async function loadReleases() {
  try {
    store.releases = await fetchJSON(`${RELEASES_URL}?d=${new Date().toISOString().slice(0, 13)}`, { cache: "no-cache" });
  } catch (e) { /* the notice is optional */ }
}
const dayText = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
function newReleases() {
  const items = store.releases?.items || [], cut = Date.now() - newDays() * 864e5;
  return items.filter((i) => !i.seeded && new Date(i.first_seen_utc).getTime() >= cut).sort((a, b) => (a.first_seen_utc < b.first_seen_utc ? 1 : -1));
}

/** The notice on the overview: what is new, or when the sources were last checked. */
function releaseNotice() {
  const rel = store.releases;
  if (!rel) return null;
  const fresh = newReleases();
  if (!fresh.length) {
    return el("p", { class: "note", style: "margin:-4px 0 14px" }, `Release check: NRB, NSO and Ministry of Finance pages were last read on ${dayText(rel.checked_utc)}; nothing new in the past ${daysText(newDays())}. `,
      el("a", { href: "#/releases", text: "See data releases" }), ".");
  }
  return el("div", { class: "msg ok notice", role: "status" }, el("b", { text: fresh.length === 1 ? "New release: " : `${fresh.length} new releases: ` }),
    fresh.slice(0, 3).flatMap((i, n) => [n ? "; " : "", el("a", { href: i.url, rel: "noopener", target: "_blank", text: i.title }), ` (${i.agency}, ${dayText(i.first_seen_utc)})`]),
    fresh.length > 3 ? `; and ${fresh.length - 3} more` : "", ". ", el("a", { href: "#/releases", text: "All data releases" }));
}

function renderReleases() {
  const page = $("#page"), rel = store.releases;
  const head = el("div", { class: "head" }, el("div", {}, el("h1", { text: "Data releases" }),
    el("p", { text: "The publication pages of Nepal Rastra Bank, the National Statistics Office and the Ministry of Finance are read twice a day, at about 5 am and 1 pm Nepal time. Anything newly published is listed here, and a new NRB data file starts the dashboard's data update on its own." })));
  if (!rel) { put(page, head, el("div", { class: "card" }, el("div", { class: "empty", text: "The release list has not been created yet. It appears after the first daily check." }))); return; }
  const fresh = newReleases(), freshKeys = new Set(fresh.map((i) => i.source + i.key));
  const state = { agency: "" };
  const tbody = el("tbody", {});
  const quiet = new Set(rel.sources.filter((z) => z.quiet).map((z) => z.id));      // long file lists: only their new items are shown
  const ordered = rel.items.filter((i) => !(i.seeded && quiet.has(i.source))).sort((a, b) => (Number(a.seeded) - Number(b.seeded)) || (a.seeded ? 0 : (a.first_seen_utc < b.first_seen_utc ? 1 : -1)));
  const sourceName = (id) => rel.sources.find((s) => s.id === id)?.name || id;
  const draw = () => {
    const rows = ordered.filter((i) => !state.agency || i.agency === state.agency);
    put(tbody, rows.slice(0, 250).map((i) => el("tr", {}, el("td", {}, i.seeded ? el("span", { class: "note", style: "margin:0", text: `Before ${dayText(i.first_seen_utc)}` }) : dayText(i.first_seen_utc),
      freshKeys.has(i.source + i.key) ? el("span", { class: "new-badge", text: "New" }) : null), el("td", { text: i.agency }),
      el("td", { class: "wrapcell" }, el("a", { href: i.url, rel: "noopener", target: "_blank", text: i.title })), el("td", { text: sourceName(i.source) }))));
    if (!rows.length) tbody.append(el("tr", {}, el("td", { colspan: "4", text: "Nothing listed for this agency yet." })));
  };
  const agencies = ["", ...new Set(rel.sources.map((s) => s.agency))];
  const filter = el("div", { class: "seg", role: "group", "aria-label": "Agency" }, agencies.map((a) => el("button", { type: "button", "aria-pressed": String(a === state.agency), text: a || "All",
    onclick: (e) => { state.agency = a; filter.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); draw(); } })));
  draw();
  const status = (s) => (s.ok ? `Read, ${s.listed} item${s.listed === 1 ? "" : "s"} listed` : s.last_ok_utc ? `Could not be reached; last read ${dayText(s.last_ok_utc)}` : "Could not be reached yet");
  put(page, head,
    fresh.length ? el("div", { class: "msg ok notice" }, el("b", { text: `${fresh.length} new in the past ${daysText(newDays())}.` }), " They are marked New below.")
      : el("div", { class: "msg info notice", text: `Nothing new in the past ${daysText(newDays())}. Last checked ${dayText(rel.checked_utc)}.` }),
    el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Releases" }),
      el("div", { class: "sub", text: "Newest first. Items that were already on a page when watching began are dated as before that day." })), el("div", { class: "card-actions" }, filter)),
      el("div", { class: "table-wrap", tabindex: "0", style: "max-height:560px" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "First seen" }), el("th", { text: "Agency" }), el("th", { text: "Release" }), el("th", { text: "Listed on" }))), tbody))),
    el("section", { class: "card flush", style: "margin-top:14px" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Pages that are watched" }),
      el("div", { class: "sub", text: `Last check: ${dayText(rel.checked_utc)}.` }))),
      el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Agency" }), el("th", { text: "Page" }), el("th", { text: "Result of the last check" }))),
        el("tbody", {}, rel.sources.map((s) => el("tr", {}, el("td", { text: s.agency }), el("td", {}, el("a", { href: s.url, rel: "noopener", target: "_blank", text: s.name })), el("td", { text: status(s) }))))))));
}

// ------------------------------------------------------------------ daily data
const DAILY_URL = "../data/daily/";
/* FCGO's daily receipts and payments: off for now. Its server does not answer from outside Nepal, so there is nothing to show yet.
   The collector and the code below stay; set this to true to bring the box, the status mark and the home page line back. */
const SHOW_FCGO = false;
const hourStamp = () => new Date().toISOString().slice(0, 13);
async function loadDaily() {
  try {
    store.daily = await fetchJSON(`${DAILY_URL}summary.json?d=${hourStamp()}`, { cache: "no-cache" });
  } catch (e) { /* the daily box is optional */ }
}
const dailyFile = (name) => fetchJSON(`${DAILY_URL}${name}.json?d=${hourStamp()}`);
const dayNo = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
const dayPoint = (iso, value) => ({ k: dayNo(iso), t: +iso.slice(0, 4) + (dayNo(iso) - dayNo(iso.slice(0, 4) + "-01-01")) / 365.25, label: fullDay(iso), value });
/** Tick marks for charts of daily points that span only a few months: single days, then the first of each month. */
function monthTicks(points) {
  if (points.length < 2) return undefined;
  const first = points[0], last = points[points.length - 1], days = last.k - first.k;
  if (days > 260) return undefined;
  if (days <= 45) {
    const step = Math.max(1, Math.ceil(points.length / 6));
    return points.filter((_, i) => (points.length - 1 - i) % step === 0).map((p) => ({ t: p.t, label: p.label.replace(/ \d{4}$/, "") }));
  }
  const out = [];
  for (let y = Math.floor(first.t); y <= Math.floor(last.t); y++) {
    for (let m = 1; m <= 12; m++) {
      const p = dayPoint(`${y}-${String(m).padStart(2, "0")}-01`, 0);
      if (p.t >= first.t && p.t <= last.t) out.push({ t: p.t, label: `1 ${MONTHS[m - 1]}` });
    }
  }
  return out.length ? out : undefined;
}
/** A rate that holds until it is changed, drawn as steps up to the given day. */
function stepPoints(pairs, until) {
  const out = [];
  pairs.forEach(([d, v], i) => {
    out.push(dayPoint(d, v));
    const next = pairs[i + 1] ? pairs[i + 1][0] : until;
    if (dayNo(next) - dayNo(d) > 1) { const hold = new Date((dayNo(next) - (pairs[i + 1] ? 1 : 0)) * 864e5).toISOString().slice(0, 10); out.push(dayPoint(hold, v)); }
  });
  return out;
}
const pctCell = (v) => (v === null || v === undefined ? el("td", { class: "num" }) : el("td", { class: "num move " + (v > 0 ? "up" : v < 0 ? "down" : "flat"), text: v === 0 ? "no change" : `${delta(v, 1)}%` }));

function dailyPrices(host, data) {
  const dates = Object.keys(data.days).sort(), latest = dates[dates.length - 1], now = data.days[latest];
  const back = (n) => { const target = new Date((dayNo(latest) - n) * 864e5).toISOString().slice(0, 10); return dates.filter((d) => d <= target).pop(); };
  const refs = [["day", "The day before", dates[dates.length - 2]], ["week", "A week earlier", back(7)], ["month", "A month earlier", back(30)]].filter((r) => r[2]);
  const prior = refs[0] ? data.days[refs[0][2]] : {};
  const biggest = Object.keys(now).filter((n) => prior[n]?.[2]).sort((a, b) => Math.abs(now[b][2] / prior[b][2] - 1) - Math.abs(now[a][2] / prior[a][2] - 1))[0];
  const state = { q: "", ref: refs[0]?.[0], sort: "move", pick: biggest || Object.keys(now)[0] };
  const summary = el("p", { class: "daily-line" }), tbody = el("tbody", {}), chart = el("div", {}), chartTitle = el("h3", {});
  const history = (name) => dates.filter((d) => data.days[d][name]).map((d) => [d, data.days[d][name]]);
  const drawChart = () => {
    const h = history(state.pick), pts = (i) => h.map(([d, v]) => dayPoint(d, v[i]));
    chartTitle.textContent = `${state.pick}: wholesale price per ${data.units[state.pick] || "kg"}`;
    put(chart);
    lineChart(chart, { label: `Price of ${state.pick}`, div: 1, zero: true, height: 230, xTicks: monthTicks(pts(2)), tipDigits: 2, noArea: true,
      series: [{ name: "Average", color: PALETTE[0], points: pts(2), solid: true }, { name: "Maximum", color: PALETTE[1], points: pts(1), thin: true, solid: true }, { name: "Minimum", color: PALETTE[2], points: pts(0), thin: true, solid: true }] });
  };
  const draw = () => {
    const ref = refs.find((r) => r[0] === state.ref), then = ref ? data.days[ref[2]] : {};
    let rows = Object.entries(now).map(([name, v]) => ({ name, v, change: then[name]?.[2] ? 100 * (v[2] / then[name][2] - 1) : null }));
    const moved = rows.filter((r) => r.change !== null);
    summary.textContent = ref ? `Of ${moved.length} items priced on both days, ${moved.filter((r) => r.change > 0).length} cost more and ${moved.filter((r) => r.change < 0).length} cost less on ${fullDay(latest)} than on ${fullDay(ref[2])}.`
      : `${rows.length} items were priced on ${fullDay(latest)}. Changes appear once a second day has been collected.`;
    const q = state.q.trim().toLowerCase();
    if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q));
    rows.sort(state.sort === "name" ? (a, b) => a.name.localeCompare(b.name) : state.sort === "price" ? (a, b) => b.v[2] - a.v[2]
      : (a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0) || a.name.localeCompare(b.name));
    put(tbody, rows.map((r) => el("tr", { class: r.name === state.pick ? "picked" : null },
      el("td", {}, el("button", { type: "button", class: "linkish", text: r.name, title: "Show the price history", onclick: () => { state.pick = r.name; drawChart(); draw(); } })),
      el("td", { text: data.units[r.name] || "kg" }), el("td", { class: "num", text: fmt(r.v[0], 0) }), el("td", { class: "num", text: fmt(r.v[1], 0) }), el("td", { class: "num strong", text: fmt(r.v[2], 2) }),
      pctCell(r.change === null ? null : Math.round(r.change * 10) / 10), el("td", { class: "spark" }, sparkline(history(r.name).slice(-30).map(([d, v]) => dayPoint(d, v[2])))))));
    if (!rows.length) tbody.append(el("tr", {}, el("td", { colspan: "7", text: "No commodity matches the search." })));
  };
  const seg = (items, key) => { const box = el("div", { class: "seg", role: "group" }, items.map(([value, label]) => el("button", { type: "button", "aria-pressed": String(state[key] === value), text: label,
    onclick: (e) => { state[key] = value; box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); draw(); } }))); return box; };
  put(host, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Wholesale prices at Kalimati market, ${fullDay(latest)}` }),
      el("div", { class: "sub", text: `Rupees per unit, as collected by the market board. ${dates.length} day${dates.length === 1 ? "" : "s"} on file, from ${fullDay(dates[0])}.` })),
      el("div", { class: "card-actions" }, el("a", { class: "btn", href: data.source + "/price", target: "_blank", rel: "noopener", text: "Source" }))),
    el("div", { class: "daily-body" }, summary,
      el("div", { class: "daily-controls" }, el("input", { type: "search", placeholder: "Search a commodity, e.g. tomato", "aria-label": "Search commodities", oninput: (e) => { state.q = e.target.value; draw(); } }),
        refs.length ? el("div", { class: "field" }, el("span", { class: "lbl", text: "Compare with" }), seg(refs.map((r) => [r[0], r[1]]), "ref")) : null,
        el("div", { class: "field" }, el("span", { class: "lbl", text: "Order by" }), seg([["move", "Largest change"], ["price", "Price"], ["name", "Name"]], "sort"))),
      el("div", { class: "daily-split" },
        el("div", { class: "table-wrap", tabindex: "0", style: "max-height:520px" }, el("table", { class: "zebra" }, el("thead", {}, el("tr", {}, el("th", { text: "Commodity" }), el("th", { text: "Unit" }), el("th", { class: "num", text: "Minimum" }),
          el("th", { class: "num", text: "Maximum" }), el("th", { class: "num", text: "Average" }), el("th", { class: "num", text: "Change" }), el("th", { text: "Last 30 days" }))), tbody)),
        el("div", { class: "daily-side" }, chartTitle, legend([{ name: "Average", color: PALETTE[0] }, { name: "Maximum", color: PALETTE[1] }, { name: "Minimum", color: PALETTE[2] }]), chart,
          el("p", { class: "note", text: "Select a commodity in the table to see its price history." })))));
  draw(); drawChart();
}

function dailyArrivals(host, data) {
  const dates = Object.keys(data.totals).sort(), latest = dates[dates.length - 1];
  const total = data.totals[latest], prev = dates.length > 1 ? data.totals[dates[dates.length - 2]] : null;
  const bars = el("div", {}), top = el("div", {});
  put(host, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Produce arriving at Kalimati market, ${fullDay(latest)}` }),
      el("div", { class: "sub" }, `${fmt(total / 1000, 0)} tonnes arrived`, prev ? ", " : null, prev ? moved(total - prev, `${delta(100 * (total / prev - 1), 0)}%`) : null, prev ? " on the day before" : null, ". The market reports arrivals a day after they happen.")),
      el("div", { class: "card-actions" }, el("a", { class: "btn", href: data.source + "/daily-arrivals", target: "_blank", rel: "noopener", text: "Source" }))),
    el("div", { class: "daily-body daily-split even" }, el("div", {}, el("h4", { text: "Total arrivals by day, tonnes" }), bars), el("div", {}, el("h4", { text: `Largest arrivals on ${shortDay(latest)}, tonnes` }), top)));
  columnChart(bars, { points: dates.slice(-90).map((d) => dayPoint(d, data.totals[d] / 1000)), div: 1, digits: 0, name: "Arrivals", suffix: " tonnes", height: 250, tick: (p) => p.label.replace(/ \d{4}$/, "") });
  hbarChart(top, Object.entries(data.days[latest]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, v]) => ({ name, value: v / 1000 })), 1);
}

function dailyBanks(host, sum, rates) {
  const ind = sum.nrb?.indicators, today = nepalNow().toISOString().slice(0, 10);
  const head = (title, sub, href) => el("div", { class: "card-head" }, el("div", {}, el("h3", { text: title }), el("div", { class: "sub", text: sub })),
    el("div", { class: "card-actions" }, el("a", { class: "btn", href, target: "_blank", rel: "noopener", text: "Source" })));
  const cards = [];
  if (ind) {
    const rows = Object.keys(ind.labels).filter((k) => ind.values[k] !== undefined).map((k) => {
      const v = ind.values[k], p = ind.previous?.[k], pct = ind.units[k] === "Percent", money = (x) => (pct ? `${fmt(x, 2)}%` : `Rs ${fmt(x, 0)} billion`);
      return el("tr", {}, el("td", { text: ind.labels[k] }), el("td", { class: "num strong", text: money(v) }), el("td", { class: "num", text: p === undefined ? "" : money(p) }),
        el("td", { class: "num " + (p === undefined ? "" : tone(v - p)), text: p === undefined ? "" : v === p ? "no change" : pct ? `${delta(v - p, 2)} points` : `${delta(v - p, 0)} billion` }));
    });
    cards.push(el("section", { class: "card flush" }, head("Deposits and lending of banks and financial institutions", "NRB shows the two latest days on its home page; a longer history builds up here day by day.", "https://www.nrb.org.np/"),
      el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), el("th", { class: "num", text: fullDay(ind.date) }),
        el("th", { class: "num", text: ind.previous_date ? fullDay(ind.previous_date) : "" }), el("th", { class: "num", text: "Change" }))), el("tbody", {}, rows)))));
  }
  if (rates) {
    const S = rates.series, chart = el("div", {}), state = { years: 2 };
    const lines = [["interbank", "Interbank rate", PALETTE[0], false], ["tbill_91", "91-day Treasury bill", PALETTE[1], false], ["policy_rate", "Policy rate", PALETTE[4], true],
      ["ceiling_rate", "Corridor ceiling", CONTEXT[0], true], ["floor_rate", "Corridor floor", CONTEXT[0], true]].filter((l) => S[l[0]]?.points.length);
    const draw = () => {
      const from = `${+today.slice(0, 4) - state.years}${today.slice(4)}`;
      const series = lines.map(([key, name, color, step]) => {
        const pairs = S[key].points, inside = pairs.filter((p) => p[0] >= from), before = pairs.filter((p) => p[0] < from).pop();
        const use = step && before ? [[from, before[1]], ...inside] : inside;
        return { name, color, thin: step, solid: true, points: step ? stepPoints(use, today) : use.map(([d, v]) => dayPoint(d, v)) };
      });
      put(chart);
      lineChart(chart, { label: "Short-term interest rates", div: 1, zero: true, height: 280, suffix: "%", tipDigits: 2, series });
    };
    const seg = el("div", { class: "seg", role: "group", "aria-label": "Period" }, [[1, "1 year"], [2, "2 years"], [4, "4 years"]].map(([n, label]) => el("button", { type: "button", "aria-pressed": String(n === state.years), text: label,
      onclick: (e) => { state.years = n; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); draw(); } })));
    const table = el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Rate" }), el("th", { class: "num", text: "Latest" }), el("th", { text: "Date" }), el("th", { class: "num", text: "Before that" }), el("th", { text: "Date" }))),
      el("tbody", {}, Object.values(S).filter((s) => s.points.length).map((s) => { const a = s.points[s.points.length - 1], b = s.points[s.points.length - 2];
        return el("tr", {}, el("td", { text: s.label }), el("td", { class: "num strong", text: `${fmt(a[1], 2)}%` }), el("td", { text: fullDay(a[0]) }), el("td", { class: "num", text: b ? `${fmt(b[1], 2)}%` : "" }), el("td", { text: b ? fullDay(b[0]) : "" })); })));
    const card = el("section", { class: "card flush" }, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Short-term interest rates" }),
        el("div", { class: "sub", text: "Percent a year. The interbank rate is daily; Treasury bill rates are set at each auction, and the line joins the auction dates." })),
        el("div", { class: "card-actions" }, seg, el("a", { class: "btn", href: rates.source, target: "_blank", rel: "noopener", text: "Source" }))),
      el("div", { class: "daily-body daily-split even" }, el("div", {}, legend(lines.map(([, name, color]) => ({ name, color }))), chart), el("div", { class: "table-wrap", style: "max-height:330px" }, table)));
    cards.push(card);
    queueMicrotask(draw);
  }
  put(host, ...cards);
}

function dailyForex(host, data) {
  const dates = Object.keys(data.days).sort(), latest = dates[dates.length - 1], now = data.days[latest];
  const back = (n) => { const target = new Date((dayNo(latest) - n) * 864e5).toISOString().slice(0, 10); return dates.filter((d) => d <= target).pop(); };
  const week = data.days[back(7)] || {}, year = data.days[back(365)] || {};
  const NAMES = { USD: "US dollar", EUR: "Euro", GBP: "Pound sterling", INR: "Indian rupee", CNY: "Chinese yuan", JPY: "Japanese yen", AUD: "Australian dollar", SAR: "Saudi riyal", QAR: "Qatari riyal", AED: "UAE dirham", MYR: "Malaysian ringgit", KRW: "South Korean won" };
  const state = { pick: "USD" }, chart = el("div", {}), title = el("h4", {}), tbody = el("tbody", {});
  const change = (code, then) => (then[code] ? Math.round(1000 * (now[code][1] / then[code][1] - 1)) / 10 : null);
  const drawChart = () => {
    title.textContent = `${NAMES[state.pick] || state.pick}: selling rate, rupees per ${data.units[state.pick] > 1 ? data.units[state.pick] + " units" : "unit"}`;
    put(chart);
    lineChart(chart, { label: `Exchange rate of the ${NAMES[state.pick]}`, div: 1, height: 250, tipDigits: 2, series: [{ name: "Selling rate", color: PALETTE[0], solid: true, points: dates.filter((d) => data.days[d][state.pick]).map((d) => dayPoint(d, data.days[d][state.pick][1])) }] });
  };
  const draw = () => put(tbody, Object.keys(NAMES).filter((c) => now[c]).map((c) => el("tr", { class: c === state.pick ? "picked" : null },
    el("td", {}, el("button", { type: "button", class: "linkish", text: NAMES[c], onclick: () => { state.pick = c; drawChart(); draw(); } }), el("small", { class: "muted", text: ` ${c}` })),
    el("td", { class: "num", text: String(data.units[c] || 1) }), el("td", { class: "num", text: fmt(now[c][0], 2) }), el("td", { class: "num strong", text: fmt(now[c][1], 2) }), pctCell(change(c, week)), pctCell(change(c, year)))));
  put(host, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Exchange rates fixed by NRB for ${fullDay(latest)}` }),
      el("div", { class: "sub", text: "Rupees for the number of units shown. A positive change means the rupee has weakened against that currency." })),
      el("div", { class: "card-actions" }, el("a", { class: "btn", href: data.source, target: "_blank", rel: "noopener", text: "Source" }))),
    el("div", { class: "daily-body daily-split even" },
      el("div", { class: "table-wrap", style: "max-height:420px" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Currency" }), el("th", { class: "num", text: "Units" }), el("th", { class: "num", text: "Buying" }),
        el("th", { class: "num", text: "Selling" }), el("th", { class: "num", text: "In a week" }), el("th", { class: "num", text: "In a year" }))), tbody)),
      el("div", {}, title, chart)));
  draw(); drawChart();
}

// NRB's daily series of the financial sector: workbooks that NRB adds to from time to time (scripts/build_nrb_daily.py).
const NRB_DAILY_URL = "../data/nrb/daily/";
const nrbDaily = (name) => fetchJSON(`${NRB_DAILY_URL}${name}.json?d=${hourStamp()}`, {}, 60000);
const yearsBack = (iso, n) => `${+iso.slice(0, 4) - n}${iso.slice(4)}`;
const onOrBefore = (pairs, iso) => { let hit = null; for (const p of pairs) { if (p[0] <= iso) hit = p; else break; } return hit; };
const runsTo = (to) => `NRB's file runs to ${fullDay(to)}; NRB adds to it from time to time, not every day.`;
const moveCell = (v, digits = 1) => (v === null || v === undefined ? el("td", { class: "num" }) : el("td", { class: "num move " + (v > 0 ? "up" : v < 0 ? "down" : "flat"), text: v === 0 ? "no change" : `${delta(v, digits)}%` }));
function periodSeg(state, redraw) {
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Period" }, [[1, "1 year"], [5, "5 years"], [0, "All"]].map(([n, label]) => el("button", { type: "button", "aria-pressed": String(n === state.years), text: label,
    onclick: (e) => { state.years = n; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); redraw(); } })));
  return seg;
}

function dailyLiquidity(host, data) {
  const S = data.series, end = data.to, state = { years: 1 }, liq = el("div", {}), rate = el("div", {});
  const from = () => (state.years ? yearsBack(end, state.years) : "");
  const cut = (key) => (S[key]?.points || []).filter((p) => p[0] >= from()).map(([d, v]) => dayPoint(d, v));
  const lines = [["interbank_overall", "Overall", PALETTE[0], false], ["interbank_primary", "Primary", PALETTE[1], true], ["interbank_secondary", "Secondary", PALETTE[2], true]].filter((l) => S[l[0]]?.points.length);
  const draw = () => {
    const lp = cut("liquidity");
    put(liq); put(rate);
    lineChart(liq, { label: "Banks' balance at NRB above the required reserve", div: 1000, height: 260, tipValue: (v) => `Rs ${fmt(v / 1000, 1)} billion`, xTicks: monthTicks(lp),
      series: [{ name: "Balance above the required reserve", color: PALETTE[0], solid: true, points: lp }] });
    lineChart(rate, { label: "Interbank rate", div: 1, zero: true, height: 260, suffix: "%", tipDigits: 2, noArea: true,
      series: [...lines].reverse().map(([key, name, color, thin]) => ({ name, color, thin, gap: 14, points: cut(key) })) });   // the overall rate is drawn last, on top; a fortnight without lending breaks the line
  };
  const rows = [];
  const lq = S.liquidity?.points || [];
  if (lq.length) {
    const a = lq[lq.length - 1], y = onOrBefore(lq, yearsBack(a[0], 1));
    rows.push(["Banks' balance at NRB above the required reserve", `Rs ${fmt(a[1] / 1000, 1)} billion`, a[0], y ? `Rs ${fmt(y[1] / 1000, 1)} billion` : ""]);
  }
  for (const [key, name] of lines) {
    const pts = S[key].points, a = pts[pts.length - 1], y = onOrBefore(pts, yearsBack(a[0], 1));
    rows.push([`Interbank rate: ${name.toLowerCase()}`, `${fmt(a[1], 2)}%`, a[0], y ? `${fmt(y[1], 2)}%` : ""]);
  }
  const lent = (S.interbank_amount?.points || []).filter((p) => p[1] > 0).pop();
  if (lent) {
    rows.push(["Interbank lending, latest day with lending", `Rs ${fmt(lent[1] / 1000, 1)} billion`, lent[0], ""]);
    const who = (key) => (S[key]?.points || []).find((p) => p[0] === lent[0]);
    const b = who("interbank_borrowers"), l = who("interbank_lenders");
    if (b && l) rows.push(["Institutions that borrowed and that lent on that day", `${b[1]} and ${l[1]}`, lent[0], ""]);
  }
  put(host, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Bank liquidity and the interbank rate" }), el("div", { class: "sub", text: runsTo(end) })),
      el("div", { class: "card-actions" }, periodSeg(state, draw), el("a", { class: "btn", href: data.source, target: "_blank", rel: "noopener", text: "Source" }))),
    el("div", { class: "daily-body daily-split even" },
      el("div", {}, el("h4", { text: "Banks' balance at NRB above the required reserve, Rs billion" }), liq),
      el("div", {}, el("h4", { text: "Interbank rate, percent a year" }), legend(lines.map(([, name, color]) => ({ name, color }))), rate)),
    el("div", { class: "table-wrap daily-tight" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Figure" }), el("th", { class: "num", text: "Latest" }), el("th", { text: "Date" }), el("th", { class: "num", text: "A year earlier" }))),
      el("tbody", {}, rows.map(([name, value, day, then]) => el("tr", {}, el("td", { text: name }), el("td", { class: "num strong", text: value }), el("td", { text: fullDay(day) }), el("td", { class: "num", text: then })))))),
    el("p", { class: "note", style: "padding:0 16px 12px", text: "The balance is what banks and financial institutions hold at NRB beyond the cash reserve they must keep; it goes below zero when they hold less than that. The jumps to about Rs 800 billion in late September and late October 2025 are in NRB's file as shown; they fall on the Dashain and Tihar holidays. Primary, secondary and overall are NRB's own headings for the interbank rate; the overall rate starts in July 2020, and a day without interbank lending has no rate. For the interbank rate after this file ends, see “Short-term interest rates” above." }));
  draw();
}

function dailyNepse(host, data) {
  const S = data.series, end = data.to, state = { years: 1, pick: "nepse", measure: "index" }, chart = el("div", {}), title = el("h4", {}), tbody = el("tbody", {}), sectors = {};
  const tail = (key) => { const pts = S[key]?.points || []; return pts[pts.length - 1]; };
  const moved = (key, days) => {
    const pts = S[key]?.points || [], a = pts[pts.length - 1];
    if (!a) return null;
    const b = days ? onOrBefore(pts, new Date((dayNo(a[0]) - days) * 864e5).toISOString().slice(0, 10)) : pts[pts.length - 2];
    return b && b[1] ? Math.round(10000 * (a[1] / b[1] - 1)) / 100 : null;
  };
  const nameOf = (key) => (key === "nepse" ? "NEPSE index" : data.latest.find((r) => r.key === key)?.name || key);
  const history = () => {
    if (state.pick === "nepse") return Promise.resolve(S[state.measure === "index" ? "nepse" : "market_cap"]?.points || []);
    sectors[state.pick] = sectors[state.pick] || nrbDaily(`sectors/${state.pick}`).catch((e) => { delete sectors[state.pick]; throw e; });
    return sectors[state.pick].then((d) => d[state.measure] || []);
  };
  const drawChart = () => {
    const pick = state.pick, measure = state.measure, years = state.years, cap = measure === "market_cap";
    title.textContent = pick === "nepse" ? (cap ? "Market capitalisation of all listed companies, Rs billion" : "NEPSE index") : `${nameOf(pick)}: ${cap ? "market capitalisation, Rs billion" : "sector index"}`;
    history().then((pairs) => {
      if (pick !== state.pick || measure !== state.measure || years !== state.years) return;
      const from = years ? yearsBack(end, years) : "", pts = pairs.filter((p) => p[0] >= from).map(([d, v]) => dayPoint(d, v));
      put(chart);
      if (!pts.length) { put(chart, el("div", { class: "empty", text: cap ? `NRB's file has no market capitalisation for ${nameOf(pick).toLowerCase()}.` : "No figures for this period." })); return; }
      lineChart(chart, { label: title.textContent, div: cap ? 1000 : 1, height: 300, xTicks: monthTicks(pts), tipValue: cap ? (v) => `Rs ${fmt(v / 1000, 1)} billion` : (v) => fmt(v, 2),
        series: [{ name: cap ? "Market capitalisation" : "Index", color: PALETTE[0], solid: true, points: pts }] });
    }).catch(() => put(chart, el("div", { class: "empty", text: "This sector's history could not be loaded." })));
  };
  const total = tail("market_cap");
  const drawRows = () => {
    const nep = tail("nepse");
    const rows = [{ key: "nepse", name: "All sectors (NEPSE index)", index: nep?.[1], day: moved("nepse", 0), year: moved("nepse", 365), cap: total?.[1], share: total ? 100 : null }, ...data.latest];
    put(tbody, rows.map((r) => el("tr", { class: r.key === state.pick ? "picked" : null },
      el("td", {}, el("button", { type: "button", class: "linkish", text: r.name, "aria-pressed": String(r.key === state.pick), onclick: () => { state.pick = r.key; drawChart(); drawRows(); } })),
      el("td", { class: "num strong", text: r.index === null || r.index === undefined ? "" : fmt(r.index, 2) }), moveCell(r.day, 2), moveCell(r.year, 1),
      el("td", { class: "num", text: r.cap === null || r.cap === undefined ? "" : fmt(r.cap / 1000, 1) }), el("td", { class: "num", text: r.share === null || r.share === undefined ? "" : `${fmt(r.share, 1)}%` }))));
  };
  const change = (v, digits, text) => (v === null ? null : el("small", { class: tone(v) }, v === 0 ? `no change ${text}` : `${delta(v, digits)}% ${text}`));
  const fig = (label, key, digits, value) => { const a = tail(key); return a ? el("div", {}, el("span", { text: label }), el("b", { text: value ? value(a[1]) : fmt(a[1], digits) }), change(moved(key, 0), 2, "on the day"), change(moved(key, 365), 1, "in a year")) : null; };
  const measureSeg = el("div", { class: "seg", role: "group", "aria-label": "Measure" }, [["index", "Index"], ["market_cap", "Market capitalisation"]].map(([key, label]) => el("button", { type: "button", "aria-pressed": String(key === state.measure), text: label,
    onclick: (e) => { state.measure = key; measureSeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); drawChart(); } })));
  const odd = (data.left_out || []).filter((x) => /far from/.test(x)).length;
  put(host, el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `NEPSE index and market capitalisation on ${fullDay(end)}` }), el("div", { class: "sub", text: runsTo(end) })),
      el("div", { class: "card-actions" }, el("a", { class: "btn", href: data.source, target: "_blank", rel: "noopener", text: "Source" }))),
    el("div", { class: "daily-figs" }, fig("NEPSE index", "nepse", 2), fig("Market capitalisation", "market_cap", 1, (v) => `Rs ${fmt(v / 1000, 1)} billion`), fig("Sensitive index", "sensitive", 2), fig("Sensitive float index", "sensitive_float", 2)),
    el("div", { class: "daily-body daily-split even" },
      el("div", {}, el("div", { class: "daily-controls" }, measureSeg, periodSeg(state, drawChart)), title, chart),
      el("div", { class: "table-wrap daily-tight" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: "Sector" }), el("th", { class: "num", text: "Index" }), el("th", { class: "num", text: "On the day" }),
        el("th", { class: "num", text: "In a year" }), el("th", { class: "num" }, "Market cap", el("small", { text: "Rs billion" })), el("th", { class: "num" }, "Share", el("small", { text: "of market cap" })))), tbody))),
    el("p", { class: "note", style: "padding:0 16px 12px", text: `Choose a sector to chart it. The change on the day is from the trading day before. NEPSE has regrouped sectors over the years (hydropower, microfinance, non-life insurance and investment were each split off from another group), so a sector's long history has breaks at those dates.${odd ? ` ${odd} figures in NRB's file that were far out of line with the days either side of them are left out.` : ""} Market capitalisation by sector starts on 18 September 2003.` }));
  drawRows(); drawChart();
}

function dailyFcgo(sum) {
  const src = sum.sources?.fcgo, f = sum.fcgo || {};
  const head = el("div", { class: "card-head" }, el("div", {}, el("h3", { text: "Government receipts and payments (FCGO)" }),
    el("div", { class: "sub", text: "Daily receipts and payments status of the Financial Comptroller General Office." })),
    el("div", { class: "card-actions" }, el("a", { class: "btn", href: "https://dailybudgetary.fcgo.gov.np/", target: "_blank", rel: "noopener", text: "Open FCGO's page" })));
  if (f.date && f.receipts) {
    const NAMES = { tax_revenue: "Tax revenue", non_tax_revenue: "Non-tax revenue", grants: "Grants", other_receipts: "Other receipts" };
    return el("section", { class: "card flush" }, head, el("div", { class: "table-wrap" }, el("table", { class: "flat" }, el("thead", {}, el("tr", {}, el("th", { text: `Receipts, ${fullDay(f.date)}` }), el("th", { class: "num", text: "On the day" }), el("th", { class: "num", text: "Fiscal year to date" }))),
      el("tbody", {}, Object.entries(f.receipts).map(([k, v]) => el("tr", {}, el("td", { text: NAMES[k] || k }), el("td", { class: "num", text: v.today === null ? "" : fmt(v.today, 0) }), el("td", { class: "num strong", text: v.to_date === null ? "" : fmt(v.to_date, 0) })))))),
      el("p", { class: "note", style: "padding:0 16px 12px", text: "Amounts as FCGO reports them. Payments are stored with each day's file and are shown here once their layout has been confirmed." }));
  }
  return el("section", { class: "card flush" }, head, el("div", { class: "daily-body" }, el("div", { class: "msg warn", style: "margin:0" },
    el("b", { text: "Not collected yet. " }), "FCGO's server does not answer requests from outside Nepal, so GitHub's machines cannot read it",
    src?.checked ? ` (last attempt ${dayText(src.checked)}: ${src.error || "no answer"})` : "", ". The collector is ready and tries again on every run."),
    el("p", { class: "note", text: "It will work from any computer in Nepal: register that computer as a self-hosted GitHub runner for this repository and set the repository variable NEPAL_RUNNER to yes. The workflow then reads FCGO from there twice a day." })));
}

function renderDaily() {
  const token = store.token, page = $("#page"), sum = store.daily;
  const head = el("div", { class: "head" }, el("div", {}, el("h1", { text: "Daily data" }),
    el("p", { text: "Figures that change every day: wholesale vegetable and fruit prices and arrivals at Kalimati market, NRB's daily banking figures, interest rates and exchange rates. Collected twice a day, at about 5 am and 1 pm Nepal time. NRB's daily series of bank liquidity, the interbank market and the NEPSE index are shown as far as NRB's own files run." })));
  if (!sum) { put(page, head, el("div", { class: "card" }, el("div", { class: "empty", text: "The daily figures have not been collected yet. They appear after the first run of the daily workflow." }))); return; }
  const status = el("div", { class: "daily-status" }, Object.entries(sum.sources || {}).filter(([key]) => SHOW_FCGO || key !== "fcgo").map(([, s]) => el("div", { class: "src " + (s.ok ? "ok" : "bad") }, el("i", {}), el("b", { text: s.name }),
    el("span", { text: s.ok ? `read ${dayText(s.checked)}${s.latest ? `, data to ${fullDay(s.latest)}` : ""}` : `not reached on ${dayText(s.checked)}${s.last_success ? `; last read ${dayText(s.last_success)}` : ""}` }))));
  const slot = (text) => el("section", { class: "card flush" }, el("div", { class: "empty", text }));
  const prices = slot("Loading market prices…"), arrivals = slot("Loading arrivals…"), banks = el("div", { class: "daily-stack" }, slot("Loading interest rates…")), forex = slot("Loading exchange rates…");
  const liquidity = slot("Loading liquidity and the interbank rate…"), nepse = slot("Loading the NEPSE index…");
  put(page, head, status, el("h2", { class: "section-title", text: "Kalimati fruit and vegetable market" }), prices, arrivals,
    el("h2", { class: "section-title", text: "Banks, interest rates and the exchange rate" }), banks, forex,
    el("h2", { class: "section-title", text: "Money market and stock market: NRB's daily series" }), liquidity, nepse,
    ...(SHOW_FCGO ? [el("h2", { class: "section-title", text: "Government treasury" }), dailyFcgo(sum)] : []));
  const fillNrb = (host, name, draw, label) => nrbDaily(name).then((data) => { if (token === store.token) draw(host, data); })
    .catch(() => { if (token === store.token) put(host, el("div", { class: "empty", text: `${label} could not be loaded.` })); });
  fillNrb(liquidity, "nrb_liquidity", dailyLiquidity, "Liquidity and the interbank rate");
  fillNrb(nepse, "nrb_nepse", dailyNepse, "The NEPSE index");
  const fill = (host, name, draw, label) => dailyFile(name).then((data) => { if (token === store.token) draw(host, data); })
    .catch(() => { if (token === store.token) put(host, el("div", { class: "empty", text: `${label} could not be loaded.` })); });
  fill(prices, "kalimati_prices", dailyPrices, "Market prices");
  fill(arrivals, "kalimati_arrivals", dailyArrivals, "Arrivals");
  fill(forex, "nrb_forex", dailyForex, "Exchange rates");
  dailyFile("nrb_rates").then((rates) => { if (token === store.token) dailyBanks(banks, sum, rates); }).catch(() => { if (token === store.token) dailyBanks(banks, sum, null); });
}

// ------------------------------------------------------------------ publications
const LIBRARY_URL = "../data/library/library.json";
const BS_MONTH_NAMES = ["Baishakh", "Jestha", "Asar", "Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra"];
const AGENCY_NAMES = { NRB: "Nepal Rastra Bank", MoF: "Ministry of Finance", NPC: "National Planning Commission", NSO: "National Statistics Office",
  WB: "World Bank", IMF: "International Monetary Fund", ADB: "Asian Development Bank", Koshi: "Koshi Province", Madhesh: "Madhesh Province", Bagmati: "Bagmati Province", Gandaki: "Gandaki Province",
  Lumbini: "Lumbini Province", Karnali: "Karnali Province", Sudurpashchim: "Sudurpashchim Province",
  // think tanks: their own publications, read from their sites (scripts/collect_thinktanks.py)
  IIDS: "Institute for Integrated Development Studies (IIDS)", SAWTEE: "South Asia Watch on Trade, Economics and Environment (SAWTEE)", NEF: "Nepal Economic Forum",
  Samriddhi: "Samriddhi Foundation", NIPoRe: "Nepal Institute for Policy Research (NIPoRe)", NDRI: "Nepal Development Research Institute (NDRI)",
  ICIMOD: "ICIMOD", PRI: "Policy Research Institute", NIICE: "NIICE", NCCR: "Nepal Centre for Contemporary Research", NPI: "Nepal Policy Institute", "ISET-Nepal": "ISET-Nepal",
  Other: "Other publishers" };
const PUB_SHORTCUTS = [["Budget speeches", "g=budget"], ["Economic survey", "g=survey"], ["Monetary policy", "g=monetary_policy"], ["Macroeconomic situation", "g=macro"],
  ["NRB study reports", "g=study_reports"], ["Key financial indicators of banks", "g=bfi_indicators"], ["Monthly statistics", "g=banking_stats&c=Monthly+Statistics"],
  ["Periodic plans", "g=npc_plans"], ["IMF country reports", "g=imf"], ["World Bank reports", "g=wb_reports"], ["ADB publications", "g=adb"],
  ["Economic activities by province", "g=activity"], ["Directives and circulars", "g=directives"]];
/** Whether a publication came out, or (if undated) was first seen, within the "New" period (newDays()). */
const freshDay = (day) => !!day && (Date.now() - Date.parse(day + "T00:00:00Z")) / 864e5 <= newDays() + 1 && Date.parse(day + "T00:00:00Z") - Date.now() < 3 * 864e5;
/* New: dated within the "New" period; or first seen in them, if undated or dated only to a recent month. */
const isNewPub = (i) => freshDay(i.d) || (freshDay(i.n) && (!i.d || (!!i.mo && (Date.now() - Date.parse(i.d + "T00:00:00Z")) / 864e5 <= 62)));
const newBadge = () => el("span", { class: "new-badge", title: `Published in the last ${daysText(newDays())}`, text: "New" });
/* A second check on machine-translated names: one that reads like a sentence from elsewhere is not shown (the index applies stricter checks). */
const NOT_A_TITLE = /^(in the meantime|in addition|in fact|however|in the past|in the united|this article|it is |there (is|are) |as a result|for example|in recent years)|\b(we|my|our|you|your)\b|united states|united kingdom|bank of england|jehovah|bathroom/i;
const cleanName = (i) => { if (i.m && i.e && (NOT_A_TITLE.test(i.e) || /\b(I|I'm|I've)\b/.test(i.e) || i.e.length > 2.3 * i.t.length + 10)) { delete i.e; delete i.m; } return i; };
/** A publication's title, with its English name beneath when the title is in Nepali. */
const pubName = (i) => (i.e ? el("span", { class: "pub-en", title: i.m ? "English name by machine translation; it may be imperfect" : "English name" }, i.e, i.m ? el("i", { text: " (machine translation)" }) : null) : null);
async function loadRecent() {
  try {
    store.recent = await fetchJSON(`../data/library/recent.json?d=${hourStamp()}`, { cache: "no-cache" });
    (store.recent.items || []).forEach(cleanName);
  } catch (e) { /* the box of new publications is optional */ }
}
const newPubs = () => ((store.recent || {}).items || []).filter(isNewPub);
/** Home page: what the four agencies published in the last fifteen days. */
function newPublications() {
  const fresh = newPubs();
  if (!fresh.length) return null;
  return el("section", { class: "card newpubs", "aria-label": "New publications" },
    el("div", { class: "newpubs-head" }, el("h2", {}, "New publications ", newBadge()), el("span", { text: `${fresh.length} in the last ${daysText(newDays())}` }),
      el("a", { href: "#/publications?new=1", text: "See all" })),
    el("ul", {}, fresh.slice(0, 6).map((i) => el("li", {}, el("a", { href: i.f || i.u, target: "_blank", rel: "noopener", text: i.t }), pubName(i),
      el("small", { text: `${AGENCY_NAMES[i.a] || i.a} · ${pubDate(i)}` })))));
}
const plainText = (s) => String(s).toLowerCase().replace(/[०-९]/g, (d) => "०१२३४५६७८९".indexOf(d));
let libraryPromise = null;
function loadLibrary() {
  if (!libraryPromise) {
    libraryPromise = fetchJSON(`${LIBRARY_URL}?d=${hourStamp()}`, {}, 60000).then((lib) => {
      const labels = Object.fromEntries(lib.groups.map((g) => [g.key, g.label]));
      for (const i of lib.items) {            // searched in three layers: the title, the collection, and where it came from
        cleanName(i);
        i.ht = plainText(`${i.t} ${i.e || ""} ${i.k || ""}`);
        i.hc = plainText(`${i.c} ${i.ce || ""} ${labels[i.g] || ""}`);
        i.fresh = isNewPub(i);
        i.h = `${i.ht} ${i.hc} ${plainText(`${i.o || ""} ${AGENCY_NAMES[i.a] || ""} ${i.a} ${(i.d || "").slice(0, 4)} ${i.b ? i.b.slice(0, 4) : ""}`)}`;
      }
      return lib;
    }).catch((e) => { libraryPromise = null; throw e; });
  }
  return libraryPromise;
}
const pubDate = (i) => (i.b ? `${+i.b.slice(8, 10)} ${BS_MONTH_NAMES[+i.b.slice(5, 7) - 1]} ${i.b.slice(0, 4)} BS` : i.d ? (i.mo ? `${MONTHS[+i.d.slice(5, 7) - 1]} ${i.d.slice(0, 4)}` : fullDay(i.d)) : "");
const fileSize = (n) => (n >= 1048576 ? `${fmt(n / 1048576, 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileKind = (url) => ((/\.([a-z0-9]{2,4})(?:$|\?)/i.exec(url) || [])[1] || "file").toUpperCase();

/** The search box used on the home page and on the publications page. */
/** Types the size of the collection, then example searches, into the empty search box, letter by letter. */
function typePlaceholder(input, lead, examples) {
  const lines = [lead, ...examples];
  input.placeholder = lead;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let line = 0, at = 0, hold = 0, back = false;
  const timer = setInterval(() => {
    if (!input.isConnected) { if (hold++ > 40) clearInterval(timer); return; }       // the box was replaced by another page
    if (document.activeElement === input || input.value) return;
    if (hold > 0) { hold--; return; }
    const text = lines[line];
    at += back ? -2 : 1;
    if (!back && at >= text.length) { at = text.length; back = true; hold = line ? 16 : 34; }
    else if (back && at <= 0) { at = 0; back = false; line = (line + 1) % lines.length; hold = 4; }
    input.placeholder = (line ? "Try: " : "") + text.slice(0, at) + (back && at === text.length ? "" : "▏");
  }, 70);
}
/** The search box of the Publications page: publications only. */
function pubSearchForm(value, onInput) {
  const pubs = (store.recent || {}).total;
  const input = el("input", { type: "search", value: value || "", placeholder: "Search publications", "aria-label": "Search publications", autocomplete: "off" });
  setTimeout(() => typePlaceholder(input, pubs ? `Search ${fmt(pubs, 0)} publications` : "Search publications", ["budget speech 2083/84", "monetary policy", "sixteenth plan", "IMF Article IV", "key financial indicators"]), 0);
  const form = el("form", { class: "pub-search", role: "search", onsubmit: (e) => { e.preventDefault(); onInput(input.value, true); } },
    input, el("button", { class: "btn primary", type: "submit", text: "Search" }));
  input.addEventListener("input", () => onInput(input.value, false));
  return form;
}
/** Pages of the site that the home search can lead to. */
const sitePages = () => SECTIONS.map((x) => ({ label: x.label, text: `${x.label} ${x.lead || ""} ${x.find || ""}`, href: `#/${x.key}` })).concat(
  [{ label: "Kalimati vegetable and fruit prices", text: "kalimati vegetable fruit prices arrivals market daily", href: "#/daily" },
   { label: "Exchange rates, daily", text: "exchange rate dollar forex currency daily", href: "#/daily" },
   { label: "Interest rates, daily", text: "interbank rate treasury bill deposit lending daily", href: "#/daily" }]);
/**
 * The search box of the home page: as the visitor types, a list drops down with the five best matches from everything
 * on the site (indicators, publications, journal articles and pages), and one line per collection to see all of its matches.
 */
function siteSearchForm() {
  const indicators = [...store.series.values()].filter((x) => x.active), pubs = (store.recent || {}).total, arts = (store.articles || {}).total;
  const input = el("input", { type: "search", placeholder: "Search the site", "aria-label": "Search indicators, publications and journal articles", autocomplete: "off",
    role: "combobox", "aria-expanded": "false", "aria-controls": "siteMatches", "aria-autocomplete": "list" });
  const lead = `Search ${fmt(indicators.length, 0)} indicators${pubs ? `, ${fmt(pubs, 0)} publications` : ""}${arts ? ` and ${fmt(arts, 0)} journal articles` : ""}`;
  setTimeout(() => typePlaceholder(input, lead, ["inflation", "budget speech 2083/84", "remittances", "non-performing loans", "monetary policy", "sixteenth plan"]), 0);
  const list = el("div", { class: "matches", id: "siteMatches", role: "listbox", hidden: "" });
  let docs = null, papers = null, asked = false, active = -1, rows = [];
  const fetchAll = () => {
    if (asked) return;
    asked = true;
    loadLibrary().then((lib) => { docs = lib; show(); }).catch(() => { docs = { items: [] }; show(); });
    loadArticles().then((data) => { papers = data; show(); }).catch(() => { papers = { items: [] }; show(); });
    loadResearch().then(show).catch(() => {});
  };
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  function show() {
    const q = input.value.trim(), words = plainText(q).split(/\s+/).filter(Boolean);
    if (!words.length || !input.isConnected) { close(); return; }
    const whole = words.map((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?($|[^a-z0-9])`));
    const points = (text) => words.every((w) => text.includes(w)) ? words.reduce((n, w, k) => n + (whole[k].test(text) ? 2 : 1), 0) + (text.startsWith(words[0]) ? 1 : 0) : 0;
    const found = [], counts = { pubs: 0, arts: 0, data: 0 };
    for (const x of indicators) { const p = points(plainText(x.label)); if (p) { counts.data++; found.push({ p: p + 0.5, d: "9999", kind: "Indicator", label: x.label, sub: `${x.frequency}, ${x.category}`, href: `#/explorer?s=${encodeURIComponent(x.id)}` }); } }
    for (const x of sitePages()) { const p = points(plainText(x.text)); if (p) found.push({ p: p + 0.25, d: "9998", kind: "Page", label: x.label, sub: "on this site", href: x.href }); }
    if (store.research) {
      for (const t of store.research.tanks.items) { const p = points(t.ht); if (p) found.push({ p: p + 0.2, d: "9997", kind: "Think tank", label: `${t.short}: ${t.name}`, sub: t.kind, href: `#/thinktanks?q=${encodeURIComponent(t.short)}` }); }
      for (const i of store.research.commentary.items) { const p = points(i.ht); if (p) found.push({ p: p - 0.1, d: i.d, kind: "Blog post", label: i.t, sub: `${i.src.name} · ${fullDay(i.d)}`, href: i.u, out: true }); }
      const sets = store.research.catalog.items.length ? store.research.catalog.items.map((m) => ({ ht: m.ht, title: m.t, years: m.years, sub: m.p || store.research.catalog.held[m.c].short }))
        : store.research.micro.items.map((m) => ({ ht: m.ht, title: m.title, years: m.years, sub: m.producer }));
      for (const m of sets) { const p = points(m.ht); if (p) found.push({ p: p + 0.1, d: `9${String(m.years).slice(0, 4)}`.slice(0, 4), kind: "Dataset", label: `${m.title}${m.years ? `, ${m.years}` : ""}`, sub: m.sub, href: `#/microdata?q=${encodeURIComponent(m.title)}` }); }
    }
    if (docs) for (const x of docs.items) { const p = points(x.ht); if (p) { counts.pubs++; found.push({ p, d: x.d || "", kind: "Publication", label: x.t, sub: `${AGENCY_NAMES[x.a] || x.a}${x.e ? ` · ${x.e}` : ""} · ${pubDate(x)}`, href: x.f || x.u, out: true }); } }
    if (papers) for (const x of papers.items) { const p = points(x.ht); if (p) { counts.arts++; found.push({ p, d: x.d || String(x.y), kind: "Journal article", label: x.t, sub: `${x.j}, ${x.y} · ABDC ${x.r}${x.q ? ` · SJR ${x.q}` : ""}`, href: `https://doi.org/${x.doi}`, out: true }); } }
    found.sort((x, y) => y.p - x.p || (x.d < y.d ? 1 : x.d > y.d ? -1 : 0));        // the best match first; among equals, the newest
    const best = [], per = {};
    for (const x of found) { per[x.kind] = (per[x.kind] || 0) + 1; if (per[x.kind] <= 2 || found.length < 6) best.push(x); if (best.length === 5) break; }
    for (const x of found) { if (best.length >= 5) break; if (!best.includes(x)) best.push(x); }
    const option = (x) => el("a", { class: "match", role: "option", href: x.href, target: x.out ? "_blank" : null, rel: x.out ? "noopener" : null },
      el("span", { class: "match-kind", text: x.kind }), el("span", { class: "match-text" }, el("b", { text: x.label }), el("small", { text: x.sub })));
    const more = [];
    if (counts.pubs) more.push(el("a", { class: "match all", role: "option", href: `#/publications?q=${encodeURIComponent(q)}` }, `All ${fmt(counts.pubs, 0)} publications matching “${q}”`));
    if (counts.arts) more.push(el("a", { class: "match all", role: "option", href: `#/articles?f=&t=${encodeURIComponent(q)}` }, `All ${fmt(counts.arts, 0)} journal articles matching “${q}”`));
    if (counts.data > 2) more.push(el("a", { class: "match all", role: "option", href: `#/explorer?q=${encodeURIComponent(q)}` }, `All ${fmt(counts.data, 0)} indicators matching “${q}”`));
    put(list, best.map(option), !docs || !papers ? el("div", { class: "match wait", text: "Looking through publications and journal articles…" }) : null,
      !best.length && docs && papers ? el("div", { class: "match wait", text: "Nothing on the site matches. Try fewer or different words." }) : null, more);
    rows = [...list.querySelectorAll("a.match")];
    active = -1;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }
  let timer = null;
  input.addEventListener("input", () => { fetchAll(); clearTimeout(timer); timer = setTimeout(show, 120); });
  input.addEventListener("focus", () => { fetchAll(); if (input.value.trim()) show(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { close(); return; }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length) {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      rows.forEach((r, k) => r.classList.toggle("on", k === active));
      rows[active].scrollIntoView({ block: "nearest" });
    }
  });
  const form = el("form", { class: "pub-search site-search", role: "search", onsubmit: (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (active >= 0 && rows[active]) rows[active].click();
    else if (rows.length) rows[0].click();
    else if (q) location.hash = `#/publications?q=${encodeURIComponent(q)}`;
  } }, el("div", { class: "site-search-box" }, input, list), el("button", { class: "btn primary", type: "submit", text: "Search" }));
  form.addEventListener("focusout", () => setTimeout(() => { if (!form.contains(document.activeElement)) close(); }, 150));
  return form;
}

function renderPublications(params) {
  const token = store.token, page = $("#page");
  const state = { q: params.get("q") || "", g: params.get("g") || "", a: params.get("a") || "", y: params.get("y") || "", c: params.get("c") || "", fresh: params.get("new") === "1", shown: 100 };
  const body = el("div", {}, el("div", { class: "card" }, el("div", { class: "empty", text: "Loading the publications index…" })));
  let timer = null, draw = () => {};
  const form = pubSearchForm(state.q, (v, now) => { state.q = v; state.shown = 100; clearTimeout(timer); timer = setTimeout(draw, now ? 0 : 180); });
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Publications" }),
    el("p", { text: "Budget speeches, economic surveys, periodic plans, monetary policy, macroeconomic reports, study reports, key financial indicators of banks, provincial economic activity studies, directives and statistics, indexed every day from Nepal Rastra Bank, the Ministry of Finance, the National Planning Commission and the National Statistics Office, with what the World Bank, the IMF and the Asian Development Bank publish on Nepal, the reports, papers and briefs of Nepal's think tanks, and the budget documents, plans, reports and notices of the provinces' economic ministries and planning commissions. A title in Nepali is followed by its English name. Each entry opens the original page or file." }))),
    form, body);
  loadLibrary().then((lib) => {
    if (token !== store.token) return;
    const labels = Object.fromEntries(lib.groups.map((g) => [g.key, g.label]));
    const years = [...new Set(lib.items.map((i) => (i.d || "").slice(0, 4)).filter(Boolean))].sort().reverse();
    const filters = el("div", { class: "pub-filters" }), results = el("div", {});
    const select = (label, key, options) => el("div", { class: "field" }, el("label", { text: label }),
      el("select", { "aria-label": label, onchange: (e) => { state[key] = e.target.value; if (key !== "c" && key !== "y") state.c = ""; state.shown = 100; draw(); } }, options.map(([v, text]) => el("option", { value: v, selected: v === state[key] ? "" : null, text }))));
    const catName = (i) => i.ce || i.c;
    const freshAll = lib.items.filter((i) => i.fresh);
    draw = () => {
      const params2 = new URLSearchParams(Object.entries({ q: state.q.trim(), g: state.g, c: state.g ? state.c : "", a: state.a, y: state.y, new: state.fresh ? "1" : "" }).filter(([, v]) => v));
      history.replaceState(null, "", `#/publications${params2.toString() ? "?" + params2 : ""}`);
      const inAgency = lib.items.filter((i) => !state.a || i.a === state.a);
      put(filters, select("Agency", "a", [["", "All agencies"], ...[...new Set(lib.items.map((i) => i.a))].map((a) => [a, AGENCY_NAMES[a] || a])]),
        select("Collection", "g", [["", "All collections"], ...lib.groups.filter((g) => !state.a || g.agency === state.a).map((g) => [g.key, `${g.label} (${fmt(g.count, 0)})`])]),
        state.g ? select("Category", "c", [["", "All categories"], ...[...lib.items.filter((i) => i.g === state.g).reduce((m, i) => m.set(i.c, [catName(i), (m.get(i.c) || [0, 0])[1] + 1]), new Map())]
          .sort((x, y) => y[1][1] - x[1][1]).map(([c, [name, n]]) => [c, `${name} (${fmt(n, 0)})`])]) : null,
        select("Year", "y", [["", "Any year"], ...years.map((y) => [y, y])]),
        el("label", { class: "pub-check" }, el("input", { type: "checkbox", checked: state.fresh ? "" : null, onchange: (e) => { state.fresh = e.target.checked; state.shown = 100; draw(); } }),
          ` New in the last ${daysText(newDays())} (${fmt(freshAll.filter((i) => !state.a || i.a === state.a).length, 0)})`),
        state.q || state.g || state.a || state.y || state.fresh ? el("button", { class: "btn", type: "button", text: "Clear", onclick: () => { Object.assign(state, { q: "", g: "", a: "", y: "", c: "", fresh: false, shown: 100 }); form.querySelector("input").value = ""; draw(); } }) : null);
      if (!state.q.trim() && !state.g && !state.y && !state.fresh) {
        // Nothing asked for yet: the collections, each with its newest entries.
        put(results, el("p", { class: "note", style: "margin:2px 0 12px" }, `${fmt(inAgency.length, 0)} publications in ${lib.groups.filter((g) => !state.a || g.agency === state.a).length} collection${lib.groups.filter((g) => !state.a || g.agency === state.a).length === 1 ? "" : "s"}. Index refreshed ${nepalStamp(lib.generated_utc)}; the websites are checked every day. Dates marked BS are the Bikram Sambat dates on which the ministry or office posted the page, which can be later than the document itself.`),
          freshAll.some((i) => !state.a || i.a === state.a) ? el("section", { class: "card newpubs" },
            el("div", { class: "newpubs-head" }, el("h2", {}, "New publications ", newBadge()), el("span", { text: `${fmt(freshAll.filter((i) => !state.a || i.a === state.a).length, 0)} in the last ${daysText(newDays())}` }),
              el("button", { type: "button", class: "linkish", text: "See all", onclick: () => { state.fresh = true; draw(); } })),
            el("ul", {}, freshAll.filter((i) => !state.a || i.a === state.a).slice(0, 6).map((i) => el("li", {}, el("a", { href: i.f || i.u, target: "_blank", rel: "noopener", text: i.t }), pubName(i),
              el("small", { text: `${AGENCY_NAMES[i.a] || i.a} · ${labels[i.g] || ""} · ${pubDate(i)}` }))))) : null,
          el("div", { class: "pub-cards" }, lib.groups.filter((g) => !state.a || g.agency === state.a).map((g) => {
            const mine = lib.items.filter((i) => i.g === g.key), newest = mine.slice(0, 3), fresh = mine.filter((i) => i.fresh).length;
            const cats = [...mine.reduce((m, i) => m.set(i.c, [catName(i), (m.get(i.c) || [0, 0])[1] + 1]), new Map())].sort((x, y) => y[1][1] - x[1][1]);
            return el("section", { class: "card pub-card" }, el("button", { type: "button", class: "linkish pub-card-title", text: g.label, onclick: () => { state.g = g.key; state.c = ""; draw(); window.scrollTo(0, 0); } }),
              el("div", { class: "sub" }, `${AGENCY_NAMES[g.agency] || g.agency} · ${fmt(g.count, 0)} publication${g.count === 1 ? "" : "s"}`, fresh ? [" · ", el("b", { class: "fresh-count", text: `${fresh} new` })] : null),
              el("ul", {}, newest.map((i) => el("li", {}, el("a", { href: i.f || i.u, target: "_blank", rel: "noopener", text: i.t }), i.fresh ? [" ", newBadge()] : null, pubName(i), el("small", { text: ` ${pubDate(i)}` })))),
              cats.length > 1 ? el("p", { class: "pub-cats" }, cats.slice(0, 6).flatMap(([c, [name, n]], k) => [k ? " · " : "", el("button", { type: "button", class: "linkish", text: `${name} (${fmt(n, 0)})`,
                onclick: () => { state.g = g.key; state.c = c; draw(); window.scrollTo(0, 0); } })]), cats.length > 6 ? ` · and ${cats.length - 6} more` : "") : null);
          })));
        return;
      }
      const words = plainText(state.q).split(/\s+/).filter(Boolean);
      const phrase = words.join(" ");
      // A whole word in the title counts for more than the same letters inside a longer word ("plan" against "planning").
      const whole = words.map((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?($|[^a-z0-9])`));
      const score = (i) => words.reduce((n, w, k) => n + (i.ht.includes(w) ? (whole[k].test(i.ht) ? 6 : 3) : i.hc.includes(w) ? 2 : 0), 0) + (words.length > 1 ? (i.ht.includes(phrase) ? 4 : i.hc.includes(phrase) ? 3 : 0) : 0);
      const hits = inAgency.filter((i) => (!state.g || i.g === state.g) && (!state.g || !state.c || i.c === state.c) && (!state.fresh || i.fresh) && (!state.y || (i.d || "").startsWith(state.y)) && words.every((w) => i.h.includes(w)));
      if (words.length) hits.forEach((i) => { i.sc = score(i); }), hits.sort((a, b) => b.sc - a.sc || ((a.d || "") < (b.d || "") ? 1 : -1));
      const rows = hits.slice(0, state.shown).map((i) => el("tr", {}, el("td", { class: "pub-date", text: pubDate(i) }),
        el("td", { class: "wrapcell" }, el("a", { class: "pub-title", href: i.u, target: "_blank", rel: "noopener", text: i.t }), i.fresh ? [" ", newBadge()] : null, pubName(i),
          el("div", { class: "pub-meta" }, i.f ? el("a", { class: "pub-file", href: i.f, target: "_blank", rel: "noopener", text: `${fileKind(i.f)}${i.s ? " · " + fileSize(i.s) : ""}` }) : null,
            el("span", { text: catName(i) }), i.o && i.a === "NRB" ? el("span", { text: i.o }) : null)),
        el("td", { text: labels[i.g] || "" }), el("td", { text: i.a })));
      put(results,
        el("p", { class: "daily-line" }, el("b", { text: fmt(hits.length, 0) }), ` publication${hits.length === 1 ? "" : "s"} found`, state.q.trim() ? ` for “${state.q.trim()}”` : "", state.g ? ` in ${labels[state.g]}` : "", state.g && state.c ? `, ${(lib.items.find((i) => i.g === state.g && i.c === state.c) || {}).ce || state.c}` : "", state.y ? `, ${state.y}` : "", state.fresh ? `, new in the last ${daysText(newDays())}` : "", words.length ? ". Closest matches first, then newest." : ". Newest first."),
        hits.length ? el("section", { class: "card flush" }, el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat pub-table" }, el("thead", {}, el("tr", {}, el("th", { text: "Date" }), el("th", { text: "Publication" }), el("th", { text: "Collection" }), el("th", { text: "Agency" }))), el("tbody", {}, rows))))
          : el("div", { class: "card" }, el("div", { class: "empty", text: state.fresh && !words.length ? `Nothing was published here in the last ${daysText(newDays())}.` : "Nothing matches. Try fewer or different words; titles in Nepali can be found with English words such as budget speech, annual, report or a province name." })),
        hits.length > state.shown ? el("p", { style: "margin-top:12px" }, el("button", { class: "btn", type: "button", text: `Show ${Math.min(100, hits.length - state.shown)} more`, onclick: () => { state.shown += 100; draw(); } })) : null);
    };
    put(body, filters, results);
    draw();
  }).catch(() => { if (token === store.token) put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "The publications index could not be loaded. It is rebuilt every day; please try again later." }))); });
}

/* --------------------------------------------------------------------------- journal articles */
const ARTICLES_URL = "../data/articles/";
const ABDC_FIELDS = [[/^3599/, "Other commerce, management and services"], [/^(38|14)/, "Economics"], [/^(3502|1502)/, "Finance"], [/^(3501|1501)/, "Accounting"], [/^(3507|3505|1503)/, "Management"], [/^(3506|1505)/, "Marketing"],
  [/^(3508|1506)/, "Tourism"], [/^(3509|1507)/, "Transport and logistics"], [/^(3504|1504)/, "Commercial services"], [/^(46|08)/, "Information systems"], [/^(48|18)/, "Law"], [/^(49|01)/, "Statistics"]];
const abdcField = (code) => (ABDC_FIELDS.find(([p]) => p.test(String(code || ""))) || [0, "Other business fields"])[1];
async function loadArticleSummary() {
  try {
    store.articles = await fetchJSON(`${ARTICLES_URL}summary.json?d=${hourStamp()}`, { cache: "no-cache" });
  } catch (e) { /* the count on the home page is optional */ }
}
let articlesPromise = null;
function loadArticles() {
  if (!articlesPromise) {
    articlesPromise = fetch(`${ARTICLES_URL}articles.json?d=${hourStamp()}`, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((data) => {
      for (const i of data.items) {
        i.ht = plainText(i.t); i.ha = plainText((i.au || []).join(" ; ")); i.hi = plainText((i.in || []).join(" ; ")); i.field = abdcField(i.f);
      }
      return data;
    }).catch((e) => { articlesPromise = null; throw e; });
  }
  return articlesPromise;
}
/** Journal articles on Nepal in journals rated by the ABDC: searchable by title, author and the authors' institutions. */
function renderArticles(params) {
  const token = store.token, page = $("#page");
  const state = { t: params.get("t") || "", a: params.get("a") || "", i: params.get("i") || "", r: params.get("r") || "", q: params.get("q") || "", p: params.get("p") || "", f: params.has("f") ? params.get("f") : "Economics",
    y: params.get("y") || "", oa: params.get("oa") === "1", np: params.get("np") === "1", fresh: params.get("new") === "1", sort: params.get("sort") || "new", shown: 100 };
  const body = el("div", {}, el("div", { class: "card" }, el("div", { class: "empty", text: "Loading the list of articles…" })));
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Journal articles on Nepal" }),
    el("p", { text: "Studies of Nepal published in ranked journals of economics and business: Elsevier, Wiley, Taylor & Francis, Oxford University Press, the American Economic Association, University of Chicago Press, MIT Press and other publishers. Each journal carries its rating on the Journal Quality List of the Australian Business Deans Council (ABDC). Search by title, by author, or by the institution an author belongs to." }))),
    el("div", { class: "access-note", role: "note" }, el("b", { text: "Reading the full article. " }),
      "Most of these journals need a subscription, a library login or a payment. Articles marked ", el("span", { class: "oa-yes", text: "Open access" }),
      " are free to read at the publisher. Where a free copy exists elsewhere, such as an author's or a repository copy, a “Free copy” link is given."),
    body);
  loadArticles().then((data) => {
    if (token !== store.token) return;
    const all = data.items, results = el("div", {}), filters = el("div", { class: "art-filters" });
    const options = (key, order) => { const m = new Map(); for (const i of all) if (i[key]) m.set(i[key], (m.get(i[key]) || 0) + 1); return [...m].sort(order || ((x, y) => y[1] - x[1])); };
    const ratingOrder = ["A*", "A", "B", "C"], quartiles = ["Q1", "Q2", "Q3", "Q4"];
    const ranked = all.some((i) => i.q);                        // SCImago quartiles arrive with the articles file; without them the column is not shown
    let timer = null;
    const later = () => { clearTimeout(timer); timer = setTimeout(draw, 200); };
    const text = (label, key, hint) => el("div", { class: "field" }, el("label", { text: label }),
      el("input", { type: "search", value: state[key], placeholder: hint, "aria-label": label, autocomplete: "off", oninput: (e) => { state[key] = e.target.value; state.shown = 100; later(); } }));
    const select = (label, key, opts) => el("div", { class: "field" }, el("label", { text: label }),
      el("select", { "aria-label": label, onchange: (e) => { state[key] = e.target.value; state.shown = 100; draw(); } }, opts.map(([v, t]) => el("option", { value: v, selected: v === state[key] ? "" : null, text: t }))));
    const check = (label, key) => el("label", { class: "pub-check" }, el("input", { type: "checkbox", checked: state[key] ? "" : null, onchange: (e) => { state[key] = e.target.checked; state.shown = 100; draw(); } }), ` ${label}`);
    const years = [...new Set(all.map((i) => i.y))].sort((a, b) => b - a);
    put(filters,
      el("div", { class: "art-search" }, text("Title", "t", "remittances, poverty, inflation…"), text("Author", "a", "an author's name"), text("Institution of an author", "i", "Tribhuvan University, World Bank…")),
      el("div", { class: "pub-filters" },
        select("Field", "f", [["", "All fields"], ...options("field").map(([v, n]) => [v, `${v} (${fmt(n, 0)})`])]),
        select("ABDC rating", "r", [["", "All ratings"], ...ratingOrder.filter((r) => all.some((i) => i.r === r)).map((r) => [r, `${r} (${fmt(all.filter((i) => i.r === r).length, 0)})`])]),
        ranked ? select("SJR quartile", "q", [["", "All quartiles"], ...quartiles.filter((q) => all.some((i) => i.q === q)).map((q) => [q, `${q} (${fmt(all.filter((i) => i.q === q).length, 0)})`]),
          ["none", `Not ranked (${fmt(all.filter((i) => !i.q).length, 0)})`]]) : null,
        select("Publisher", "p", [["", "All publishers"], ...options("pb").map(([v, n]) => [v, `${v} (${fmt(n, 0)})`])]),
        select("Published", "y", [["", "Any year"], ...years.filter((y) => y % 5 === 0 || y >= years[0] - 4).map((y) => [String(y), `${y} or later`])]),
        select("Order", "sort", [["new", "Newest issue first"], ["added", "Newly registered first"], ["cited", "Most cited first"], ["rating", "Best rated journal first"]]),
        check(`New in the last ${daysText(newDaysArticles())} (${fmt(all.filter(isNewArticle).length, 0)})`, "fresh"),
        check("Open access only", "oa"), check("An author is at an institution in Nepal", "np"),
        el("button", { class: "btn", type: "button", text: "Clear", onclick: () => { Object.assign(state, { t: "", a: "", i: "", r: "", q: "", p: "", f: "", y: "", oa: false, np: false, fresh: false, sort: "new", shown: 100 }); renderArticlesAgain(); } })));
    const renderArticlesAgain = () => { history.replaceState(null, "", "#/articles?f="); renderArticles(new URLSearchParams("f=")); };
    const words = (v) => plainText(v).split(/\s+/).filter(Boolean);
    function draw() {
      if (token !== store.token) return;
      const q = new URLSearchParams(Object.entries({ t: state.t.trim(), a: state.a.trim(), i: state.i.trim(), r: state.r, q: state.q, p: state.p, y: state.y, oa: state.oa ? "1" : "", np: state.np ? "1" : "", new: state.fresh ? "1" : "", sort: state.sort === "new" ? "" : state.sort }).filter(([, v]) => v));
      if (state.f !== "Economics") q.set("f", state.f);
      history.replaceState(null, "", `#/articles${q.toString() ? "?" + q : ""}`);
      const wt = words(state.t), wa = words(state.a), wi = words(state.i);
      const hits = all.filter((i) => (!state.f || i.field === state.f) && (!state.r || i.r === state.r) && (!state.q || (state.q === "none" ? !i.q : i.q === state.q)) && (!state.p || i.pb === state.p) && (!state.y || i.y >= +state.y) && (!state.oa || i.oa) && (!state.np || i.np) && (!state.fresh || isNewArticle(i))
        && wt.every((w) => i.ht.includes(w)) && wa.every((w) => i.ha.includes(w)) && wi.every((w) => i.hi.includes(w)));
      if (state.sort === "cited") hits.sort((x, y) => (y.c || 0) - (x.c || 0) || (x.d < y.d ? 1 : -1));
      else if (state.sort === "added") hits.sort((x, y) => ((y.cr || "") > (x.cr || "") ? 1 : (y.cr || "") < (x.cr || "") ? -1 : 0) || (x.d < y.d ? 1 : -1));
      else if (state.sort === "rating") hits.sort((x, y) => ratingOrder.indexOf(x.r) - ratingOrder.indexOf(y.r) || (x.q || "Q9").localeCompare(y.q || "Q9") || (x.d < y.d ? 1 : -1));
      const open = hits.filter((i) => i.oa).length, known = all.filter((i) => i.hi).length;
      const row = (i) => el("tr", {},
        el("td", { class: "pub-date", text: String(i.y) }),
        el("td", { class: "wrapcell" }, el("a", { class: "pub-title", href: `https://doi.org/${i.doi}`, target: "_blank", rel: "noopener", text: i.t }),
          isNewArticle(i) ? [" ", el("span", { class: "new-badge", title: `Registered in the last ${daysText(newDaysArticles())}`, text: "New" })] : null,
          el("div", { class: "art-authors", text: (i.au || []).join(", ") + (i.more ? ` and ${i.more} more` : "") || "Authors not listed" }),
          i.in && i.in.length ? el("div", { class: "art-inst", text: i.in.join(" · ") }) : null),
        el("td", { class: "wrapcell" }, i.j, el("div", { class: "art-inst", text: `${i.pb}${i.c ? ` · cited ${fmt(i.c, 0)} time${i.c === 1 ? "" : "s"}` : ""}` })),
        el("td", {}, el("span", { class: `abdc abdc-${i.r === "A*" ? "astar" : i.r.toLowerCase()}`, title: `ABDC rating ${i.r}`, text: i.r })),
        ranked ? el("td", {}, i.q ? el("span", { class: `abdc sjr-${i.q.toLowerCase()}`, title: `SCImago Journal Rank ${data.sjr_year || ""}: best quartile ${i.q}`, text: i.q })
          : el("span", { class: "sjr-none", title: "The journal has no quartile in SCImago Journal Rank, or could not be matched to it", text: "–" })) : null,
        el("td", { class: "wrapcell art-access" }, i.oa ? el("span", { class: "oa-yes", text: "Open access" }) : el("span", { class: "oa-no", text: "Subscription may be needed" }),
          i.fu ? el("a", { href: i.fu, target: "_blank", rel: "noopener", text: "Free copy" }) : null));
      put(results, el("p", { class: "daily-line" }, el("b", { text: fmt(hits.length, 0) }), ` article${hits.length === 1 ? "" : "s"}`, state.f ? ` in ${state.f.toLowerCase()} journals` : " in all ranked fields",
          hits.length ? `; ${fmt(open, 0)} open access` : "", "."),
        hits.length ? el("section", { class: "card flush" }, el("div", { class: "table-wrap", style: "max-height:none" }, el("table", { class: "flat pub-table art-table" },
          el("thead", {}, el("tr", {}, el("th", { text: "Year" }), el("th", { text: "Article, authors and their institutions" }), el("th", { text: "Journal" }), el("th", { text: "ABDC" }), ranked ? el("th", { text: "SJR" }) : null, el("th", { text: "Access" }))),
          el("tbody", {}, hits.slice(0, state.shown).map(row)))))
          : el("div", { class: "card" }, el("div", { class: "empty", text: wi.length && known < all.length ? "Nothing matches. Institutions are known for most but not all articles; try the title or the author instead." : state.fresh && !wt.length && !wa.length && !wi.length ? `No article was registered here in the last ${daysText(newDaysArticles())}. Untick New, or choose all fields.` : "Nothing matches. Try fewer words, another spelling of the name, or all fields." })),
        hits.length > state.shown ? el("p", { style: "margin-top:12px" }, el("button", { class: "btn", type: "button", text: `Show ${Math.min(100, hits.length - state.shown)} more`, onclick: () => { state.shown += 100; draw(); } })) : null,
        el("p", { class: "note", text: `${fmt(all.length, 0)} articles that name Nepal in the title (Nepal, Nepal's, Nepalese, Nepali or Kathmandu), in ${fmt(new Set(all.map((i) => i.j)).size, 0)} journals on the ABDC Journal Quality List ${data.abdc_year || ""}. Refreshed ${nepalStamp(data.generated_utc)}; checked every day. `
          + `Articles and authors are from Crossref, the register of DOIs; institutions (known for ${fmt(known, 0)} articles), open access status and citations are from OpenAlex. A study of Nepal whose title does not name the country is not listed. An article is marked New for ${daysText(newDaysArticles())} after its DOI is registered; the year shown is that of the journal issue, which can run ahead.` }),
        el("p", { class: "note" }, "Ratings are matched to journals by ISSN from the list the ABDC publishes; A* is the highest of four ratings, then A, B and C. The ABDC's own list is the authoritative one: ",
          el("a", { href: "https://abdc.edu.au/abdc-journal-quality-list/", target: "_blank", rel: "noopener", text: "abdc.edu.au" }), ". This page is not affiliated with or endorsed by the ABDC."),
        ranked ? el("p", { class: "note" }, `Quartiles are from SCImago Journal Rank ${data.sjr_year || ""}, which is built on Scopus data. Within each subject category journals are ranked by their SJR score and divided into four equal groups, Q1 the highest; a journal in several categories is shown with its best quartile. `
          + `${fmt(all.filter((i) => i.q).length, 0)} of the ${fmt(all.length, 0)} articles are in a journal with a quartile. The authoritative list is `,
          el("a", { href: "https://www.scimagojr.com/journalrank.php", target: "_blank", rel: "noopener", text: "scimagojr.com" }), "; this page is not affiliated with SCImago or Scopus.") : null);
    }
    put(body, filters, results);
    draw();
  }).catch(() => { if (token === store.token) put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "The list of articles could not be loaded. It is rebuilt every day; please try again later." }))); });
}

// ------------------------------------------------------------------ economic news
/* scripts/collect_news.py reads the feeds Nepal's news outlets publish and keeps the economic headlines of the last ten
   days: headline, link, outlet and time. Nothing else is copied; every headline opens the story at its publisher. */
const NEWS_URL = "../data/news/";
const OPINION_DAYS = 45;      // how far back the News page shows opinion pieces; headlines stay as long as the collector keeps them
async function loadNewsLatest() {
  try {
    store.news = await fetchJSON(`${NEWS_URL}latest.json?d=${hourStamp()}`, { cache: "no-cache" });
  } catch (e) { /* the box on the home page is optional */ }
}
let newsPromise = null;
function loadNews() {
  if (!newsPromise) {
    newsPromise = fetch(`${NEWS_URL}news.json?d=${new Date().toISOString().slice(0, 15)}`, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((data) => {
      const names = Object.fromEntries(data.sources.map((x) => [x.key, x.name]));
      for (const i of data.items) { i.ht = plainText(i.t); i.outlet = names[i.s] || i.s; Object.assign(i, nepalMoment(i.d)); }
      // Opinion pieces on the economy, collected apart from the headlines (data/research/commentary.json), join the list under the subject "Opinion".
      return fetchJSON(`${RESEARCH_URL}commentary.json?d=${hourStamp()}`, { cache: "no-cache" }).then((written) => {
        const outlets = Object.fromEntries((written.sources || []).filter((x) => x.kind === "oped").map((x) => [x.key, x.name]));
        const have = new Set(data.items.map((i) => i.u)), cut = new Date(Date.now() - OPINION_DAYS * 864e5).toISOString().slice(0, 10);
        const pieces = (written.items || []).filter((i) => outlets[i.s] && i.d >= cut && !have.has(i.u))
          .map((i) => ({ t: i.t, u: i.u, s: i.s, l: i.l, k: "Opinion", d: `${i.d}T18:14:59Z`, day: i.d, hm: "", ht: plainText(i.t), outlet: names[i.s] || outlets[i.s], oped: true }));
        for (const i of data.items) if (pieces.length && /\/(?:opinions?|columns?|op-?eds?|blogs?)\//i.test(i.u)) i.k = "Opinion";
        data.items = data.items.concat(pieces).sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : x.d < y.d ? 1 : x.d > y.d ? -1 : 0));
        data.opinion = pieces.length;
        return data;
      }).catch(() => data);
    }).catch((e) => { newsPromise = null; throw e; });
  }
  return newsPromise;
}
/** The Nepali calendar day and clock time of a moment: { day: "2026-12-30", hm: "10:08" }. */
function nepalMoment(iso) {
  const d = new Date(new Date(iso).getTime() + 345 * 60000);
  return isNaN(d) ? { day: "", hm: "" } : { day: d.toISOString().slice(0, 10), hm: d.toISOString().slice(11, 16) };
}
function dayHeading(day) {
  const today = nepalMoment(new Date().toISOString()).day, d = new Date(day + "T00:00:00Z");
  const long = `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${LONG_MONTHS[d.getUTCMonth()]}`;
  const gap = Math.round((Date.parse(today + "T00:00:00Z") - d) / 864e5);
  return gap === 0 ? `Today, ${long}` : gap === 1 ? `Yesterday, ${long}` : long;
}
const safeLink = (u) => (/^https:\/\//.test(u || "") ? u : "#");

/* Growth forecasts of the World Bank, the IMF and ADB: data/forecasts/growth.json, entered by hand from each institution's latest outlook. */
async function loadForecasts() {
  try { store.forecasts = await fetchJSON(`../data/forecasts/growth.json?d=${hourStamp()}`, { cache: "no-cache" }); }
  catch (e) { /* the box on the home page is optional */ }
}
function forecastBox() {
  const f = store.forecasts;
  if (!f || !f.items || !f.items.length) return null;
  const shown = f.items.filter((x) => Number.isFinite(x.forecast));
  const low = Math.min(...shown.map((x) => x.forecast)), high = Math.max(...shown.map((x) => x.forecast));
  return el("section", { class: "card forecasts", "aria-label": `Growth forecasts for ${f.fiscal_year}` },
    el("div", { class: "card-head" }, el("div", {}, el("h3", { text: `Growth forecasts for ${f.fiscal_year}` }),
      el("div", { class: "sub", text: `Real GDP growth in the fiscal year to mid-July 20${String(f.fiscal_year).slice(-2)}, percent. ${low === high ? `All three expect ${fmt(low, 1)}%` : `The three forecasts range from ${fmt(low, 1)}% to ${fmt(high, 1)}%`}; each is from the institution's latest outlook.` }))),
    el("div", { class: "forecast-row" }, shown.map((x) => el("a", { class: "forecast", href: safeLink(x.url), target: "_blank", rel: "noopener noreferrer" },
      el("span", { class: "forecast-who", text: x.name }),
      el("span", { class: "forecast-figure" }, el("b", { text: fmt(x.forecast, 1) }), "%"),
      Number.isFinite(x.previous) ? el("span", { class: "forecast-before", text: `${f.previous_year}: ${fmt(x.previous, 1)}%${Number.isFinite(x.next) ? `, ${f.next_year}: ${fmt(x.next, 1)}%` : ""}` }) : null,
      el("span", { class: "forecast-from", text: `${x.publication}, ${x.edition}` })))));
}

/** Home page: the newest economic headlines, a spread of outlets. */
function newsBox() {
  const n = store.news;
  if (!n || !n.items || !n.items.length) return null;
  return el("section", { class: "card newpubs newsbox", "aria-label": "Economic news" },
    el("div", { class: "newpubs-head" }, el("h2", { text: "Economic news" }),
      el("span", { text: `${fmt(n.last_24_hours, 0)} headline${n.last_24_hours === 1 ? "" : "s"} in the last 24 hours, from ${n.outlets} outlets; refreshed ${nepalStamp(n.generated_utc)}` }),
      el("a", { href: "#/news", text: "All news" })),
    el("ul", {}, n.items.slice(0, 10).map((i) => el("li", {}, el("a", { href: safeLink(i.u), target: "_blank", rel: "noopener noreferrer", lang: i.l === "ne" ? "ne" : null, text: i.t }),
      el("small", { text: `${(n.names || {})[i.s] || i.s} · ${dayHeading(nepalMoment(i.d).day).split(",")[0]} ${nepalMoment(i.d).hm}` })))));
}

function renderNews(params) {
  const token = store.token, page = $("#page");
  const state = { q: params.get("q") || "", l: params.get("l") || "", s: params.get("s") || "", k: params.get("k") || "", p: params.get("p") || "", shown: 150 };
  const body = el("div", {}, el("div", { class: "card" }, el("div", { class: "empty", text: "Loading the headlines…" })));
  put(page, el("div", { class: "head" }, el("div", {}, el("h1", { text: "Economic news" }),
    el("p", { text: "Headlines and op-eds on Nepal's economy from the country's news outlets, newest first. Each title opens the piece at its publisher; only the title, the outlet and the time are shown here." }))), body);
  loadNews().then((data) => {
    if (token !== store.token) return;
    const all = data.items, results = el("div", {}), filters = el("div", { class: "pub-filters" });
    const tally = (key, list) => { const m = new Map(); for (const i of list) m.set(i[key], (m.get(i[key]) || 0) + 1); return m; };
    const today = nepalMoment(new Date().toISOString()).day;
    const since = (days) => new Date(Date.parse(today + "T00:00:00Z") - (days - 1) * 864e5).toISOString().slice(0, 10);
    let timer = null;
    const select = (label, key, opts) => el("div", { class: "field" }, el("label", { text: label }),
      el("select", { "aria-label": label, onchange: (e) => { state[key] = e.target.value; state.shown = 150; drawFilters(); draw(); } }, opts.map(([v, t]) => el("option", { value: v, selected: v === state[key] ? "" : null, text: t }))));
    const search = el("input", { type: "search", value: state.q, placeholder: "bank, budget, नेप्से, remittance…", "aria-label": "Search the headlines", autocomplete: "off",
      oninput: (e) => { state.q = e.target.value; state.shown = 150; clearTimeout(timer); timer = setTimeout(draw, 180); } });
    typePlaceholder(search, `Search ${fmt(all.length, 0)} headlines: `, ["remittance", "नेप्से", "budget", "ब्याजदर", "hydropower", "राजस्व"]);
    function drawFilters() {
      const inLang = all.filter((i) => !state.l || i.l === state.l), outlets = tally("s", inLang), subjects = tally("k", inLang);
      if (state.s && !outlets.has(state.s)) state.s = "";
      put(filters,
        select("Language of the outlet", "l", [["", `English and Nepali (${fmt(all.length, 0)})`], ["en", `English (${fmt(all.filter((i) => i.l === "en").length, 0)})`], ["ne", `Nepali (${fmt(all.filter((i) => i.l === "ne").length, 0)})`]]),
        select("Outlet", "s", [["", "All outlets"], ...data.sources.filter((x) => outlets.has(x.key)).map((x) => [x.key, `${x.name} (${outlets.get(x.key)})`])]),
        select("Subject", "k", [["", "All subjects"], ...[...subjects].sort((a, b) => b[1] - a[1]).map(([v, n]) => [v, `${v} (${n})`])]),
        select("Period", "p", [["", state.k === "Opinion" ? `Last ${OPINION_DAYS} days` : `Last ${data.days} days`], ["1", "Today"], ["2", "Today and yesterday"], ["7", "Last 7 days"]]),
        el("button", { class: "btn", type: "button", text: "Clear", onclick: () => { Object.assign(state, { q: "", l: "", s: "", k: "", p: "", shown: 150 }); search.value = ""; drawFilters(); draw(); } }));
    }
    function draw() {
      if (token !== store.token) return;
      const q = new URLSearchParams(Object.entries({ q: state.q.trim(), l: state.l, s: state.s, k: state.k, p: state.p }).filter(([, v]) => v));
      history.replaceState(null, "", `#/news${q.toString() ? "?" + q : ""}`);
      const words = plainText(state.q).split(/\s+/).filter(Boolean), from = state.p ? since(+state.p) : state.k === "Opinion" ? "" : since(data.days);      // older opinion pieces show when Opinion is chosen
      const hits = all.filter((i) => (!state.l || i.l === state.l) && (!state.s || i.s === state.s) && (!state.k || i.k === state.k) && (!from || i.day >= from) && words.every((w) => i.ht.includes(w)));
      const days = [];
      for (const i of hits.slice(0, state.shown)) { if (!days.length || days[days.length - 1].day !== i.day) days.push({ day: i.day, items: [] }); days[days.length - 1].items.push(i); }
      put(results, el("p", { class: "daily-line" }, el("b", { text: fmt(hits.length, 0) }), ` headline${hits.length === 1 ? "" : "s"}`, state.q.trim() ? ` for “${state.q.trim()}”` : "", `, from ${new Set(hits.map((i) => i.s)).size} outlet${new Set(hits.map((i) => i.s)).size === 1 ? "" : "s"}.`),
        hits.length ? days.map((g) => el("section", { class: "card flush news-day" }, el("div", { class: "card-head" }, el("h3", { text: dayHeading(g.day) }), el("div", { class: "sub", text: `${hits.filter((i) => i.day === g.day).length} headlines` })),
          el("ul", { class: "news-list" }, g.items.map((i) => el("li", {}, el("time", { datetime: i.d, text: i.hm }),
            el("div", {}, el("a", { href: safeLink(i.u), target: "_blank", rel: "noopener noreferrer", lang: i.l === "ne" ? "ne" : null, text: i.t }),
              el("small", {}, el("b", { text: i.outlet }), ` · ${i.oped ? "Op-ed" : i.k}`)))))))
          : el("div", { class: "card" }, el("div", { class: "empty", text: "No headline matches. Try another word, a longer period, or all outlets." })),
        hits.length > state.shown ? el("p", { style: "margin-top:12px" }, el("button", { class: "btn", type: "button", text: `Show ${Math.min(150, hits.length - state.shown)} more`, onclick: () => { state.shown += 150; draw(); } })) : null,
        el("p", { class: "note" }, `Refreshed ${nepalStamp(data.generated_utc)}; times are Nepal time, and for outlets whose feed gives no time, the time the headline was first seen. Read from the feeds of: `,
          data.sources.filter((x) => x.count).flatMap((x, n) => [n ? ", " : "", el("a", { href: safeLink(x.site), target: "_blank", rel: "noopener noreferrer", text: x.name })]), "."),
        el("p", { class: "note", text: "Headlines belong to their publishers. From an outlet's economy or business feed every headline is listed; from a feed of all its news, only headlines with economic words in them, so now and then an unrelated story slips in and an economic one is missed. Outlets that publish no feed are not covered. Subjects are assigned by words in the headline." }));
    }
    put(body, el("div", { class: "pub-search" }, search), filters, results);
    drawFilters();
    draw();
  }).catch(() => { if (token === store.token) put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "The headlines could not be loaded. They are collected several times a day; please try again later." }))); });
}

/* --------------------------------------------------------------------------- research: think tanks, commentary, microdata */
/* Three lists kept by hand in data/research/ (who is listed, what they work on, where the data sits), and the latest
   titles that scripts/collect_research.py reads from the feeds of the institutes and blogs. Nothing but titles is copied. */
const RESEARCH_URL = "../data/research/";
const RESEARCH_BRIEF = {
  articles: "Peer-reviewed studies on Nepal's economy, with journal ratings",
  thinktanks: "Research institutes and the papers they publish",
  commentary: "Posts from economists' blogs and articles from the think tanks",
  microdata: "Every survey and census on Nepal in the catalogues, and how to get the data" };
let researchPromise = null;
function loadResearch() {
  if (!researchPromise) {
    const get = (name, optional) => fetchJSON(`${RESEARCH_URL}${name}.json?d=${hourStamp()}`, { cache: "no-cache" }).catch((e) => { if (optional) return { sources: {} }; throw e; });
    researchPromise = Promise.all([get("thinktanks"), get("commentary", true), get("microdata"), get("latest", true), get("microdata_catalog", true)]).then(([tanks, written, micro, latest, listed]) => {
      const feeds = latest.sources || {};
      for (const t of tanks.items) { t.latest = (feeds["tt:" + t.key] || {}).items || []; t.ht = plainText(`${t.short} ${t.name} ${t.kind} ${t.focus}`); }
      const sources = Array.isArray(written.sources) ? written.sources : [], named = Object.fromEntries(sources.map((x) => [x.key, x]));
      const pieces = (written.items || []).filter((i) => named[i.s] && named[i.s].kind === "blog");      // op-eds are shown on the News page
      for (const i of pieces) { i.src = named[i.s]; i.ht = plainText(`${i.t} ${i.src.name}`); }
      for (const m of micro.items) m.ht = plainText(`${m.title} ${m.producer} ${m.topic} ${m.years} ${m.access} ${m.note || ""}`);
      const catalogs = Array.isArray(listed.catalogs) ? listed.catalogs : [], held = Object.fromEntries(catalogs.map((c) => [c.key, c]));
      const studies = (listed.items || []).filter((m) => held[m.c]);
      for (const m of studies) { m.years = m.y0 ? (m.y1 ? `${m.y0}–${m.y1}` : String(m.y0)) : ""; m.ht = plainText(`${m.t} ${m.p || ""} ${held[m.c].short} ${m.years} ${m.id || ""}`); }
      store.research = { tanks, commentary: { items: pieces, sources: sources.filter((x) => x.kind === "blog") }, micro, catalog: { items: studies, catalogs, held, built: listed.built_utc || "" } };
      fillResearchCounts();
      return store.research;
    }).catch((e) => { researchPromise = null; throw e; });
  }
  return researchPromise;
}
/** What the Research menu says beside each of its pages. */
function researchCount(key) {
  const r = store.research;
  if (key === "articles") return store.articles && store.articles.total ? `${fmt(store.articles.total, 0)} articles` : "";
  if (!r) return "";
  if (key === "thinktanks") return `${r.tanks.items.length} institutes`;
  if (key === "commentary") return r.commentary.items.length ? `${fmt(r.commentary.items.length, 0)} posts` : "";
  if (key === "microdata") return `${fmt(r.catalog.items.length || r.micro.items.length, 0)} datasets`;
  return "";
}
function fillResearchCounts() { for (const node of document.querySelectorAll("[data-count]")) node.textContent = researchCount(node.dataset.count); }

const outLink = (href, text) => el("a", { href, target: "_blank", rel: "noopener", text });
const latestList = (items, most) => el("ul", { class: "rs-latest" }, items.slice(0, most).map((i) => el("li", {}, outLink(i.u, i.t),
  i.d ? el("small", { text: ` ${shortDay(i.d)}` }) : null, freshDay(i.d) ? [" ", newBadge()] : null)));
const wordsOf = (q) => plainText(q).split(/\s+/).filter(Boolean);
/** The frame the three pages share: a heading, a sentence, and a body drawn when the lists have arrived. */
function researchPage(title, lead, draw) {
  const token = store.token, body = el("div", {}, el("div", { class: "card" }, el("div", { class: "empty", text: "Loading the list…" })));
  put($("#page"), el("div", { class: "head" }, el("div", {}, el("h1", { text: title }), el("p", { text: lead }))), body);
  loadResearch().then((r) => { if (token === store.token) draw(r, body); })
    .catch(() => { if (token === store.token) put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "The list did not load. Check the connection and open the page again." }))); });
}
const researchSearch = (state, placeholder, label, draw) => {
  let timer = null;
  return el("input", { type: "search", value: state.q, placeholder, "aria-label": label, autocomplete: "off",
    oninput: (e) => { state.q = e.target.value; clearTimeout(timer); timer = setTimeout(draw, 160); } });
};
const researchSelect = (state, key, label, options, draw) => el("div", { class: "field" }, el("label", { text: label }),
  el("select", { "aria-label": label, onchange: (e) => { state[key] = e.target.value; draw(); } }, options.map(([v, t]) => el("option", { value: v, selected: v === state[key] ? "" : null, text: t }))));
const keepInAddress = (page, state) => {
  const q = new URLSearchParams(Object.entries(state).map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
  history.replaceState(null, "", `#/${page}${q.toString() ? "?" + q : ""}`);
};

const TANK_TYPES = [["", "All kinds"], ["independent", "Independent"], ["government", "Government"], ["regional", "Regional and intergovernmental"]];
function renderThinkTanks(params) {
  researchPage("Think tanks", "Institutes that study Nepal's economy and public policy, with the titles they published most recently. They are in alphabetical order; a listing is not a ranking or an endorsement.", (r, body) => {
    const state = { q: params.get("q") || "", k: params.get("k") || "" }, all = r.tanks.items, results = el("div", {});
    const newest = all.flatMap((t) => t.latest.filter((i) => i.d).map((i) => ({ ...i, by: t.short }))).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0))
      .filter((i, n, list) => list.slice(0, n).filter((x) => x.by === i.by).length < 2).slice(0, 8);      // no more than two from one institute
    function draw() {
      keepInAddress("thinktanks", state);
      const words = wordsOf(state.q);
      const hits = all.filter((t) => (!state.k || t.type === state.k) && words.every((w) => t.ht.includes(w) || t.latest.some((i) => plainText(i.t).includes(w))));
      put(results,
        el("p", { class: "daily-line" }, el("b", { text: String(hits.length) }), ` institute${hits.length === 1 ? "" : "s"}`, state.q.trim() ? ` for “${state.q.trim()}”` : ""),
        hits.length ? el("div", { class: "rs-grid" }, hits.map((t) => el("article", { class: "card rs-card" },
          el("h2", { text: t.short }), el("p", { class: "rs-name", text: t.name }),
          el("p", { class: "rs-kind", text: `${t.kind}${t.since ? `, since ${t.since}` : ""}` }),
          el("p", { class: "rs-focus", text: t.focus }),
          t.latest.length ? [el("h3", { text: "Latest titles" }), latestList(t.latest, 3)] : null,
          el("p", { class: "rs-links" }, outLink(t.url, t.url_label || "Website"), t.publications ? outLink(t.publications, t.publications_label || "Publications") : null))))
          : el("div", { class: "card" }, el("div", { class: "empty", text: "No institute matches. Try fewer or different words." })));
    }
    put(body,
      newest.length ? el("section", { class: "card rs-newest" }, el("div", { class: "newpubs-head" }, el("h2", { text: "Just published" }), el("span", { text: "the newest titles across the institutes" })),
        el("ul", { class: "rs-latest wide" }, newest.map((i) => el("li", {}, el("time", { datetime: i.d, text: shortDay(i.d) }), outLink(i.u, i.t), el("small", {}, i.by, freshDay(i.d) ? [" ", newBadge()] : null))))) : null,
      el("div", { class: "pub-filters" }, el("div", { class: "field rs-find" }, el("label", { text: "Find an institute or a subject" }), researchSearch(state, "trade, energy, migration, IIDS…", "Find an institute or a subject", draw)),
        researchSelect(state, "k", "Kind of institute", TANK_TYPES.map(([v, t]) => [v, v ? `${t} (${all.filter((x) => x.type === v).length})` : `${t} (${all.length})`]), draw)),
      results,
      el("p", { class: "note" }, `Names, kinds and addresses were checked on ${fullDay(r.tanks.checked)}. Titles come from the feed each institute publishes and open on its own site; an institute whose feed the site cannot read shows none. Only titles, links and dates are kept here.`));
    draw();
  });
}

function renderCommentary(params) {
  researchPage("Blogs elsewhere", "Posts from economists' blogs and articles from the think tanks' own pages, newest first. Each title opens the piece at its source; only the title, the source and the date are shown here.", (r, body) => {
    const all = r.commentary.items, sources = r.commentary.sources, results = el("div", {});
    if (!all.length) { put(body, el("div", { class: "card" }, el("div", { class: "empty", text: "No posts have been collected yet. The blogs are read twice a day; look again later." }))); return; }
    const state = { q: params.get("q") || "", f: params.get("f") || "", s: params.get("s") || "", l: params.get("l") || "" }, filters = el("div", { class: "pub-filters" });
    let shown = 100;
    const count = (test) => all.filter(test).length;
    const ofKind = (x) => !state.f || (state.f === "org") === !!x.org;
    const change = () => { shown = 100; drawFilters(); draw(); };
    function draw() {
      keepInAddress("commentary", state);
      const words = wordsOf(state.q);
      const hits = all.filter((i) => ofKind(i.src) && (!state.s || i.s === state.s) && (!state.l || i.l === state.l) && words.every((w) => i.ht.includes(w)));
      const from = new Set(hits.map((i) => i.s)).size;
      put(results,
        el("p", { class: "daily-line" }, el("b", { text: fmt(hits.length, 0) }), ` post${hits.length === 1 ? "" : "s"}`, state.q.trim() ? ` for “${state.q.trim()}”` : "", hits.length ? `, from ${from} source${from === 1 ? "" : "s"}` : ""),
        hits.length ? el("section", { class: "card flush" }, el("ul", { class: "cm-list" }, hits.slice(0, shown).map((i) => el("li", {},
          el("time", { datetime: i.d, text: shortDay(i.d) }),
          el("div", {}, outLink(i.u, i.t), freshDay(i.d) ? [" ", newBadge()] : null, el("small", {}, outLink(i.src.url, i.src.name)))))),
          hits.length > shown ? el("div", { class: "cm-more" }, el("button", { class: "btn", type: "button", text: `Show ${Math.min(100, hits.length - shown)} more`, onclick: () => { shown += 100; draw(); } })) : null)
          : el("div", { class: "card" }, el("div", { class: "empty", text: "No post matches. Try fewer or different words, or another blog." })));
    }
    const find = el("div", { class: "field rs-find" }, el("label", { text: "Find a post" }), researchSearch(state, "inflation, monetary policy, VAR, remittance…", "Find a post", () => { shown = 100; draw(); }));
    const orgs = sources.filter((x) => x.org).length;
    function drawFilters() {
      const within = sources.filter(ofKind);
      if (state.s && !within.some((x) => x.key === state.s)) state.s = "";
      put(filters, find,
        orgs ? researchSelect(state, "f", "Written at", [["", `Blogs and think tanks (${fmt(all.length, 0)})`], ["own", `Personal blogs (${fmt(count((i) => !i.src.org), 0)})`], ["org", `Think tanks (${fmt(count((i) => i.src.org), 0)})`]], change) : null,
        researchSelect(state, "s", "Source", [["", "All sources"], ...within.map((x) => [x.key, `${x.name} (${count((i) => i.s === x.key)})`])], change),
        researchSelect(state, "l", "Language of the title", [["", "English and Nepali"], ["en", `English (${fmt(count((i) => i.l === "en"), 0)})`], ["ne", `Nepali (${fmt(count((i) => i.l === "ne"), 0)})`]], change));
    }
    put(body, filters, results,
      el("p", { class: "note" }, `Read from ${sources.length - orgs} personal blog${sources.length - orgs === 1 ? "" : "s"}${orgs ? ` and the pages of ${orgs} think tank${orgs === 1 ? "" : "s"}` : ""}, twice a day; a post stays three years. Only the title, its link and its date are kept: no text and no author names. The think tanks' reports and papers are in `,
        el("a", { href: "#/publications", text: "Publications" }), `; op-eds from the news outlets are on the `,
        el("a", { href: "#/news?k=Opinion", text: "News page" }), ". A listing is not an endorsement."));
    drawFilters();
    draw();
  });
}

/* How the catalogues class access to a study's data, in plain words, and what to do for each. */
const MICRO_ACCESS = {
  open: ["Open", "Download the files from the catalogue entry."],
  direct: ["Direct download", "Download the files from the catalogue entry; no application is needed."],
  public: ["Public use", "Sign in to the catalogue with a free account, say what the data is for and accept the terms; the files can then be downloaded."],
  licensed: ["On application", "Apply from the catalogue entry with a short description of the research. The holder reviews the request and, if it agrees, releases the files under a licence."],
  enclave: ["On site only", "The data is used on the holder's premises or secure system. Apply to the holder from the catalogue entry."],
  remote: ["With another holder", "The entry points to the agency that holds the files. Follow its link and that agency's terms."],
  none: ["Documentation only", "The catalogue publishes the documentation; the data files are not offered there. Ask the producer whether they can be requested."],
  "": ["See the entry", "The catalogue entry says how the data can be had."] };
function renderMicrodata(params) {
  researchPage("Microdata", "Every survey and census on Nepal listed in the catalogues that hold microdata: who produced it, where it is held, how to ask for it and what it costs.", (r, body) => {
    const nso = r.micro.items.find((m) => m.rules) || {}, cat = r.catalog, results = el("div", {});
    const guide = nso.how ? el("details", { class: "card rs-how", open: cat.items.length ? null : "" }, el("summary", {}, el("h2", { text: "Asking the National Statistics Office for microdata" })),
      el("ol", {}, nso.how.map((x) => el("li", { text: x }))),
      el("p", {}, el("b", { text: "Price: " }), r.micro.nso_price || nso.price), el("p", { text: r.micro.conditions }),
      el("p", { class: "rs-links" }, outLink(nso.rules, "NSO's rules for microdata"), outLink("https://microdata.nsonepal.gov.np/index.php/catalog", "NSO Microdata Catalog"))) : null;
    if (!cat.items.length) {                 // the catalogues have not been read yet: the short list kept by hand
      const rows = r.micro.items;
      put(body, guide, el("div", { class: "card flush md-list" }, rows.map((m) => el("article", { class: "md-row" },
        el("div", { class: "md-what" }, el("h3", {}, m.title, el("small", { text: ` ${m.years}` })), el("p", { class: "rs-kind", text: `${m.producer} · ${m.topic}` }), m.note ? el("p", { class: "rs-focus", text: m.note }) : null),
        el("div", { class: "md-access" }, el("span", { class: "pill", text: m.access }), el("p", {}, el("b", { text: "Price: " }), m.price)),
        el("div", { class: "md-how" }, el("details", {}, el("summary", { text: "How to get it" }), el("ol", {}, m.how.map((x) => el("li", { text: x })))), el("p", { class: "rs-links" }, outLink(m.url, "Open the entry")))))),
        el("p", { class: "note", text: `${r.micro.note} Checked on ${fullDay(r.micro.checked)}.` }));
      return;
    }
    const all = cat.items, state = { q: params.get("q") || "", c: params.get("c") || "", a: params.get("a") || "", g: params.get("g") || "", y: params.get("y") || "", o: params.get("o") || "" }, filters = el("div", { class: "pub-filters" });
    let shown = 60;
    const inCat = (m, key) => m.c === key || (m.also || []).some((x) => x.c === key);
    const accessOf = (m) => (m.c === "nso" ? (m.a === "none" ? "none" : "nso") : m.a || "");
    const accessName = (code) => (code === "nso" ? "On request, for a fee" : MICRO_ACCESS[code][0]);
    const decades = [...new Set(all.map((m) => m.y0 && Math.floor(m.y0 / 10) * 10).filter(Boolean))].sort((x, y) => y - x);
    const change = () => { shown = 60; draw(); };
    function row(m) {
      const code = accessOf(m), holder = cat.held[m.c];
      return el("article", { class: "md-row" },
        el("div", { class: "md-what" }, el("h3", {}, outLink(m.u, m.t), m.years && !m.t.includes(String(m.y0)) ? el("small", { text: ` ${m.years}` }) : null),
          el("p", { class: "rs-kind", text: `${m.p || "Producer not stated in the entry"}${m.g ? " · covers several countries, Nepal among them" : ""}` })),
        el("div", { class: "md-access" }, el("span", { class: "pill", text: accessName(code) }),
          el("p", {}, el("b", { text: "Price: " }), code === "nso" ? "set by NSO for each dataset and user category; amounts are not published online." : code === "remote" ? "set by the agency that holds the files." : code === "none" ? "not applicable." : "no charge is stated in the catalogue.")),
        el("div", { class: "md-how" }, el("details", {}, el("summary", { text: "How to get it" }),
          code === "nso" ? el("ol", {}, nso.how.map((x) => el("li", { text: x }))) : el("p", { text: MICRO_ACCESS[code][1] })),
          el("p", { class: "rs-links" }, outLink(m.u, holder.short), (m.also || []).filter((x) => cat.held[x.c]).map((x) => outLink(x.u, cat.held[x.c].short)))));
    }
    function draw() {
      keepInAddress("microdata", state);
      const words = wordsOf(state.q);
      const hits = all.filter((m) => (!state.c || inCat(m, state.c)) && (!state.a || accessOf(m) === state.a) && (!state.g || (state.g === "np") === !m.g) && (!state.y || (m.y0 && Math.floor(m.y0 / 10) * 10 === +state.y)) && words.every((w) => m.ht.includes(w)));
      if (state.o === "az") hits.sort((x, y) => x.t.localeCompare(y.t));
      put(results,
        el("p", { class: "daily-line" }, el("b", { text: fmt(hits.length, 0) }), ` dataset${hits.length === 1 ? "" : "s"}`, state.q.trim() ? ` for “${state.q.trim()}”` : "", hits.length < all.length ? ` of ${fmt(all.length, 0)}` : ""),
        hits.length ? el("div", { class: "card flush md-list" }, hits.slice(0, shown).map(row),
          hits.length > shown ? el("div", { class: "cm-more" }, el("button", { class: "btn", type: "button", text: `Show ${Math.min(60, hits.length - shown)} more`, onclick: () => { shown += 60; draw(); } }),
            " ", el("button", { class: "btn quiet", type: "button", text: `Show all ${fmt(hits.length, 0)}`, onclick: () => { shown = hits.length; draw(); } })) : null)
          : el("div", { class: "card" }, el("div", { class: "empty", text: "No dataset matches. Try a survey name, a producer or a year." })));
    }
    const codes = [...new Set(all.map(accessOf))].sort((x, y) => all.filter((m) => accessOf(m) === y).length - all.filter((m) => accessOf(m) === x).length);
    put(filters, el("div", { class: "field rs-find" }, el("label", { text: "Find a dataset" }), researchSearch(state, "living standards, labour force, census, enterprise, health…", "Find a dataset", change)),
      researchSelect(state, "c", "Catalogue", [["", `All catalogues (${fmt(all.length, 0)})`], ...cat.catalogs.map((c) => [c.key, `${c.short} (${fmt(c.count, 0)})`])], change),
      researchSelect(state, "a", "Access", [["", "Any access"], ...codes.map((c) => [c, `${accessName(c)} (${all.filter((m) => accessOf(m) === c).length})`])], change),
      researchSelect(state, "g", "Coverage", [["", "Nepal and multi-country"], ["np", `Nepal only (${all.filter((m) => !m.g).length})`], ["multi", `Multi-country (${all.filter((m) => m.g).length})`]], change),
      researchSelect(state, "y", "Years", [["", "All years"], ...decades.map((d) => [String(d), `${d}s`])], change),
      researchSelect(state, "o", "Order", [["", "Newest first"], ["az", "A to Z"]], change));
    put(body, guide, filters, results,
      el("p", { class: "note" }, `The list is read twice a day from the catalogues of `, cat.catalogs.flatMap((c, n) => [n ? ", " : "", outLink(c.url, c.name)]),
        `${cat.built ? `; last changed ${nepalStamp(cat.built)}` : ""}. A study listed by several catalogues appears once, with a link to each. Access and price are as each catalogue states them; rules change, so confirm with the holder before you plan around them.`));
    draw();
  });
}

const SECTOR_BRIEF = { real: "GDP, growth and the structure of the economy", prices: "Inflation, price indices and wages", monetary: "Money supply, credit and deposits",
  financial: "Interest rates, banks and access to banking", fiscal: "Revenue, expenditure and public debt", external: "Trade, remittances, reserves and the balance of payments" };
/**
 * A menu under the navigation bar. It opens when the pointer rests on its button, on a click or tap, and from the
 * keyboard; one open menu closes the other.
 */
const openMenus = new Set();
function navMenu(bar, { id, label, items, current, brief, count, countAttr = "data-count", onOpen, head, note }) {
  const here = items.find((x) => x.key === current), wide = !!head;
  const menu = el("div", { class: "submenu" + (wide ? " wide" : ""), id, hidden: "" },
    head ? el("p", { class: "submenu-head", text: head }) : null,
    items.map((x) => el("a", { href: `#/${x.key}`, "aria-current": x.key === current ? "page" : null },
      el("b", {}, el("span", { text: x.label }), count ? el("i", { [countAttr]: x.key, text: count(x.key) }) : null), el("span", { text: brief[x.key] || "" }))),
    note ? el("p", { class: "submenu-note", text: note }) : null);
  const button = el("button", { type: "button", class: "tab-more" + (here ? " current" : ""), "aria-expanded": "false", "aria-controls": id, "aria-haspopup": "true" },
    label, here ? el("span", { class: "sr-only", text: `: ${here.label}` }) : null, el("span", { class: "caret", "aria-hidden": "true" }));
  let closing = null, openedAt = 0;
  const place = () => { const r = button.getBoundingClientRect(), host = bar.getBoundingClientRect(), width = Math.min(wide ? 580 : 292, host.width - 16);
    menu.style.left = `${Math.max(8, Math.min(r.left - host.left, host.width - width - 8))}px`; };
  const close = () => { clearTimeout(closing); menu.hidden = true; button.setAttribute("aria-expanded", "false"); openMenus.delete(close); };
  const open = () => { clearTimeout(closing); for (const other of [...openMenus]) if (other !== close) other(); place(); if (menu.hidden) openedAt = Date.now(); menu.hidden = false; button.setAttribute("aria-expanded", "true"); openMenus.add(close);
    if (onOpen) onOpen(menu); };
  const closeSoon = () => { clearTimeout(closing); closing = setTimeout(close, 220); };
  for (const part of [button, menu]) { part.addEventListener("mouseenter", open); part.addEventListener("mouseleave", closeSoon); }
  // A tap first "hovers" and then clicks: a click right after the menu opened leaves it open.
  button.addEventListener("click", () => (menu.hidden || Date.now() - openedAt < 400 ? open() : close()));
  button.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); open(); menu.querySelector("a").focus(); } });
  menu.addEventListener("keydown", (e) => {
    const links = [...menu.querySelectorAll("a")], at = links.indexOf(document.activeElement);
    if (e.key === "Escape") { close(); button.focus(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); links[(at + 1) % links.length].focus(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); links[(at - 1 + links.length) % links.length].focus(); }
  });
  menu.addEventListener("click", close);
  for (const part of [button, menu]) part.addEventListener("focusout", () => setTimeout(() => { if (!menu.contains(document.activeElement) && document.activeElement !== button) close(); }, 0));
  return { button, menu };
}
function renderNav(current) {
  const nav = $("#nav"), bar = nav.parentElement;
  const sectors = SECTIONS.filter((x) => x.category), research = SECTIONS.filter((x) => x.group === "research"), top = SECTIONS.filter((x) => !x.category && (!x.group || x === research[0]));
  for (const old of bar.querySelectorAll(".submenu")) old.remove();
  openMenus.clear();
  const researchMenu = navMenu(bar, { id: "researchMenu", label: "Research", items: research, current, brief: RESEARCH_BRIEF, count: researchCount, onOpen: () => loadResearch().catch(() => {}),
    head: "Research on Nepal's economy: the studies, the institutes, the blogs and the data behind them.",
    note: "A listing is not a ranking or an endorsement." });
  const sectorCount = (key) => {                                 // how many indicators the sector holds, once the list is read
    const section = SECTIONS.find((x) => x.key === key); let n = 0;
    for (const x of store.series.values()) if (x.category === section.category && x.active !== false) n += 1;
    return n ? `${fmt(n, 0)} ${n === 1 ? "indicator" : "indicators"}` : "";
  };
  const sectorMenu = navMenu(bar, { id: "sectorMenu", label: "Sectors", items: sectors, current, brief: SECTOR_BRIEF, count: sectorCount, countAttr: "data-sector-count",
    onOpen: (menu) => { for (const node of menu.querySelectorAll("[data-sector-count]")) node.textContent = sectorCount(node.getAttribute("data-sector-count")); },
    head: "Nepal's economy sector by sector: each indicator with its latest figure, its history and a chart.",
    note: "Figures are gathered from their publishers and checked every day; each indicator names its source." });
  put(nav, ...top.map((x) => x.group ? researchMenu.button : el("a", { href: `#/${x.key}`, "aria-current": x.key === current ? "page" : null }, x.label,
      x.key === "releases" && newReleases().length ? el("span", { class: "count", text: String(newReleases().length) }) : null)),
    // NEO Blog is being tested: its tab is shown to the blog's staff only (administrators, and the authors and editors they name)
    store.role === "admin" || (store.session && store.blog && store.blog.role) ? el("a", { href: "#/blog", "aria-current": current === "blog" ? "page" : null }, "NEO Blog") : null,
    el("span", { class: "sep", "aria-hidden": "true" }), sectorMenu.button);
  bar.append(researchMenu.menu, sectorMenu.menu);
  // On a narrow screen the bar scrolls sideways: the tab of the page that is open is brought into view.
  const here = nav.querySelector('a[aria-current="page"], .tab-more.current');
  if (here) { const r = here.getBoundingClientRect(), box = nav.getBoundingClientRect(); if (r.right > box.right || r.left < box.left) nav.scrollLeft += r.left - box.left - 24; }
  for (const a of document.querySelectorAll('#adminLink, #foot a[href="#/admin"]')) a.textContent = store.session ? "Administrator" : "Administrator sign in";
}

const SOURCE_LINKS = [["Nepal Rastra Bank", "https://www.nrb.org.np/"], ["Ministry of Finance", "https://mof.gov.np/"], ["National Planning Commission", "https://npc.gov.np/"],
  ["National Statistics Office", "https://nsonepal.gov.np/"], ["Kalimati market board", "https://kalimatimarket.gov.np/"], ["World Bank", "https://www.worldbank.org/en/country/nepal"],
  ["International Monetary Fund", "https://www.imf.org/en/Countries/NPL"], ["Asian Development Bank", "https://www.adb.org/where-we-work/nepal"], ["ABDC Journal Quality List", "https://abdc.edu.au/abdc-journal-quality-list/"]];

/* The people behind the site, in the order they are credited. Names an administrator adds on the Administrator page
   (contributors who agreed to be shown) follow these. */
const CONTRIBUTORS = ["Rohan Byanjankar", "Pujan Adhikari", "Niraj Bhusal"];
const SITE_URL = "https://rohanbyanjankar.github.io/macro-dashboard/";
const FIRST_YEAR = 2027;                                         // the year the Observatory was released
const creditNames = () => [...CONTRIBUTORS, ...((store.public && store.public.contributors) || []).map((n) => String(n).trim())
  .filter((n) => n && !CONTRIBUTORS.some((c) => c.toLowerCase() === n.toLowerCase())).slice(0, 40)];
const nameList = (names) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`);
/** "Rohan Byanjankar" as a reference list writes it: "Byanjankar, R." */
const citedName = (name) => { const parts = name.trim().split(/\s+/), last = parts.pop(); return `${last}, ${parts.map((x) => x[0].toUpperCase() + ".").join(" ")}`; };
function citation() {
  const who = CONTRIBUTORS.map(citedName), now = nepalNow();
  const authors = who.length < 3 ? who.join(", & ") : `${who.slice(0, -1).join(", ")}, & ${who[who.length - 1]}`;
  return { authors: `${authors} (${FIRST_YEAR}). `, title: "Nepal Economic Observatory", rest: `. Retrieved ${LONG_MONTHS[now.getUTCMonth()]} ${now.getUTCDate()}, ${now.getUTCFullYear()}, from ${SITE_URL}` };
}
/** The suggested reference with a button that copies it. */
function citeBlock() {
  const c = citation(), copy = el("button", { class: "btn", type: "button", text: "Copy citation" });
  copy.onclick = () => {
    const done = (text) => { copy.textContent = text; setTimeout(() => { copy.textContent = "Copy citation"; }, 2000); };
    if (!navigator.clipboard) { done("Select the text to copy it"); return; }
    navigator.clipboard.writeText(c.authors + c.title + c.rest).then(() => done("Citation copied"), () => done("Select the text to copy it"));
  };
  return [el("p", { class: "cite-text" }, c.authors, el("i", { text: c.title }), c.rest), copy];
}
/** The end of the home page: who the Observatory is by, and how to cite it. */
function colophon() {
  return el("section", { class: "colophon", "aria-label": "Contributors and citation" },
    el("div", { class: "colophon-who" }, el("h2", { text: "Contributors" }), el("ul", {}, creditNames().map((n) => el("li", { text: n })))),
    el("div", { class: "colophon-cite" }, el("h2", { text: "Cite the Observatory" }), ...citeBlock()));
}

/** The footer of every page: where to go, where the material comes from, how the figures are prepared, when they were refreshed. */
function renderFoot() {
  const m = store.meta.methodology || {};
  const column = (title, links) => el("nav", { class: "foot-col", "aria-label": title }, el("h2", { text: title }),
    el("ul", {}, links.map(([text, href, out]) => el("li", {}, el("a", out ? { href, target: "_blank", rel: "noopener", text } : { href, text })))));
  const notes = el("details", { class: "foot-notes", id: "footNotes" }, el("summary", { text: "How the figures are prepared" }),
    el("p", {}, "Indicators come from Nepal Rastra Bank: the ", el("a", { href: "https://www.nrb.org.np/database-on-nepalese-economy/", target: "_blank", rel: "noopener", text: "Database on the Nepalese Economy" }),
      ", Banking and Financial Statistics, the Quarterly Economic Bulletin and the monthly Current Macroeconomic and Financial Situation tables. The newest months of many series come from the monthly tables and are provisional until NRB extends its database files. The fiscal year runs from mid-July to mid-July; monthly observations are dated at the middle of the Gregorian month in which the Nepali month ends."),
    el("p", { text: [m.fiscal_and_bop, m.prices].filter(Boolean).join(" ") }),
    el("p", {}, "Daily figures come from the ", el("a", { href: "https://kalimatimarket.gov.np/", target: "_blank", rel: "noopener", text: "Kalimati Fruits and Vegetable Market Development Board" }),
      " (wholesale prices and arrivals) and Nepal Rastra Bank (deposits and lending, interest rates, exchange rates, and its daily files of bank liquidity and the NEPSE index). They are kept in files beside the database and are not part of the data explorer."),
    el("p", { text: "When data are converted to a lower frequency, flows are summed, stocks take the end-of-period value, and rates and indices are averaged; only complete periods are shown. Publications and journal articles are listed with links to their publishers; nothing is copied from them." }));
  const live = isLive();
  const data = nepalStamp(live ? store.live.generated || store.meta.generated_utc : store.meta.generated_utc);
  const docs = store.recent && store.recent.generated_utc ? nepalStamp(store.recent.generated_utc) : "";
  const names = creditNames();
  const cite = el("details", { class: "foot-notes foot-cite", id: "footCite" }, el("summary", { text: "How to cite this site" }), ...citeBlock());
  const counting = el("details", { class: "foot-notes", id: "footCounting" }, el("summary", { text: "How visits are counted" }),
    el("p", { text: "To know how many people use the site, it counts the pages that are opened. Your browser keeps a random number so that your pages count as one visitor. With each page the site records which page it was, the website you came from, whether you are on a phone or a computer, and your country. It keeps no name, no network (IP) address and nothing you search for, uses no advertising or outside tracking service, and only the site's administrator sees the counts. If your browser sends a “Do Not Track” or Global Privacy Control signal, no number is kept in it." }));
  const mark = $(".brand-mark").cloneNode(true);
  put($("#foot"),
    el("div", { class: "wrap foot-top" },
      el("div", { class: "foot-brand" }, el("a", { class: "foot-name", href: "#/overview" }, mark, el("span", { text: "Nepal Economic Observatory" })),
        el("p", { text: "Official figures, publications and research on Nepal's economy, gathered from their publishers and checked every day." }),
        el("p", { class: "foot-caution", text: "Figures are reproduced for analysis. They are not official statistics of this site; for official use, go to the source." }),
        el("div", { class: "foot-people" }, el("h2", { text: "Contributors" }), el("ul", {}, names.map((n) => el("li", { text: n }))))),
      column("Explore", SECTIONS.filter((x) => !x.category && !x.group).map((x) => [x.label, `#/${x.key}`])),
      column("Research", SECTIONS.filter((x) => x.group === "research").map((x) => [x.label, `#/${x.key}`])),
      column("Sectors", SECTIONS.filter((x) => x.category).map((x) => [x.label, `#/${x.key}`])),
      column("Sources", SOURCE_LINKS.map(([text, href]) => [text, href, true])),
      el("nav", { class: "foot-col", "aria-label": "This site" }, el("h2", { text: "This site" }), el("ul", {},
        el("li", {}, el("button", { type: "button", text: "How the figures are prepared", onclick: () => { notes.open = true; notes.scrollIntoView({ block: "start", behavior: "smooth" }); } })),
        el("li", {}, el("button", { type: "button", text: "How to cite this site", onclick: () => { cite.open = true; cite.scrollIntoView({ block: "start", behavior: "smooth" }); } })),
        el("li", {}, el("button", { type: "button", text: "How visits are counted", onclick: () => { counting.open = true; counting.scrollIntoView({ block: "start", behavior: "smooth" }); } })),
        el("li", {}, el("a", { href: "#/releases", text: "What was released lately" })),
        el("li", {}, el("a", { href: "#/admin", text: store.session ? "Administrator" : "Administrator sign in" })),
        el("li", {}, el("button", { type: "button", text: "Back to the top", onclick: () => window.scrollTo({ top: 0, behavior: "smooth" }) }))))),
    el("div", { class: "wrap" }, notes, cite, counting),
    el("div", { class: "foot-base" }, el("div", { class: "wrap foot-base-in" },
      el("p", {}, data ? `Indicators refreshed ${data}.` : "", docs ? ` Publications refreshed ${docs}.` : ""),
      el("p", {}, `Nepal Economic Observatory, ${new Date().getFullYear()}. Data and documents remain the work of their publishers.`,
        el("span", { class: "print-only", text: ` Contributors: ${nameList(names)}.` })))));
}

/** What every visitor may read from the database: the site notice and the names contributors agreed to show. */
async function loadPublic() {
  try {
    const early = takeEarly("rpc:observatory_public");
    try { if (!early) throw new Error("not started"); store.public = await Promise.race([early, new Promise((_, late) => setTimeout(() => late(new Error("slow")), 15000))]); }
    catch (e) { store.public = await rest("/rest/v1/rpc/observatory_public", { method: "POST", body: "{}" }); }
  }
  catch (e) { store.public = null; }                            // not installed, or the database is unreachable: no notice, no credits
  const changed = store.public && store.public.display ? setDisplay(store.public.display) : false;
  showNotice();
  renderFoot();
  return changed;
}

// ------------------------------------------------------------------ visitor counts
/* One record for each page opened goes to the database (supabase/migrations/20270101190000_site_views.sql), which
   only administrators can read (Administrator page, Visitors). The browser keeps a random number so that one
   person's pages count as one visitor, and a second one that changes after 30 minutes without a page, which makes
   a visit. No name, address or search words are sent. A browser that asks not to be tracked keeps no number. Pages
   opened while signed in on the Administrator page, by automated browsers, or on a copy of the site elsewhere are not counted. */
const COUNTED_HOST = "rohanbyanjankar.github.io";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)));
let countedPage = null;
/** Where the visit came from: a tag in the address (?utm_source= or ?from=), else the referring site, else "direct". */
function cameFrom() {
  const q = new URLSearchParams(location.search), tag = q.get("utm_source") || q.get("from");
  if (tag && /^[a-z0-9][a-z0-9._-]{0,39}$/i.test(tag)) return tag.toLowerCase();
  try {
    const r = new URL(document.referrer), host = r.hostname.toLowerCase().replace(/^www\./, "");
    if (host && !(host === location.hostname && r.pathname.startsWith("/macro-dashboard"))) return host.slice(0, 80);
  } catch (e) { /* no referring page */ }
  return "direct";
}
function countView(page) {
  const firstOfLoad = countedPage === null;
  if (page === countedPage) return;                    // the same page with other options chosen is not another view
  countedPage = page;
  if (page === "admin" || store.session || navigator.webdriver || location.hostname !== COUNTED_HOST) return;
  const send = () => {
    try {
      if (store.session) return;
      const now = Date.now(), body = { p_page: page, p_device: innerWidth < 640 ? "phone" : innerWidth < 1024 ? "tablet" : "computer" };
      let first = firstOfLoad;
      if (!(navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true)) {
        try {
          let who = null, visit = null;
          try { who = JSON.parse(localStorage.getItem("neoVisitor")); visit = JSON.parse(localStorage.getItem("neoVisit")); } catch (e) { /* start again */ }
          if (!who || !UUID_RE.test(who.id)) { who = { id: newId(), since: now }; localStorage.setItem("neoVisitor", JSON.stringify(who)); body.p_new = true; }
          first = !visit || !UUID_RE.test(visit.id) || now - visit.t > 30 * 60000;
          if (first) visit = { id: newId() };
          visit.t = now;
          localStorage.setItem("neoVisit", JSON.stringify(visit));
          body.p_visitor = who.id; body.p_visit = visit.id;
        } catch (e) { first = firstOfLoad; delete body.p_new; }       // storage is closed: the view is counted without a number
      }
      if (first) body.p_ref = cameFrom();
      fetch(`${API}/rest/v1/rpc/site_view`, { method: "POST", keepalive: true, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
    } catch (e) { /* counting never gets in the reader's way */ }
  };
  window.requestIdleCallback ? requestIdleCallback(send, { timeout: 1500 }) : setTimeout(send, 800);
}

function showNotice() {
  const host = $("#notice"), n = store.public && store.public.notice;
  host.hidden = !(n && n.text);
  host.className = "site-notice" + (n && n.kind === "warning" ? " warning" : "");
  put(host, n && n.text ? el("div", { class: "wrap" }, el("b", { text: n.kind === "warning" ? "Notice" : "Note" }), el("span", { text: n.text })) : null);
}

/* NEO Blog lives in blog.js, which is fetched the first time one of its pages is opened. */
let blogFile = null;
const BLOG_VERSION = "20270102b";                                 // raised whenever blog.js changes
function renderBlog(path) {
  const token = store.token, host = $("#page");
  put(host, el("div", { class: "empty", text: "Opening NEO Blog…" }));
  window.scrollTo(0, 0);
  if (!blogFile) blogFile = new Promise((done, fail) => { const s = document.createElement("script"); s.src = `blog.js?v=${BLOG_VERSION}`; s.onload = done; s.onerror = () => { blogFile = null; fail(new Error("The page could not be loaded.")); }; document.head.append(s); });
  blogFile.then(() => { if (token === store.token) return window.NEOBlog.render(path, { el, put, fmt, rest, rpc, store, API, KEY, reason, fullDay, nepalStamp }); })
    .catch((err) => { if (token === store.token) put(host, el("div", { class: "msg error", text: `NEO Blog could not be opened. ${reason(err)}` })); });
}
function route() {
  store.token++;
  const token = store.token;
  tip.hide();
  const [path, query] = (location.hash.replace(/^#\/?/, "") || "overview").split("?");
  const params = new URLSearchParams(query || "");
  const section = SECTIONS.find((s) => s.key === path), blog = path === "blog" || path.startsWith("blog/");
  renderNav(section ? section.key : path === "admin" ? "admin" : blog ? "blog" : "overview");
  if (blog) { renderBlog(path); return; }                          // NEO Blog: its own file, loaded when first opened; not counted while it is tested
  countView(section ? section.key : path === "admin" ? "admin" : "overview");
  document.title = section && section.key !== "overview" ? `${section.label} | Nepal Economic Observatory` : "Nepal Economic Observatory: data, documents and research on Nepal's economy";
  const draw = () => {
    if (path === "admin") renderAdmin();
    else if (path === "releases") renderReleases();
    else if (path === "daily") renderDaily();
    else if (path === "publications") renderPublications(params);
    else if (path === "articles") renderArticles(params);
    else if (path === "news") renderNews(params);
    else if (path === "thinktanks") renderThinkTanks(params);
    else if (path === "commentary") renderCommentary(params);
    else if (path === "microdata") renderMicrodata(params);
    else if (path === "explorer") renderExplorer(params);
    else if (section && CHARTS[section.key]) renderSection(section);
    else renderOverview();
    if (path !== "explorer" || !params.has("s")) window.scrollTo(0, 0);
  };
  // A page with a page file waits for it (a moment, as a rule already here) so that its figures do not go to the database one by one.
  const page = pageOf(path);
  if (!page || store.packDone.has(page)) { draw(); return; }
  const waiting = setTimeout(() => { if (token === store.token) put($("#page"), el("div", { class: "empty", text: "Loading…" })); }, 300);
  Promise.race([loadPack(page), new Promise((done) => setTimeout(done, 4000))]).then(() => { clearTimeout(waiting); if (token === store.token) draw(); });
}
/** Draws the page in view again without losing the reader's place: the words typed in the home page's search box, the cursor and the scroll position. */
function redraw() {
  const old = currentPath() === "overview" ? $("#page .hero input[type=search]") : null;
  const typed = old ? old.value : "", typing = !!old && document.activeElement === old, y = window.scrollY, token = store.token;
  route();
  if (store.token !== token + 1) return;
  const box = (typed || typing) && currentPath() === "overview" ? $("#page .hero input[type=search]") : null;
  if (box) { box.value = typed; if (typing) box.focus(); if (typed) box.dispatchEvent(new Event("input", { bubbles: true })); }
  if (y) window.scrollTo(0, y);
}

/* Repeat visits: the home page as it was last drawn is kept in this browser and shown by index.html at once, then replaced
   by the fresh one. Only the public home page is kept, never a signed-in page. */
const ASSET_VERSION = document.documentElement.dataset.v || "";
function keepHomeForNextVisit(token) {
  setTimeout(() => {
    let tries = 0;
    const save = () => {
      if (token !== store.token || store.session || !$("#page .hero")) return;
      if (/Loading…|Reading the latest figures…/.test($("#page").textContent)) { if (++tries < 4) setTimeout(save, 3000); return; }      // figures still arriving: a half-filled page is not kept
      try { localStorage.setItem("neoHome", JSON.stringify({ v: ASSET_VERSION, t: Date.now(), page: $("#page").innerHTML, nav: $("#nav").innerHTML, status: $("#status").innerHTML })); }
      catch (e) { try { localStorage.removeItem("neoHome"); } catch (e2) { /* storage is optional */ } }
    };
    window.requestIdleCallback ? requestIdleCallback(save, { timeout: 3000 }) : save();
  }, 4500);
}
/* The page frame (index.html, style sheet, script) is kept by sw.js, so a repeat visit does not wait for the network. When the
   site has a newer frame than the one just shown, a page that has only just opened loads it; a page in use is left alone. */
function keepFrame() {
  if (!("serviceWorker" in navigator) || !(location.protocol === "https:" || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) return;
  let touched = false;
  ["pointerdown", "keydown"].forEach((kind) => window.addEventListener(kind, () => { touched = true; }, { once: true, capture: true, passive: true }));
  const newer = () => {
    if (touched || performance.now() > 15000 || currentPath() === "admin") return;
    try {
      if (Date.now() - Number(sessionStorage.getItem("neoFrameLoaded") || 0) < 60000) return;
      sessionStorage.setItem("neoFrameLoaded", String(Date.now()));
      localStorage.removeItem("neoHome");
    } catch (e) { return; }
    location.reload();
  };
  navigator.serviceWorker.addEventListener("message", (event) => { if (event.data && event.data.type === "neo-new-frame") newer(); });
  if (window.__newFrame) newer();                             // the word came while this script was still starting
  navigator.serviceWorker.register("sw.js").catch(() => { /* the site works without it */ });
}
const currentPath = () => (location.hash.replace(/^#\/?/, "") || "overview").split("?")[0];

async function start() {
  if (!window.__painted) {
    renderNav(currentPath());
    put($("#page"), el("div", { class: "empty", text: "Loading indicators…" }));
  }
  try { store.display = readDisplay(JSON.parse(localStorage.getItem("neoDisplay") || "null")); } catch (e) { /* the defaults stand */ }
  // Everything the first page needs is asked for at once; the small files rarely take longer than the indicators.
  let begun = false, settled = false;
  // The periods for the New mark come from the database; the page does not wait for them, and is drawn again only if they differ from the ones remembered.
  loadPublic().then((changed) => { if (changed && begun) { if (currentPath() === "overview") redraw(); else renderNav(currentPath()); } });
  const extras = Promise.all([loadReleases(), loadDaily(), loadRecent(), loadArticleSummary(), loadNewsLatest(), loadForecasts()]).then(() => { settled = true; });
  extras.then(() => { const later = () => loadResearch().catch(() => {}); fillResearchCounts(); window.requestIdleCallback ? requestIdleCallback(later, { timeout: 4000 }) : setTimeout(later, 1500); });
  const first = pageOf(currentPath());
  if (first) loadPack(first);
  try {
    await loadCatalog(first);
  } catch (e) {
    put($("#page"), el("div", { class: "card" }, el("div", { class: "msg error", text: e.message }),
      el("button", { class: "btn", type: "button", text: "Try again", onclick: () => location.reload() })));
    $("#status").textContent = "Data could not be loaded.";
    return;
  }
  try { performance.mark("neo-data"); } catch (e) { /* timing marks are optional */ }
  await Promise.race([Promise.all([extras, first ? loadPack(first) : null]), new Promise((done) => setTimeout(done, 150))]);
  if (first && !store.packDone.has(first)) await Promise.race([loadPack(first), new Promise((done) => setTimeout(done, 3000))]);
  const drawnWithAll = settled;
  showStatus();
  renderFoot();
  window.addEventListener("hashchange", route);
  begun = true;
  store.begun = true;
  redraw();                                                   // the first drawing; it keeps what a reader typed into the page kept from the last visit
  // The larger files of a page start arriving as soon as the reader points at its link.
  const warm = (event) => {
    const link = event.target.closest && event.target.closest('a[href^="#/"]');
    const to = link ? link.getAttribute("href").slice(2).split("?")[0] : "";
    if (PAGE_FILES.has(to)) loadPack(to);
    else if (to === "publications") loadLibrary().catch(() => {});
    else if (to === "articles") loadArticles().catch(() => {});
    else if (to === "news") loadNews().catch(() => {});
  };
  document.addEventListener("pointerover", warm, { passive: true });
  document.addEventListener("touchstart", warm, { passive: true });
  document.addEventListener("focusin", warm);
  try { performance.mark("neo-drawn"); } catch (e) { /* timing marks are optional */ }
  keepFrame();
  // A small file that came in after the page was drawn: draw the home page once more.
  if (!drawnWithAll) extras.then(() => { renderFoot(); if (currentPath() === "overview") redraw(); else renderNav(currentPath()); });
}

start();
})();
