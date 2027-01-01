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
  const BLUE = "#003893", GREY = "#8990a3", TERRA = "#c8102e", INK = "#14213d", MUTED = "#5b6478", RULE = "#dce1ea";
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
  /** The Nepali date of a fiscal day, such as "20 Poush 2083": starts is [[fiscal month, first fiscal day], ...] for that fiscal year. */
  function nepaliDay(fy, starts, k, withYear = true) {
    let hit = null; for (const s of starts || []) if (s[1] <= k && (!hit || s[1] > hit[1])) hit = s;
    if (!hit) return "";
    const base = parseInt(String(fy), 10), year = Number.isFinite(base) ? (hit[0] <= 9 ? base : base + 1) : "";
    return `${k - hit[1] + 1} ${FM[hit[0] - 1]}${withYear && year ? " " + year : ""}`;
  }
  const nepalToday = () => { const n = new Date(Date.now() + 5.75 * 3600 * 1000); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); };

  /* Total revenue follows the classification rules, and nothing else: a head is counted unless the longest active
     rule that opens its code says "omit", which is the choice the database functions behind the other pages make.
     So a rule changed on the Classification rules page changes the brief, the five-year table, the day window and
     every analysis page together. A head with no rule is counted, as it is in the database.

     The groups come from the rules too: Classification 2 "Tax Revenue" is the tax group (VAT, Income Tax, Excise and
     Customs duty by Classification 1, the rest as "Other tax revenue"); a grants class is shown as its own group;
     every other class is a heading of the non-tax group. Each group is the sum of the headings under it.

     To agree with the Financial Comptroller General Office's daily status the rules must count the tax (11) and
     non-tax (14) heads and the shared VAT and excise pools (3331, 3333), and omit the heads that record money
     received through sharing, the vehicle-tax and royalty pools, grants (13), other receipts (15), financing (32),
     the pollution control fee (14521) and, for 2083/84, the driving licence and vehicle registration fee (14256).
     "Match with the FCGO daily status" on the page shows how far any set of rules is from that. */
  const SHARED = { codes: ["11411", "11421", "11456", "11315", "14153", "14154", "14155", "14156", "14157", "14158"],   // only to name why a head is left out
    name: (name) => /^बाँडफा/.test(name) && /प्राप्त/.test(name) && !/बाहेक|नहुने/.test(name) };   // "received through sharing", not "other than shared"
  const stamp = "t6";                                                // change when TOTAL changes, so kept copies are not reused
  const MAJOR = { "vat": "VAT", "value added tax": "VAT", "income tax": "Income Tax", "income-tax": "Income Tax", "excise": "Excise", "excise duty": "Excise", "customs duty": "Customs duty", "customs": "Customs duty", "custom duty": "Customs duty" };
  const OTHER_TAX = "Other tax revenue", OTHER = "Other revenue", TAX = "Tax revenue", NON = "Non-tax revenue", GRANTS = "Grants", OTHER_NON = "Other non-tax revenue", FEES = "Fees, fines and other charges";
  // Non-tax headings as shown: the rules' own "Non tax revenue" class would repeat the name of the group it sits in, and it holds fees, fines and charges.
  const headingName = (w) => (w[0] === TAX ? w[1] : w[0] === GRANTS ? GRANTS : nonTaxName(w[0]));
  const nonTaxName = (broad) => (broad === OTHER ? OTHER_NON : /^non[- ]?tax( revenue)?$/i.test(String(broad).trim()) ? FEES : broad);
  let headName = {}, ruleList = [], calendarRows = [], calendarFor = "";
  const years = new Map();                                           // fiscal year -> its records, added up
  function leftOut(code) {                                           // why a head is not in total revenue, or "" when it is counted
    const c = String(code || ""), rule = ruleFor(ruleList, c);
    if (!rule || rule.action !== "omit") return "";
    if (SHARED.codes.includes(c) || (/^1[14]/.test(c) && SHARED.name(String(headName[c] || "").trim()))) return "received through sharing";
    return "left out by the classification rules";
  }
  /** Where a counted head sits in the tables: [broad heading, specific heading]. */
  function place(code) {
    const c = String(code), rule = ruleFor(ruleList, c), live = rule && rule.action !== "omit";
    const specific = live ? String(rule.classification1 || "").trim() : "", broad = live ? String(rule.classification2 || rule.classification || "").trim() : "";
    const none = !broad || /^unclassif/i.test(broad);
    const taxClass = /^tax revenue$/i.test(broad) || !!MAJOR[broad.toLowerCase()] || (/\btax\b/i.test(broad) && !/non/i.test(broad));   // also rules that name the tax itself as the class
    if (taxClass || (none && /^(11|333[134])/.test(c))) return [TAX, MAJOR[specific.toLowerCase()] || MAJOR[broad.toLowerCase()] || OTHER_TAX];
    if (none) return [OTHER, OTHER];
    if (/grant|अनुदान/i.test(broad)) return [GRANTS, specific && !/^unclassif/i.test(specific) ? specific : GRANTS];
    return [broad, specific && !/^unclassif/i.test(specific) ? specific : broad];
  }

  // A small store in the browser, so that a finished year's records are read once.
  const idb = () => new Promise((done) => { try { const r = indexedDB.open("revenue-intelligence", 1); r.onupgradeneeded = () => r.result.createObjectStore("years"); r.onsuccess = () => done(r.result); r.onerror = () => done(null); } catch (e) { done(null); } });
  const kept = async (key) => { const d = await idb(); if (!d) return null; return new Promise((done) => { const q = d.transaction("years").objectStore("years").get(key); q.onsuccess = () => done(q.result || null); q.onerror = () => done(null); }); };
  const keep = async (key, value) => { const d = await idb(); if (!d) return; try { d.transaction("years", "readwrite").objectStore("years").put(value, key); } catch (e) { /* read again next time */ } };
  const forget = async () => { const d = await idb(); if (d) try { d.transaction("years", "readwrite").objectStore("years").clear(); } catch (e) { /* nothing kept */ } years.clear(); };

  async function calendarOf(list) {
    const want = list.slice().sort().join(","); if (calendarFor === want) return calendarRows;
    calendarRows = await all("fiscal_calendar", "fiscal_year,fiscal_month,fiscal_day,gregorian_date", (q) => q.in("fiscal_year", list).order("gregorian_date", { ascending: true })); calendarFor = want; return calendarRows;
  }

  /** One fiscal year's records by head and fiscal day: { heads: { code: { day: amount } }, lastDay }. */
  async function yearOf(fy, calendar, upto, note) { const y = await yearRead(fy, calendar, upto, note); if (y && y.fy !== fy) y.fy = fy; return y; }
  async function yearRead(fy, calendar, upto, note) {
    const days = {}; let first = null, lastDate = null;
    for (const r of calendar) if (r.fiscal_year === fy) { days[r.gregorian_date] = r.fiscal_day; if (!first || r.gregorian_date < first) first = r.gregorian_date; if (!lastDate || r.gregorian_date > lastDate) lastDate = r.gregorian_date; }
    if (!first) return { heads: {}, rows: 0, lastDay: 0 };
    const end = upto && upto < lastDate ? upto : lastDate, base = `${stamp}|${fy}|${first}`, key = `${base}|${end}|${window.revenueSpeed ? window.revenueSpeed.version() : ""}`;
    const mem = years.get(fy); if (mem && mem.key === key) return mem;
    if (pending.has(key)) return pending.get(key);                   // two tables asking for the same year share one reading
    const job = readYear(fy, days, first, end, base, key, note); pending.set(key, job);
    try { return await job; } finally { pending.delete(key); }
  }
  const pending = new Map();
  let matrixFunction = null;                                         // null: not tried yet; true or false once known
  /** Reads a year's records, or only what is new. A kept copy is used when the number of records in the database
      still matches it; when later dates have been added only those are read; anything else is read in full. */
  async function readYear(fy, days, first, end, base, key, note) {
    const old = await kept(base);
    const counted = await db.from("revenue_daily").select("id", { count: "exact", head: true }).gte("collection_date", first).lte("collection_date", end);
    const count = counted.error ? null : counted.count;
    const finish = (year) => { year.key = key; years.set(fy, year); return year; };
    if (old && count !== null && old.end === end && old.rows === count) return finish(old);
    const read = async (after, heads, tally) => {                    // records after a date (or from the start), merged into heads
      let rows = 0, next = 0, done = false, lastDay = tally.lastDay || 0;
      const worker = async () => { while (!done) { const from = next; next += 1000;
        let q = db.from("revenue_daily").select("collection_date,revenue_head_id,collection_amount").lte("collection_date", end).order("id", { ascending: true });
        q = after ? q.gt("collection_date", after) : q.gte("collection_date", first);
        const { data, error } = await q.range(from, from + 999);
        if (error) throw new Error(error.message);
        for (const r of data || []) { const k = days[r.collection_date]; if (!k) continue; const code = String(r.revenue_head_id), h = heads[code] || (heads[code] = {}); h[k] = (h[k] || 0) + num(r.collection_amount); if (k > lastDay) lastDay = k; }
        rows += (data || []).length; if (note) note(fy, (tally.rows || 0) + rows);
        if (!data || data.length < 1000) done = true; } };
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      return { rows, lastDay };
    };
    if (old && count !== null && old.end < end && old.end >= first) {
      const heads = JSON.parse(JSON.stringify(old.heads)), added = await read(old.end, heads, old);
      if (old.rows + added.rows === count) { const out = { t: Date.now(), heads, rows: count, lastDay: added.lastDay, end }; keep(base, out); return finish(out); }
    }
    // One request when the database has the year function (migration 20261231190000); otherwise a thousand rows at a time.
    if (matrixFunction !== false) {
      const whole = await db.rpc("get_revenue_year_matrix", { p_fiscal_year: fy, p_upto: end });
      if (!whole.error && whole.data && whole.data.ready && whole.data.heads) {
        matrixFunction = true; const heads = whole.data.heads;
        for (const code of Object.keys(heads)) for (const k of Object.keys(heads[code])) heads[code][k] = num(heads[code][k]);
        const out = { t: Date.now(), heads, rows: num(whole.data.rows), lastDay: num(whole.data.last_day), end };
        if (note) note(fy, out.rows);
        keep(base, out); return finish(out);
      }
      if (whole.error) matrixFunction = false;                       // not installed, or not allowed: read the rows
    }
    const heads = {}, got = await read(null, heads, {});
    const out = { t: Date.now(), heads, rows: got.rows, lastDay: got.lastDay, end };
    keep(base, out); return finish(out);
  }
  /** Sum of a year's heads through a fiscal day, grouped by a function of the code (null leaves the head out). */
  function sumBy(year, day, groupOf) {
    const out = {};
    for (const code of Object.keys(year.heads)) { const g = groupOf(code, year.fy); if (g === null) continue; const h = year.heads[code]; let v = 0; for (const k of Object.keys(h)) if (Number(k) <= day) v += h[k]; if (v) out[g] = (out[g] || 0) + v; }
    return out;
  }
  const counted = (code, fy) => (leftOut(code, fy) ? null : "total");
  const placed = (code, fy) => (leftOut(code, fy) ? null : place(code).join("\u0001"));
  function dailyTotals(year) { const d = {}; for (const code of Object.keys(year.heads)) { if (leftOut(code, year.fy)) continue; const h = year.heads[code]; for (const k of Object.keys(h)) d[k] = (d[k] || 0) + h[k]; } return d; }

  async function basics() {                                          // rules and head names, read once per refresh
    const [rules, heads] = await Promise.all([
      all("revenue_classification_rules", "code_prefix,classification1,classification2,classification,action,is_active", (q) => q.order("code_prefix", { ascending: true })).catch(() => []),
      all("revenue_heads", "code,description", (q) => q.order("code", { ascending: true })).catch(() => []) ]);
    ruleList = rules.filter((r) => r.is_active !== false); headName = {}; for (const h of heads) headName[h.code] = h.description;
  }

  let token = 0, timer = null, last = null, tabled = false;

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
    const [targets, calendar] = await Promise.all([
      all("monthly_targets", "fiscal_month,revenue_head_id,target_amount", (q) => q.eq("fiscal_year", fy).order("id", { ascending: true })).catch(() => []),
      calendarOf(prev ? [fy, prev] : [fy]), basics() ]);
    if (!ruleList.length) throw new Error("the classification rules could not be read, and total revenue follows them");
    const tell = (y, n) => note && note(n);
    const now = await yearOf(fy, calendar, d.as_of, tell), before = prev ? await yearOf(prev, calendar, null, tell) : { heads: {}, rows: 0, lastDay: 0 };
    return { targets, rules: ruleList, calendar, now, before };
  }

  function work(d, g) {
    const fy = d.fiscal_year, prev = d.previous_fiscal_year, day = num(d.fiscal_day), month = num(d.fiscal_month);
    const cal = monthsOf(g.calendar.filter((r) => r.fiscal_year === fy)), calPrev = monthsOf(g.calendar.filter((r) => r.fiscal_year === prev));
    const loadedDays = Math.max(0, ...Object.values(cal).map((m) => m.last));
    const yearDays = Math.max(day, loadedDays >= 354 ? loadedDays : 365);      // a calendar that stops early must not shorten the year
    const priorDaily = dailyTotals(g.before), nowDaily = dailyTotals(g.now);

    // The share of a month's collection that had arrived by the same point of that month last year.
    const share = (m, dayOfYear) => {
      const c = cal[m]; if (!c) return 1;
      const length = c.last - c.first + 1, done = Math.min(Math.max(dayOfYear - c.first + 1, 0), length);
      if (done >= length) return 1;
      const p = calPrev[m]; let total = 0, part = 0;
      if (p) { const lengthP = p.last - p.first + 1, doneP = Math.round((done / length) * lengthP); for (let k = 0; k < lengthP; k++) { const v = priorDaily[p.first + k] || 0; total += v; if (k < doneP) part += v; } }
      return total > 0 ? part / total : done / length;
    };

    // Monthly targets for total revenue and for each heading, with the same placing as the collection.
    const byLabel = {}, totalByMonth = {}; let anyTarget = false;
    for (const t of g.targets) {
      const code = t.revenue_head_id == null ? null : String(t.revenue_head_id), amount = num(t.target_amount), m = num(t.fiscal_month);
      if (code && leftOut(code, fy)) continue;
      totalByMonth[m] = (totalByMonth[m] || 0) + amount; anyTarget = anyTarget || amount > 0;
      if (!code) continue;
      const where = place(code), name = headingName(where);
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

    const complete = loadedDays >= 354 && day >= loadedDays, priorDays = complete ? 400 : day;      // a finished year is set against the whole of the year before
    let ytd = 0, priorYtd = 0; for (let k = 1; k <= day; k++) ytd += nowDaily[k] || 0; for (let k = 1; k <= priorDays; k++) priorYtd += priorDaily[k] || 0;

    // Headings: the four main taxes, other tax revenue, each non-tax heading and other revenue. They add up to total revenue.
    const headingOf = (code) => (leftOut(code) ? null : headingName(place(code)));
    const now = sumBy(g.now, day, headingOf), before = sumBy(g.before, priorDays, headingOf);
    const order = ["VAT", "Income Tax", "Excise", "Customs duty", OTHER_TAX];
    const headings = Object.keys(now).map((name) => {
      const target = byLabel[name] ? toDate(byLabel[name], day) : null;
      return { name, actual: now[name] || 0, target, gap: target ? (now[name] || 0) - target : null, achievement: target ? pct(now[name] || 0, target) : null, growth: before[name] > 0 ? ((now[name] || 0) / before[name] - 1) * 100 : null };
    }).sort((x, y) => { const i = order.indexOf(x.name), j = order.indexOf(y.name); return (i < 0 ? 9 : i) - (j < 0 ? 9 : j) || (x.name === OTHER_NON) - (y.name === OTHER_NON) || y.actual - x.actual; });
    // Tax revenue and non-tax revenue as two groups, each the sum of its headings, so the total reads as the sum of two lines.
    const groupLine = (name, inGroup) => {
      const add = (o) => Object.keys(o).filter(inGroup).reduce((a, k) => a + (o[k] || 0), 0), actual = add(now), was = add(before);
      const labels = Object.keys(byLabel).filter(inGroup), target = labels.length ? labels.reduce((a, k) => a + toDate(byLabel[k], day), 0) : null;
      return { name, actual, target: target || null, gap: target ? actual - target : null, achievement: target ? pct(actual, target) : null, growth: was > 0 ? (actual / was - 1) * 100 : null };
    };
    const groups = { tax: groupLine(TAX, (k) => order.includes(k)), non: groupLine(NON, (k) => !order.includes(k) && k !== GRANTS), grants: groupLine(GRANTS, (k) => k === GRANTS) };
    for (const h of headings) h.group = order.includes(h.name) ? "tax" : h.name === GRANTS ? "grants" : "non";

    const week = []; for (let k = day; k > Math.max(0, day - 7); k--) week.push(nowDaily[k] || 0);
    const age = d.as_of ? Math.round((nepalToday() - Date.parse(d.as_of + "T00:00:00Z")) / 86400000) : null;
    const byHead = {}; for (const code of Object.keys(g.now.heads)) byHead[code] = Object.values(g.now.heads[code]).reduce((x, y) => x + y, 0);
    return { fy, prev, day, month, yearDays, ytd, priorYtd, growth: priorYtd > 0 ? (ytd / priorYtd - 1) * 100 : null, targetToDate, gap: targetToDate ? ytd - targetToDate : null,
      achievement: targetToDate ? pct(ytd, targetToDate) : null, loadedDays, annualTarget: anyTarget ? annualTarget : null, latest: nowDaily[day] || 0, sameDayPrior: priorDaily[day] ?? null,
      stale: age !== null && age > 3 && day < yearDays, weekAverage: week.length ? week.reduce((x, y) => x + y, 0) / week.length : null, path, headings, groups, age, asOf: d.as_of, nepali: d.nepali_date, complete, classified: num(d.ytd), byHead, rules: g.rules, year: g.now };
  }

  /* What the rest of the page asks for, so that its tables use the same total. */
  window.revenueTotals = {
    /** Rows for the five-year table: [{ fiscal_year, classification1, classification2, amount }] through the same fiscal day of each year. */
    async comparisonRows(list, day, note) {
      await basics(); if (!ruleList.length) return []; const calendar = await calendarOf(list); const out = [];
      const latest = typeof dash !== "undefined" && dash && dash.ready ? dash : null;
      for (const fy of list) {
        const year = await yearOf(fy, calendar, latest && latest.fiscal_year === fy ? latest.as_of : null, (y, n) => note && note(`Reading the records of ${y}… ${n.toLocaleString("en-US")} so far`));
        const sums = sumBy(year, day, placed);
        for (const key of Object.keys(sums)) { const [broad, specific] = key.split("\u0001"); out.push(broad === TAX || broad === GRANTS ? { fiscal_year: fy, classification2: broad, classification1: specific, amount: sums[key] } : { fiscal_year: fy, classification2: NON, classification1: nonTaxName(broad), detail: specific === broad ? "" : specific, amount: sums[key] }); }
      }
      return out;
    },
    /** The Nepali date of a fiscal day in a year whose calendar has been read, without the year: "20 Poush". */
    dayLabel(fy, day) { const cal = monthsOf(calendarRows.filter((r) => r.fiscal_year === fy)); return nepaliDay(fy, Object.keys(cal).map((m) => [Number(m), cal[m].first]), day, false); },
    /** Cumulative figures through a fiscal day, for the day window: total, the four main taxes, other tax revenue and non-tax revenue. */
    /** The daily window: one day's collection set against the same day last year, the month so far and the fiscal year so far. */
    dayHtml(fy, date, unit) {
      const now = years.get(fy), w = window.__brief; if (!now || !w || w.fy !== fy || !ruleList.length) return null;
      const cal = calendarRows.filter((r) => r.fiscal_year === fy), at = cal.find((r) => r.gregorian_date === date); if (!at) return null;
      const k = Number(at.fiscal_day), m = Number(at.fiscal_month), first = Math.min(...cal.filter((r) => Number(r.fiscal_month) === m).map((r) => Number(r.fiscal_day)));
      const before = years.get(w.prev) || { heads: {} };
      const div = unit === "kharba" ? 1e11 : 1e9, f = (v) => (v / div).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const span = (year, from, to) => { const by = { tax: {}, non: {}, grants: {} }; let total = 0;
        for (const code of Object.keys(year.heads)) { if (leftOut(code)) continue; const h = year.heads[code]; let v = 0; for (let d = from; d <= to; d++) v += h[d] || 0; if (!v) continue;
          const p = place(code), g = p[0] === TAX ? "tax" : p[0] === GRANTS ? "grants" : "non", name = headingName(p); by[g][name] = (by[g][name] || 0) + v; total += v; }
        return { by, total, of: (g) => Object.values(by[g]).reduce((x, y) => x + y, 0) }; };
      const D = span(now, k, k), Dp = span(before, k, k), M = span(now, first, k), Mp = span(before, first, k), Y = span(now, 1, k), Yp = span(before, 1, k);
      const grow = (x, y) => (y > 0 ? (x / y - 1) * 100 : null), pctCell = (g) => `<td class="${g === null ? "" : tone(g)}">${g === null ? "–" : signed(g, 1) + "%"}</td>`;
      const label = nepaliDay(fy, w.monthStarts, k) || at.nepali_date || date, monthName = FM[m - 1] || "Month", dayInMonth = k - first + 1;
      const when = new Date(date + "T00:00:00Z"), long = Number.isNaN(when.getTime()) ? date : when.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
      const sub = `${long} · fiscal year ${fy}`;
      if (k > w.day) return { title: label, sub, html: `<p class="day-note">The records stop at ${safe(nepaliDay(fy, w.monthStarts, w.day) || "an earlier day")}, so there is nothing for this day yet. On the same day last year Rs ${f(Dp.total)} ${safe(unit)} was collected.</p>` };
      const daily = dailyTotals(now), recent = []; for (let d = Math.max(1, k - 13); d <= k; d++) recent.push({ d, v: daily[d] || 0 });
      const week = recent.slice(-7), avg7 = week.reduce((a, x) => a + x.v, 0) / (week.length || 1), top = Math.max(1, ...recent.map((x) => x.v));
      const change = (g, text) => (g === null ? `<span>No figure for ${text}</span>` : `<span><b class="${tone(g)}">${g >= 0 ? "▲" : "▼"} ${signed(g, 1)}%</b> on ${text}</span>`);
      const tile = (name, value, note) => `<div><span>${name}</span><strong>${f(value)} <small>${safe(unit)}</small></strong>${note}</div>`;
      const tiles = tile(`Collected on ${safe(nepaliDay(fy, w.monthStarts, k, false) || label)}`, D.total, change(grow(D.total, Dp.total), `the same day last year (${f(Dp.total)})`))
        + tile(`${safe(monthName)} so far${dayInMonth > 1 ? `, days 1 to ${dayInMonth}` : ""}`, M.total, change(grow(M.total, Mp.total), `the same days last year (${f(Mp.total)})`))
        + tile("Fiscal year so far", Y.total, change(grow(Y.total, Yp.total), `the same day last year (${f(Yp.total)})`))
        + tile("Daily average, last 7 days", avg7, avg7 > 0 ? `<span>This day is <b class="${tone(D.total - avg7)}">${signed((D.total / avg7 - 1) * 100, 0)}%</b> against it</span>` : "<span></span>");
      const bars = recent.map((x) => `<i class="${x.d === k ? "on" : ""}" style="height:${Math.max(2, Math.round((x.v / top) * 100))}%" title="${safe(nepaliDay(fy, w.monthStarts, x.d, false))}: ${f(x.v)} ${unit}"></i>`).join("");
      const order = ["VAT", "Income Tax", "Excise", "Customs duty", OTHER_TAX];
      const row = (name, kind, pick) => { const d = pick(D), dp = pick(Dp), mo = pick(M), y = pick(Y), yp = pick(Yp); if (kind === "child" && !y && !yp) return "";
        return `<tr class="${kind}"><th scope="row">${safe(name)}</th><td>${f(d)}</td><td>${D.total > 0 ? ((d / D.total) * 100).toFixed(1) + "%" : "–"}</td><td>${f(dp)}</td>${pctCell(grow(d, dp))}<td>${f(mo)}</td><td>${f(y)}</td>${pctCell(grow(y, yp))}</tr>`; };
      const children = (g, names) => names.map((n) => row(n, "child", (S) => S.by[g][n] || 0)).join("");
      const nonNames = [...new Set([Y, Yp].flatMap((S) => Object.keys(S.by.non)))].sort((a, b) => (a === OTHER_NON) - (b === OTHER_NON) || (Y.by.non[b] || 0) - (Y.by.non[a] || 0));
      const hasGrants = Y.of("grants") || Yp.of("grants");
      const body = row("Total revenue", "total", (S) => S.total) + row(TAX, "group", (S) => S.of("tax")) + children("tax", order) + row(NON, "group", (S) => S.of("non")) + children("non", nonNames) + (hasGrants ? row(GRANTS, "group", (S) => S.of("grants")) : "");
      const heads = Object.keys(now.heads).filter((c) => !leftOut(c) && now.heads[c][k]).map((c) => ({ c, v: now.heads[c][k] })).sort((a, b) => b.v - a.v).slice(0, 8);
      const list = heads.map((x) => `<li><span><b>${safe(x.c)}</b> ${safe(headName[x.c] || "")}</span><em>${f(x.v)}<small>${D.total > 0 ? ((x.v / D.total) * 100).toFixed(1) + "%" : ""}</small></em></li>`).join("");
      const html = `<div class="day-tiles">${tiles}</div>
        <div class="day-recent"><div class="day-recent-head"><b>The last ${recent.length} days</b><span>${safe(nepaliDay(fy, w.monthStarts, recent[0].d, false))} to ${safe(nepaliDay(fy, w.monthStarts, k, false))}; the selected day is darker. Highest day ${f(top)} ${safe(unit)}.</span></div><div class="day-bars">${bars}</div></div>
        <div class="day-table"><table><caption>By revenue heading, Rs ${safe(unit)}</caption><thead><tr><th scope="col">Heading</th><th scope="col">On this day</th><th scope="col">Share of the day</th><th scope="col">Same day last year</th><th scope="col">Change</th><th scope="col">${safe(monthName)} so far</th><th scope="col">Fiscal year so far</th><th scope="col">On last year</th></tr></thead><tbody>${body}</tbody></table></div>
        ${list ? `<div class="day-heads"><b>Largest revenue heads on this day, Rs ${safe(unit)}</b><ol>${list}</ol></div>` : `<p class="day-note">No collection is recorded for this day.</p>`}
        <p class="day-note">Total revenue as the classification rules count it. Last year's figures are for the same fiscal day and the same days of ${safe(monthName)}; "On last year" compares the fiscal year so far with the same point last year.</p>`;
      return { html, title: label, sub };
    },
    day(fy, day) {
      const now = years.get(fy), w = window.__brief; if (!now || !w || w.fy !== fy || !ruleList.length) return null;
      const before = years.get(w.prev) || { heads: {} };
      const group = (code) => { if (leftOut(code)) return null; const p = place(code); return p[0] === TAX ? p[1] : p[0] === GRANTS ? GRANTS : NON; };
      const a = sumBy(now, day, group), b = sumBy(before, day, group), total = Object.values(a).reduce((x, y) => x + y, 0), was = Object.values(b).reduce((x, y) => x + y, 0);
      const growth = (x, y) => (y > 0 ? (x / y - 1) * 100 : null);
      return { total, growth: growth(total, was), rows: ["VAT", "Income Tax", "Customs duty", "Excise", OTHER_TAX, NON].concat(a[GRANTS] || b[GRANTS] ? [GRANTS] : []).map((name) => ({ name, amount: a[name] || 0, growth: growth(a[name] || 0, b[name] || 0) })) };
    },
  };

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
    if (w.loadedDays < 354) out.push(["warn", `The fiscal calendar for ${w.fy} is loaded only to ${nepaliDay(w.fy, w.monthStarts, w.loadedDays) || "part of the year"}; later months cannot be placed until it is completed.`]);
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
    if (here) g += `<circle cx="${here.x.toFixed(1)}" cy="${here.y.toFixed(1)}" r="5" fill="${BLUE}" stroke="#ffffff" stroke-width="2"/>`;
    ends.sort((a, b) => a.y - b.y); let floor = -99;                 // keep the end labels from sitting on each other
    for (const e of ends) { if (e.legend) continue; const ly = Math.max(e.y, floor + 30); floor = ly; const lx = e.now && e.x < W - R - 150 ? e.x - 6 : W - R + 8, anchor = e.now && e.x < W - R - 150 ? "end" : "start"; if (anchor === "end") { g += `<text x="${lx.toFixed(1)}" y="${(e.y - 26).toFixed(1)}" text-anchor="end" fill="${INK}" font-size="12" font-weight="600"><tspan fill="${e.color}">■ </tspan>${safe(e.name)}</text><text x="${lx.toFixed(1)}" y="${(e.y - 11).toFixed(1)}" text-anchor="end" fill="${MUTED}" font-size="12">Rs ${bn(e.value)} bn</text>`; floor -= 30; continue; }
      g += `<text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" fill="${INK}" font-size="12" font-weight="600"><tspan fill="${e.color}">■ </tspan>${safe(e.name)}</text><text x="${lx.toFixed(1)}" y="${(ly + 13).toFixed(1)}" fill="${MUTED}" font-size="12">Rs ${bn(e.value)} bn</text>`; }
    const legend = small ? `<div class="brief-legend">${ends.slice().reverse().map((e) => `<span><i style="background:${e.color}"></i>${safe(e.name)} <b>Rs ${bn(e.value)} bn</b></span>`).join("")}</div>` : "";
    return `${legend}<svg data-l="${L}" data-r="${R}" data-w="${W}" data-days="${days}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative total revenue through the fiscal year: ${safe(w.fy)}, ${safe(w.prev || "last year")} and the target path">${g}<rect class="brief-hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/><g class="brief-cross" visibility="hidden"><line y1="${T}" y2="${H - B}" stroke="${INK}" stroke-width="1"/></g></svg><div class="brief-tip" hidden></div>`;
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
      tip.hidden = false; tip.innerHTML = `<b>${safe(nepaliDay(w.fy, w.monthStarts, d) || "Day " + d)}</b>` + rows.map((x) => `<span><i style="background:${x[2]}"></i>${safe(x[0])}<em>Rs ${bn(x[1])} bn</em></span>`).join("");
      const b = box.getBoundingClientRect(); tip.style.left = Math.min(Math.max(ev.clientX - b.left + 14, 0), b.width - 200) + "px"; tip.style.top = Math.max(ev.clientY - b.top - 20, 0) + "px";
    };
    const leave = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
    hit.addEventListener("pointermove", move); hit.addEventListener("pointerleave", leave);
  }

  function table(w) {
    const scale = 130, bar = (a) => (a === null ? `<span class="brief-none">no target</span>` : `<span class="brief-bar" title="${a.toFixed(1)}% of the target to date"><i class="${a >= 100 ? "gain" : a >= 90 ? "near" : "loss"}" style="width:${Math.min(a, scale) / scale * 100}%"></i><u style="left:${100 / scale * 100}%"></u></span><b>${a > 999 ? "over 999" : a.toFixed(0)}%</b>`);
    const row = (h, kind) => `<tr${kind ? ` class="brief-${kind === true ? "total" : kind}"` : ""}><th scope="row">${safe(h.name)}</th><td>${bn(h.actual)}</td><td>${h.target === null ? "" : bn(h.target)}</td><td class="brief-ach">${bar(h.achievement)}</td><td class="${h.gap === null ? "" : tone(h.gap)}">${h.gap === null ? "" : signed(h.gap / 1e9)}</td><td class="${h.growth === null ? "" : tone(h.growth)}">${h.growth === null ? "" : (h.growth > 0 ? "▲ " : h.growth < 0 ? "▼ " : "") + (h.growth > 999 ? "over +999" : signed(h.growth)) + "%"}</td></tr>`;
    return `<table><caption>By revenue heading, Rs billion, to ${safe(bsDate(w.nepali))}</caption><thead><tr><th scope="col">Heading</th><th scope="col">Collected</th><th scope="col">Target to date</th><th scope="col">Achieved</th><th scope="col">Ahead or behind</th><th scope="col">On last year</th></tr></thead><tbody>${row({ name: "Total revenue", actual: w.ytd, target: w.targetToDate, achievement: w.achievement, gap: w.gap, growth: w.growth }, true)}${row(w.groups.tax, "group")}${w.headings.filter((h) => h.group === "tax").map((h) => row(h, "child")).join("")}${row(w.groups.non, "group")}${w.headings.filter((h) => h.group === "non").slice(0, 10).map((h) => row(h, "child")).join("")}${w.groups.grants.actual || w.groups.grants.target ? row(w.groups.grants, "group") : ""}</tbody></table>`;
  }

  function draw(w) {
    const box = $("ministerBrief"); if (!box) return;
    const share = w.annualTarget ? pct(w.ytd, w.annualTarget) : null, expected = w.annualTarget && w.targetToDate ? pct(w.targetToDate, w.annualTarget) : null;
    const card = (labelText, value, foot, cls) => `<div class="brief-kpi ${cls || ""}"><span>${labelText}</span><strong>${value}</strong><small>${foot}</small></div>`;
    const notes = attention(w);
    box.innerHTML = `
      <p class="brief-line">${sentence(w)}</p>
      <p class="brief-meta">Data to ${safe(bsDate(w.nepali))} (${safe(longDate(w.asOf))}), fiscal year ${safe(w.fy)}.${w.stale ? ` <b class="warn">${w.age} days old.</b>` : ""}</p>
      <div class="brief-kpis">
        ${card("Total revenue this fiscal year", `Rs ${bn(w.ytd)} bn`, share === null ? "No annual target set" : `<span class="brief-progress"><i style="width:${Math.min(share, 100)}%"></i>${expected === null ? "" : `<u style="left:${Math.min(expected, 100)}%" title="Expected by today"></u>`}</span>${share.toFixed(1)}% of the annual target of Rs ${bn(w.annualTarget, 0)} bn`)}
        ${card("Against target to date", w.gap === null ? "Not set" : `<span class="${tone(w.gap)}">${signed(w.gap / 1e9)} bn</span>`, w.gap === null ? "Set monthly targets to see this" : `${w.achievement.toFixed(1)}% of Rs ${bn(w.targetToDate)} bn expected by now`)}
        ${card("Against last year", w.growth === null ? "No data" : `<span class="${tone(w.growth)}">${w.growth > 0 ? "▲" : w.growth < 0 ? "▼" : ""} ${signed(w.growth)}%</span>`, w.growth === null ? "No collection on record a year earlier" : `Rs ${bn(w.priorYtd)} bn ${w.complete ? "in the whole of" : "by the same day of"} ${safe(w.prev)}`)}
        ${card("Latest day", `Rs ${bn(w.latest, 2)} bn`, `${safe(longDate(w.asOf))}${w.sameDayPrior ? `; Rs ${bn(w.sameDayPrior, 2)} bn on the same day last year` : ""}${w.weekAverage ? `; 7-day average Rs ${bn(w.weekAverage, 2)} bn` : ""}`)}
      </div>
      <div class="brief-grid">
        <figure class="brief-chart"><figcaption><b>Total revenue through the fiscal year, to the end of Asar</b><span>Cumulative, Rs billion.${w.targetToDate === null ? "" : " The target path follows last year's daily pattern within each month."}</span></figcaption><div class="brief-plot"></div></figure>
        <div class="brief-attn"><h3>Needs attention</h3>${notes.length ? `<ul>${notes.map(([c, t]) => `<li class="${c}">${safe(t)}</li>`).join("")}</ul>` : `<p>Nothing needs attention: collection is on or ahead of target and above last year under every heading.</p>`}</div>
      </div>
      <div class="brief-table">${table(w)}</div>
      ${isAdmin() ? `<div class="brief-check" id="briefCheck"><div class="brief-check-head"><div><b>How the total is made up</b><span>Total revenue counts every head the classification rules do not omit. Use this to reconcile it with a published figure. Only administrators see these tools; other users see the day-by-day table of the days you have matched.</span></div><button type="button" class="btn secondary" id="briefCheckRun">Show what is counted and what is left out</button></div>
        <div class="brief-match"><label for="briefMatchText"><b>Match with the FCGO daily status</b><span>On the Daily Receipts &amp; Payments Status page, select the table for one or more days (with the line that begins "As of"), copy it and paste it here.</span></label><textarea id="briefMatchText" rows="4" spellcheck="false" placeholder="As of 2083-09-16 (2026-12-31) …"></textarea><button type="button" class="btn secondary" id="briefMatchRun">Match the records</button><p class="brief-method" id="briefMatchSaved" hidden></p><div id="briefMatchOut"></div></div>
        <div id="briefCheckOut"></div></div>` : `<div class="brief-matched" id="briefMatched" hidden></div>`}
      <p class="brief-method">Target to date counts completed months in full and the month in progress by the share of that month's collection that had arrived by the same point last year. Total revenue is every head the classification rules count, so a rule changed on the Classification rules page changes this brief and every other page together; the headings follow the classification rules. Source: daily collection records in the Revenue Intelligence database.</p>`;
    plot(w);
    const run = $("briefCheckRun"); if (run) run.addEventListener("click", () => reconcile(w));
    const match = $("briefMatchRun"); if (match) match.addEventListener("click", async () => { const out = $("briefMatchOut"), note = $("briefMatchSaved"), now = window.__brief || w;
      try { const rows = parseStatus($("briefMatchText").value); out.innerHTML = matchStatus(now, $("briefMatchText").value);
        const inYear = rows.filter((r) => calendarRows.some((c) => c.fiscal_year === now.fy && c.gregorian_date === r.ad));
        if (inYear.length && note) { const failed = await saveStatus(inYear); note.hidden = false; note.className = "brief-method" + (failed ? " warn" : "");
          note.textContent = failed ? `The match is shown here, but it could not be saved for other users: ${failed}` : `Saved. Other users now see the comparison of total, tax and non-tax revenue up to the last matched day, and nothing else from this box.`; }
      } catch (e) { out.innerHTML = `<p class="brief-wait">The match could not be completed: ${safe(e && e.message ? e.message : e)}.</p>`; } });
    // What has been matched before: the comparison and the day-by-day table for an administrator, the comparison alone for everyone else.
    savedStatus(w.fy).then((rows) => { if (!rows.length || window.__brief !== w) return; const recent = rows.slice(-31);
      try { if (isAdmin()) { const out = $("briefMatchOut"); if (out && !out.innerHTML) out.innerHTML = matchRows(w, recent, false); }
        else { const box = $("briefMatched"); if (box) { box.innerHTML = matchRows(w, recent, true); box.hidden = false; } } } catch (e) { /* the brief stands without it */ } });
  }

  /* ---- Match with the Financial Comptroller General Office's "Daily Receipts & Payments Status".
     The text copied from that page (one day or many) is read, each day is set against the records here, and the
     difference is traced: how much was there before the first pasted day, how much arose in the pasted days, whether
     the dates are shifted by a day, which days have no or few records, and which revenue heads move with the gap. */
  function parseStatus(text) {
    const marks = [], re = /s of\s+(\d{4}-\d{2}-\d{2})\s*\((\d{4}-\d{2}-\d{2})\)/g; let m;
    while ((m = re.exec(text))) marks.push({ bs: m[1], ad: m[2], at: m.index });
    const out = [];
    marks.forEach((k, i) => {
      const block = text.slice(k.at, i + 1 < marks.length ? marks[i + 1].at : text.length);
      const pick = (label) => { const j = block.search(label); if (j < 0) return null; const line = block.slice(j).split(/\n/)[0].replace(label, " ");
        const nums = (line.match(/-?\d[\d,]*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, ""))); return nums.length >= 4 ? { before: nums[1] * 1e5, today: nums[2] * 1e5, upto: nums[3] * 1e5 } : null; };
      const row = { bs: k.bs, ad: k.ad, tax: pick(/a\)\s*Tax Revenue/), non: pick(/b\)\s*Non Tax Revenue/), grants: pick(/2\.\s*Grants/), other: pick(/3\.\s*Other Receipts/) };
      if (row.tax && row.non && !out.some((x) => x.ad === row.ad)) out.push(row);
    });
    return out.sort((a, b) => a.ad.localeCompare(b.ad));
  }

  function matchStatus(w, text) {
    const rows = parseStatus(text); if (!rows.length) return `<p class="brief-wait">No daily status could be read from the pasted text. Copy the table from the page, including the line that begins "As of".</p>`;
    return matchRows(w, rows, false);
  }

  /* The office's figures an administrator has matched are kept in the database (fcgo_daily_status), so that other
     users see the day-by-day table without the tools around it. Only administrators can write there. */
  const isAdmin = () => { try { return typeof role !== "undefined" && role === "admin"; } catch (e) { return false; } };
  async function savedStatus(fy) {
    const dates = calendarRows.filter((r) => r.fiscal_year === fy).map((r) => r.gregorian_date).sort(); if (!dates.length) return [];
    try {
      const { data, error } = await db.from("fcgo_daily_status").select("status_date,bs_date,tax_before,tax_today,tax_upto,non_before,non_today,non_upto,grants_upto,other_upto").gte("status_date", dates[0]).lte("status_date", dates[dates.length - 1]).order("status_date", { ascending: true });
      if (error) return [];
      return (data || []).map((r) => ({ bs: r.bs_date || "", ad: r.status_date, tax: { before: num(r.tax_before), today: num(r.tax_today), upto: num(r.tax_upto) }, non: { before: num(r.non_before), today: num(r.non_today), upto: num(r.non_upto) },
        grants: r.grants_upto == null ? null : { upto: num(r.grants_upto) }, other: r.other_upto == null ? null : { upto: num(r.other_upto) } }));
    } catch (e) { return []; }
  }
  async function saveStatus(rows) {
    try {
      const { error } = await db.from("fcgo_daily_status").upsert(rows.map((r) => ({ status_date: r.ad, bs_date: r.bs, tax_before: r.tax.before, tax_today: r.tax.today, tax_upto: r.tax.upto, non_before: r.non.before, non_today: r.non.today, non_upto: r.non.upto,
        grants_upto: r.grants ? r.grants.upto : null, other_upto: r.other ? r.other.upto : null, saved_at: new Date().toISOString() })), { onConflict: "status_date" });
      return error ? error.message : "";
    } catch (e) { return e && e.message ? e.message : String(e); }
  }

  function matchRows(w, rows, tableOnly) {
    const dayOf = {}; for (const r of calendarRows) if (r.fiscal_year === w.fy) dayOf[r.gregorian_date] = r.fiscal_day;
    const heads = (w.year && w.year.heads) || {}, last = Math.max(0, ...Object.values(dayOf));
    const zero = () => new Float64Array(last + 3), S = { tax: zero(), non: zero(), count: zero() }, per = {};
    for (const code of Object.keys(heads)) { const h = heads[code], why = leftOut(code, w.fy), line = (per[code] = zero());
      for (const k of Object.keys(h)) { const d = Number(k); if (d > last) continue; line[d] = h[k]; S.count[d]++; if (!why) S[place(code)[0] === TAX ? "tax" : "non"][d] += h[k]; } }
    const cum = (series, d) => { let v = 0; for (let k = 1; k <= d; k++) v += series[k]; return v; };
    const days = rows.map((r) => Object.assign({ k: dayOf[r.ad] || 0 }, r)).filter((r) => r.k);
    if (!days.length) return `<p class="brief-wait">The pasted dates (${safe(rows[0].ad)} to ${safe(rows[rows.length - 1].ad)}) are not in fiscal year ${safe(w.fy)}. Choose their fiscal year at the top of the page and match again.</p>`;
    const first = days[0], end = days[days.length - 1];
    const here = (k) => S.tax[k] + S.non[k], there = (r) => r.tax.today + r.non.today;
    const typical = (() => { const c = []; for (let k = Math.max(1, first.k - 60); k < first.k; k++) if (S.count[k] > 0) c.push(S.count[k]); c.sort((a, b) => a - b); return c.length ? c[Math.floor(c.length / 2)] : 0; })();

    const cell = (v, d = 2) => (v / 1e9).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const diff = (v) => `<td class="${Math.abs(v) < 5e6 ? "" : v > 0 ? "gain" : "loss"}">${signed(v / 1e9, 2)}</td>`;
    const body = days.map((r) => { const flag = S.count[r.k] === 0 || (typical && S.count[r.k] < typical * 0.5 && there(r) > 5e8);
      return `<tr${flag ? ' class="brief-flag"' : ""}><th scope="row">${safe(nepaliDay(w.fy, w.monthStarts, r.k) || r.bs)}<small> ${safe(r.ad)}</small></th><td>${S.count[r.k]}</td><td>${cell(r.tax.today)}</td><td>${cell(S.tax[r.k])}</td>${diff(S.tax[r.k] - r.tax.today)}<td>${cell(r.non.today)}</td><td>${cell(S.non[r.k])}</td>${diff(S.non[r.k] - r.non.today)}<td>${cell(r.tax.upto + r.non.upto)}</td><td>${cell(cum(S.tax, r.k) + cum(S.non, r.k))}</td>${diff(cum(S.tax, r.k) + cum(S.non, r.k) - r.tax.upto - r.non.upto)}</tr>`; }).join("");

    const dayTable = `<div class="brief-table brief-wide"><table><caption>Day by day, Rs billion</caption><thead><tr><th scope="col">Date</th><th scope="col">Heads with records</th><th scope="col">Tax: office</th><th scope="col">Tax: here</th><th scope="col">Difference</th><th scope="col">Non-tax: office</th><th scope="col">Non-tax: here</th><th scope="col">Difference</th><th scope="col">Cumulative: office</th><th scope="col">Cumulative: here</th><th scope="col">Difference</th></tr></thead><tbody>${body}</tbody></table></div>`;
    // Total, tax and non-tax to the last matched day: the office's figure, the dashboard's, and the difference.
    const line = (name, office, mine, total) => { const gap = mine - office, share = office ? (gap / office) * 100 : 0, within = Math.abs(share) < 0.5;
      return `<tr${total ? ' class="brief-total"' : ""}><th scope="row">${name}</th><td>${cell(office)}</td><td>${cell(mine)}</td><td class="${Math.abs(gap) < 5e6 ? "" : gap > 0 ? "gain" : "loss"}">${signed(gap / 1e9, 2)}</td><td>${signed(share, 2)}%</td><td class="${total ? (within ? "gain" : "loss") : ""}">${total ? (within ? "Within 0.5%" : "Outside 0.5%") : ""}</td></tr>`; };
    const taxHere = cum(S.tax, end.k), nonHere = cum(S.non, end.k);
    const compare = `<div class="brief-table brief-compare"><table><caption>To ${safe(nepaliDay(w.fy, w.monthStarts, end.k))}, Rs billion</caption><thead><tr><th scope="col"></th><th scope="col">Office</th><th scope="col">Dashboard</th><th scope="col">Difference</th><th scope="col">Difference, %</th><th scope="col"></th></tr></thead><tbody>${line("Total revenue", end.tax.upto + end.non.upto, taxHere + nonHere, true)}${line("Tax revenue", end.tax.upto, taxHere)}${line("Non-tax revenue", end.non.upto, nonHere)}</tbody></table></div>`;
    // Other users see the comparison alone; an administrator also gets the day-by-day table.
    return tableOnly ? compare : `${compare}
      ${dayTable}`;
  }

  /** Every record of the fiscal year, added up by revenue head and set against the rules: what the total counts and what it leaves out. */
  async function reconcile(w) {
    const out = $("briefCheckOut"), run = $("briefCheckRun"); if (!out || !run) return;
    let total = 0, counted = 0, left = 0; const omitted = [], groups = {};
    for (const [code, amount] of Object.entries(w.byHead)) {
      total += amount; const why = leftOut(code, w.fy);
      if (why) { left += amount; omitted.push([code, amount, why]); continue; }
      counted += amount; const where = place(code), g = where[0] === TAX ? where[1] : nonTaxName(where[0]);
      groups[g] = (groups[g] || 0) + amount;
    }
    // Day by day and month by month, to set against the Financial Comptroller General Office's daily status.
    const heads = (w.year && w.year.heads) || {};
    const slice = (from, to) => { const o = { n: 0, tax: 0, pool: 0, non: 0, recd: 0 };
      for (const code of Object.keys(heads)) { let v = 0, any = false; const h = heads[code]; for (let k = from; k <= to; k++) if (h[k]) { v += h[k]; any = true; } if (!any) continue; o.n++;
        const why = leftOut(code, w.fy); if (why === "received through sharing") o.recd += v; if (why) continue; if (/^333[13]/.test(code)) o.pool += v; if (place(code)[0] === TAX) o.tax += v; else o.non += v; }
      return o; };
    const line = (name, o, flag) => `<tr${flag ? ' class="brief-flag"' : ""}><th scope="row">${safe(name)}</th><td>${o.n}</td><td>${bn(o.tax + o.non, 2)}</td><td>${bn(o.tax, 2)}</td><td>${bn(o.pool, 2)}</td><td>${bn(o.non, 2)}</td><td>${bn(o.recd, 2)}</td></tr>`;
    const head7 = `<thead><tr><th scope="col">Period</th><th scope="col">Heads with records</th><th scope="col">Total revenue</th><th scope="col">Tax revenue</th><th scope="col">of which shared VAT and excise pools</th><th scope="col">Non-tax revenue</th><th scope="col">Received through sharing (not counted)</th></tr></thead>`;
    let daily = "", odd = 0; for (let k = w.day; k > Math.max(0, w.day - 15); k--) { const o = slice(k, k), flag = o.n > 0 && o.pool === 0 && o.recd > 0; if (flag) odd++; daily += line(nepaliDay(w.fy, w.monthStarts, k) || "Day " + k, o, flag); }
    let monthly = ""; const sofar = { n: 0, tax: 0, pool: 0, non: 0, recd: 0 };
    const starts = (w.monthStarts || []).slice().sort((a, b) => a[1] - b[1]);
    starts.forEach((m, i) => { if (m[1] > w.day) return; const to = Math.min(w.day, i + 1 < starts.length ? starts[i + 1][1] - 1 : w.yearDays), o = slice(m[1], to); for (const key of ["tax", "pool", "non", "recd"]) sofar[key] += o[key]; sofar.n = o.n; monthly += line(`To the end of ${FM[m[0] - 1]}${to === w.day && to < (i + 1 < starts.length ? starts[i + 1][1] - 1 : w.yearDays) ? " (so far)" : ""}`, Object.assign({}, sofar)); });
    const rows = omitted.sort((a, b) => b[1] - a[1]).slice(0, 80).map(([code, amount, why]) => `<tr><th scope="row">${safe(code)}</th><td class="brief-name">${safe(headName[code] || "")}</td><td class="brief-name">${safe(why)}</td><td>${bn(amount, 2)}</td></tr>`).join("");
    out.innerHTML = `
      <div class="brief-check-sum"><div><span>All records in ${safe(w.fy)}</span><strong>Rs ${bn(total)} bn</strong></div><div><span>Counted as total revenue</span><strong>Rs ${bn(counted)} bn</strong></div><div><span>Not counted</span><strong>Rs ${bn(left)} bn</strong></div><div><span>Total on the analysis pages</span><strong>Rs ${bn(w.classified)} bn</strong></div></div>
      <div class="brief-check-cols">
        <div class="brief-table"><table><caption>Not counted as total revenue (${omitted.length} heads), Rs billion</caption><thead><tr><th scope="col">Code</th><th scope="col">Revenue head</th><th scope="col">Why</th><th scope="col">Amount</th></tr></thead><tbody>${rows || `<tr><td colspan="4">Every head is counted.</td></tr>`}</tbody></table></div>
        <div class="brief-table"><table><caption>Counted as total revenue, Rs billion</caption><thead><tr><th scope="col">Heading</th><th scope="col">Amount</th></tr></thead><tbody>${Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([g, v]) => `<tr><th scope="row">${safe(g)}</th><td>${bn(v, 2)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <div class="brief-table brief-wide"><table><caption>The last 15 days, Rs billion: compare "Total revenue" with the "Today" column of the daily status for the same date</caption>${head7}<tbody>${daily}</tbody></table></div>
      ${odd ? `<p class="brief-method warn"><b>${odd} of these days have "received through sharing" records but no shared-pool VAT or excise records.</b> On those days VAT and excise collection is missing from total revenue: the import for those dates probably used a different set of revenue codes.</p>` : ""}
      <div class="brief-table brief-wide"><table><caption>Cumulative to each month end, Rs billion: compare with the "Up to Today" column on the month's last day</caption>${head7}<tbody>${monthly}</tbody></table></div>
      <p class="brief-method${Math.abs(w.classified - counted) > 1e6 ? " warn" : ""}">${Math.abs(w.classified - counted) > 1e6 ? `<b>The analysis pages show Rs ${bn(w.classified)} billion, not Rs ${bn(counted)} billion.</b> Both follow the classification rules, so press Refresh; if the difference stays, two rules overlap (a rule for a longer code under a parent rule that says the opposite).` : "The five-year comparison, the day window and the analysis pages use this same total: all of them follow the classification rules."} To change what is counted, change the rule for that head on the Classification rules page.</p>`;
  }

  function plot(w) { const holder = document.querySelector("#ministerBrief .brief-plot"); if (!holder) return; holder.innerHTML = chart(w, holder); hover(holder, w); }

  async function render() {
    const box = $("ministerBrief"); if (!box || typeof dash === "undefined" || !dash || !dash.ready) return;
    const mine = ++token, d = dash;
    if (last !== d.fiscal_year + "|" + d.as_of) {
      let was = ""; try { was = localStorage.getItem("ri-brief|" + (isAdmin() ? "a|" : "u|") + d.fiscal_year + "|" + d.as_of) || ""; } catch (e) { /* nothing kept */ }
      box.innerHTML = was || `<p class="brief-wait">Working out the brief for ${safe(d.fiscal_year)}…</p>`;
    }
    try {
      const g = await gather(d, (n) => { const waitLine = box.querySelector(".brief-wait"); if (waitLine && mine === token) waitLine.textContent = `Working out the brief for ${d.fiscal_year}… ${n.toLocaleString("en-US")} records read`; }); if (mine !== token) return;
      const w = work(d, g);
      const cal = monthsOf(g.calendar.filter((r) => r.fiscal_year === d.fiscal_year)); w.monthStarts = Object.keys(cal).map((m) => [Number(m), cal[m].first]).sort((a, b) => a[1] - b[1]);
      window.__brief = w; draw(w); last = d.fiscal_year + "|" + d.as_of;
      try { const copy = box.cloneNode(true), out = copy.querySelector("#briefCheckOut"), mo = copy.querySelector("#briefMatchOut"), ms = copy.querySelector("#briefMatchSaved"); if (out) out.innerHTML = ""; if (mo) mo.innerHTML = ""; if (ms) ms.hidden = true; localStorage.setItem("ri-brief|" + (isAdmin() ? "a|" : "u|") + last, copy.innerHTML); } catch (e) { /* not kept */ }
      if (!tabled && typeof refreshExecutiveComparison === "function") { tabled = true; refreshExecutiveComparison(); }   // the page may have drawn its table before this file loaded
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
    for (const id of ["refreshBtn", "logout"]) { const b = $(id); if (b) b.addEventListener("click", () => { forget(); last = null; }, true); }   // Refresh and Sign out drop the kept records
    let wide = 0; window.addEventListener("resize", () => { clearTimeout(wide); wide = setTimeout(() => { if (window.__brief) plot(window.__brief); }, 150); });
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
