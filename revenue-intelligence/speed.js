/* Speed. Every read from the database is kept in this browser, so a page that has been opened once opens again
   without waiting for the network: the figures come from the kept answers, and a small check in the background
   asks the database whether anything has changed.

   - Kept: GET and HEAD requests to the tables, and calls to functions whose name begins get_.
   - Never kept: sign-in, access codes, audit entries, and anything that writes.
   - Fresh: a fingerprint of the data (row counts, the newest record, the newest change to targets, rules and heads)
     is read at most once a minute. When it differs from the kept one, every kept answer is dropped, the open page
     is drawn again from the database, and the requests it used before are fetched again in the background.
   - A write made from this browser drops the kept answers at once.
   - Sign out and Refresh clear everything kept here.

   Loaded in the page head, before the application starts. It changes no data. */
(function () {
  "use strict";
  const REST = ".supabase.co/rest/v1/", native = window.fetch.bind(window);
  const QUIET = /\/rest\/v1\/(audit_logs|viewer_access|upload_history)\b|\/rpc\/(validate_|list_|redeem_|create_viewer|revoke_)/;
  const PROFILE = /\/rest\/v1\/profiles\b/, BRIEFLY = 5 * 60 * 1000;      // the signed-in person's own role: kept for five minutes; the database still enforces it
  const MAXAGE = 12 * 3600 * 1000, LIMIT = 1500000, CHECK = 60000;
  let version = "", checkedAt = 0, checking = null, auth = null, base = "", waiting = [];
  try { version = localStorage.getItem("ri-speed-version") || ""; } catch (e) { /* private mode */ }
  const mem = new Map(), flying = new Map();

  const open = () => new Promise((done) => { try { const r = indexedDB.open("revenue-intelligence-speed", 1); r.onupgradeneeded = () => r.result.createObjectStore("answers"); r.onsuccess = () => done(r.result); r.onerror = () => done(null); } catch (e) { done(null); } });
  let store = null; const handle = () => store || (store = open());
  const get = async (key) => { const d = await handle(); if (!d) return null; return new Promise((done) => { const q = d.transaction("answers").objectStore("answers").get(key); q.onsuccess = () => done(q.result || null); q.onerror = () => done(null); }); };
  const put = async (key, value) => { const d = await handle(); if (d) try { d.transaction("answers", "readwrite").objectStore("answers").put(value, key); } catch (e) { /* kept in memory only */ } };
  const everything = async () => { const d = await handle(); if (!d) return []; return new Promise((done) => { const q = d.transaction("answers").objectStore("answers").getAll(); q.onsuccess = () => done(q.result || []); q.onerror = () => done([]); }); };
  const wipe = async () => { mem.clear(); const d = await handle(); if (d) try { d.transaction("answers", "readwrite").objectStore("answers").clear(); } catch (e) { /* nothing kept */ } };

  const who = (token) => { try { return JSON.parse(atob(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub || ""; } catch (e) { return ""; } };
  const plain = (headers) => { const out = {}; try { new Headers(headers || {}).forEach((v, k) => { out[k.toLowerCase()] = v; }); } catch (e) { /* none */ } return out; };
  const respond = (hit) => new Response(hit.s === 204 || hit.m === "HEAD" ? null : hit.b, { status: hit.s, statusText: "OK", headers: hit.h });

  /** A cheap fingerprint of everything the figures depend on. */
  async function fingerprint() {
    if (!auth || !base) return "";
    const ask = (path, head) => native(base + path, { method: head ? "HEAD" : "GET", headers: Object.assign({}, auth, head ? { prefer: "count=exact", range: "0-0" } : {}) });
    const count = async (table) => { const r = await ask(table + "?select=*", true); if (!r.ok) throw new Error("count"); return (r.headers.get("content-range") || "").split("/")[1] || "?"; };
    const newest = async (path) => { const r = await ask(path, false); if (!r.ok) throw new Error("newest"); const rows = await r.json(); return rows[0] ? Object.values(rows[0]).join("~") : "-"; };
    const parts = await Promise.all([count("revenue_daily"), newest("revenue_daily?select=id,collection_date&order=id.desc&limit=1"), count("monthly_targets"), newest("monthly_targets?select=updated_at&order=updated_at.desc.nullslast&limit=1"),
      count("revenue_classification_rules"), newest("revenue_classification_rules?select=updated_at&order=updated_at.desc.nullslast&limit=1"), newest("annual_targets?select=updated_at&order=updated_at.desc.nullslast&limit=1"), count("fiscal_calendar"), newest("revenue_heads?select=updated_at&order=updated_at.desc.nullslast&limit=1")]);
    return parts.join("|");
  }

  function check() {
    if (checking || !auth) return checking;
    checking = fingerprint().then(async (now) => {
      checkedAt = Date.now(); checking = null; if (!now) return;
      if (!version) { version = now; try { localStorage.setItem("ri-speed-version", now); } catch (e) { /* not kept */ } file(); return; }
      if (now === version) return;
      const before = (await everything()).filter((x) => x.q && !/\/(revenue_daily|profiles)\?/.test(x.q.url)).map((x) => x.q);   // what the pages asked for, to fetch again quietly
      version = now; try { localStorage.setItem("ri-speed-version", now); } catch (e) { /* not kept */ }
      await wipe();
      try { window.dispatchEvent(new CustomEvent("revenue-data-changed")); if (typeof window.refreshDashboard === "function") window.refreshDashboard(); } catch (e) { /* the page draws on its next request */ }
      warm(before);
    }).catch(() => { checkedAt = Date.now(); checking = null; });
    return checking;
  }

  /** Fetch again, two at a time and after the page has had its turn, what was kept before the data changed. */
  function warm(list) {
    const todo = list.slice(0, 120); let active = 0;
    const next = () => { if (!todo.length || !auth) return; if (active >= 2) return; const q = todo.shift(); active++;
      window.fetch(q.url, { method: q.method, headers: Object.assign({}, q.headers, auth), body: q.body }).catch(() => {}).finally(() => { active--; next(); }); next(); };
    setTimeout(next, 2500);
  }

  function dropAll(reason) { version = ""; checkedAt = 0; waiting = []; try { localStorage.removeItem("ri-speed-version"); for (const k of Object.keys(localStorage)) if (k.indexOf("ri-brief|") === 0) localStorage.removeItem(k); } catch (e) { /* nothing kept */ } return wipe().then(() => { if (reason !== "signout") check(); }); }

  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : "";
    if (!url || url.indexOf(REST) < 0 || QUIET.test(url)) return native(input, init);
    const method = String((init && init.method) || "GET").toUpperCase(), headers = plain(init && init.headers);
    const read = method === "GET" || method === "HEAD" || (method === "POST" && /\/rpc\/get_/.test(url));
    if (!read) { const p = native(input, init); if (!PROFILE.test(url)) p.then((r) => { if (r.ok) dropAll("write"); }).catch(() => {}); return p; }
    const age = PROFILE.test(url) ? BRIEFLY : MAXAGE;
    if (!headers.authorization) return native(input, init);
    base = url.slice(0, url.indexOf(REST) + REST.length); auth = { apikey: headers.apikey || "", authorization: headers.authorization };
    if (Date.now() - checkedAt > CHECK) check();
    const body = init && typeof init.body === "string" ? init.body : "";
    const tail = [who(headers.authorization.slice(7)), method, url, body, headers.range || "", headers.prefer || "", headers.accept || "", headers["accept-profile"] || ""].join("\n");
    const key = () => version + "\n" + tail;
    const fetchIt = () => {
      const k = key(); if (flying.has(k)) return flying.get(k).then((r) => r.clone());
      const job = native(input, init).then((res) => {
        if (res.ok) res.clone().text().then((text) => {
          if (text.length > LIMIT) return;
          const quiet = Object.assign({}, headers); delete quiet.authorization; delete quiet.apikey;
          const hit = { v: version, t: Date.now(), s: res.status, m: method, b: text, h: { "content-type": res.headers.get("content-type") || "application/json", "content-range": res.headers.get("content-range") || "" }, q: { url, method, body: body || undefined, headers: quiet } };
          if (!hit.h["content-range"]) delete hit.h["content-range"];
          if (!version) { waiting.push([tail, hit]); return; }          // the fingerprint is still being read: kept once it is known
          mem.set(key(), hit); put(key(), hit);
        }).catch(() => {});
        return res;
      });
      flying.set(k, job); job.finally(() => flying.delete(k)).catch(() => {});
      return job.then((r) => r.clone());
    };
    if (!version) return fetchIt();
    const k = key(), inMem = mem.get(k);
    if (inMem && Date.now() - inMem.t < age) return Promise.resolve(respond(inMem));
    return get(k).then((hit) => { if (hit && hit.v === version && Date.now() - hit.t < age) { mem.set(k, hit); return respond(hit); } return fetchIt(); });
  };
  // the first-run answers wait under their request, and are filed under the fingerprint once it is known
  const file = () => { if (version && waiting.length) { for (const [tail, hit] of waiting) { hit.v = version; mem.set(version + "\n" + tail, hit); put(version + "\n" + tail, hit); } waiting = []; } };
  setInterval(file, 500);

  window.revenueSpeed = { version: () => version, clear: dropAll, check };
  document.addEventListener("click", (e) => { const t = e.target && e.target.closest ? e.target.closest("#refreshBtn, #logout") : null; if (t) dropAll(t.id === "logout" ? "signout" : "refresh"); }, true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - checkedAt > CHECK) check(); });
})();
