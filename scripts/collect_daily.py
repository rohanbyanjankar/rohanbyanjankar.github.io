#!/usr/bin/env python3
"""Collect the daily series shown on the dashboard's "Daily data" page.

Sources
  kalimati  Kalimati Fruits and Vegetable Market: wholesale prices and quantities arrived
  nrb       Nepal Rastra Bank: deposits and lending of banks, interest rates, exchange rates
  fcgo      Financial Comptroller General Office: daily receipts and payments

Each run adds what is new to the files in data/daily/ and rewrites data/daily/summary.json, which
the dashboard's home page reads. A source that cannot be reached keeps what it already has and is
reported in the summary; the run itself does not fail.

    python scripts/collect_daily.py                  # every source
    python scripts/collect_daily.py --only fcgo      # one source
    BACKFILL_DAYS=60 python scripts/collect_daily.py # look further back for missing Kalimati days
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from zoneinfo import ZoneInfo

import requests

OUT = Path("data/daily")
NEPAL = ZoneInfo("Asia/Kathmandu")
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; NepalMacroDashboard/1.0; +https://rohanbyanjankar.github.io/macro-dashboard/)",
           "Accept-Language": "en"}
PAUSE = 2.5                # seconds between requests to the same site
KEEP_DAYS = 800            # history kept in the daily files

KALIMATI = "https://kalimatimarket.gov.np"
NRB = "https://www.nrb.org.np"
FCGO_API = "https://dailybudgetary.fcgo.gov.np/api/report"

# Rates read from NRB's rate pages: (rate type, id on NRB's site, our key, label, earliest date asked for)
NRB_RATES = [
    ("SHORT_TERM_RATE", 62, "interbank", "Weighted average interbank rate", "2023-01-01"),
    ("SHORT_TERM_RATE", 58, "tbill_28", "Treasury bill rate, 28 days", "2023-01-01"),
    ("SHORT_TERM_RATE", 59, "tbill_91", "Treasury bill rate, 91 days", "2023-01-01"),
    ("SHORT_TERM_RATE", 60, "tbill_182", "Treasury bill rate, 182 days", "2023-01-01"),
    ("SHORT_TERM_RATE", 61, "tbill_364", "Treasury bill rate, 364 days", "2023-01-01"),
    ("LENDING_RATE", 87, "deposit_rate", "Weighted average deposit rate", "2020-01-01"),
    ("LENDING_RATE", 88, "saving_rate", "Saving deposit rate", "2020-01-01"),
    ("LENDING_RATE", 89, "fixed_rate", "Fixed deposit rate", "2020-01-01"),
    ("LENDING_RATE", 90, "lending_rate", "Weighted average lending rate", "2020-01-01"),
    ("LENDING_RATE", 91, "base_rate", "Base rate of commercial banks", "2020-01-01"),
    ("POLICY_RATE", 99, "policy_rate", "Policy rate (overnight repo)", "2017-01-01"),
    ("POLICY_RATE", 98, "ceiling_rate", "Ceiling rate (standing liquidity facility)", "2017-01-01"),
    ("POLICY_RATE", 100, "floor_rate", "Floor rate (standing deposit facility)", "2017-01-01"),
]
NRB_INDICATORS = [
    (r"^total deposits", "total_deposits", "Total deposits", "NPR billion"),
    (r"^commercial banks total deposits", "commercial_bank_deposits", "Deposits of commercial banks", "NPR billion"),
    (r"^other bfis total deposits", "other_bfi_deposits", "Deposits of other banks and financial institutions", "NPR billion"),
    (r"^total lending", "total_lending", "Total lending", "NPR billion"),
    (r"^commercial banks total lending", "commercial_bank_lending", "Lending of commercial banks", "NPR billion"),
    (r"^other bfis total lending", "other_bfi_lending", "Lending of other banks and financial institutions", "NPR billion"),
    (r"^cd ratio", "cd_ratio", "Credit to deposit ratio", "Percent"),
    (r"^interbank interest rate", "interbank_rate", "Interbank rate, weighted average", "Percent"),
]
CURRENCIES = ["USD", "EUR", "GBP", "INR", "CNY", "JPY", "AUD", "SAR", "QAR", "AED", "MYR", "KRW"]
NEPALI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")


# --------------------------------------------------------------------------- small helpers
def today_nepal() -> date:
    return datetime.now(NEPAL).date()


def load(name: str, default):
    path = OUT / name
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            print(f"warning: {path} could not be read and is rebuilt")
    return default


def save(name: str, payload) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def text_of(fragment: str) -> str:
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", fragment))).strip()


def number(value):
    """A number from '69,998.00', 'Rs 60.00' or Nepali digits; None when there is none."""
    s = str(value).translate(NEPALI_DIGITS)
    m = re.search(r"-?\d[\d,]*\.?\d*", s)
    if not m:
        return None
    v = float(m.group(0).replace(",", ""))
    return int(v) if v == int(v) else round(v, 4)


def tables(page: str):
    """Every table of a page as a list of rows of cell text."""
    out = []
    for t in re.findall(r"<table.*?</table>", page, re.S | re.I):
        rows = [[text_of(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", r, re.S | re.I)] for r in re.findall(r"<tr.*?</tr>", t, re.S | re.I)]
        out.append([r for r in rows if r])
    return out


def long_date(value: str):
    """'December 27, 2026' -> date."""
    m = re.search(r"([A-Z][a-z]+)\s+(\d{1,2}),\s*(\d{4})", value)
    if not m:
        return None
    try:
        return datetime.strptime(f"{m.group(1)} {m.group(2)} {m.group(3)}", "%B %d %Y").date()
    except ValueError:
        return None


def unit_of(value: str) -> str:
    u = re.sub(r"[^a-z0-9 ]", "", str(value).lower()).strip()
    return "kg" if u in ("kg", "k g", "kgs") else "dozen" if "doz" in u else "piece" if "pc" in u or "piece" in u else u or "kg"


def trim(days: dict) -> dict:
    keep = sorted(days)[-KEEP_DAYS:]
    return {d: days[d] for d in keep}


def brief(exc: Exception) -> str:
    """A short reason for the summary, without the library's long connection text."""
    if isinstance(exc, (requests.exceptions.ConnectTimeout, requests.exceptions.ReadTimeout)):
        return "timed out"
    if isinstance(exc, requests.exceptions.ConnectionError):
        return "could not connect"
    return str(exc)[:160]


class Site:
    """One polite session per site: a pause between requests and short timeouts."""

    def __init__(self, pause=PAUSE):
        self.s = requests.Session()
        self.s.headers.update(HEADERS)
        self.pause, self.last = pause, 0.0

    def _wait(self):
        gap = time.time() - self.last
        if gap < self.pause:
            time.sleep(self.pause - gap)
        self.last = time.time()

    def get(self, url, **kw):
        timeout = kw.pop("timeout", (15, 45))
        for attempt in (1, 2):                                 # one more try after a slow connection
            self._wait()
            try:
                return self.s.get(url, timeout=timeout, **kw)
            except (requests.exceptions.ConnectTimeout, requests.exceptions.ConnectionError):
                if attempt == 2:
                    raise
                time.sleep(8)

    def post(self, url, data, **kw):
        self._wait()
        return self.s.post(url, data=data, timeout=kw.pop("timeout", (15, 45)), **kw)


# --------------------------------------------------------------------------- Kalimati market
class TooManyRequests(Exception):
    pass


def kalimati_page(site: Site, path: str, day: date, token: dict):
    """The price or arrival table of one day, as rows: [] when the market has nothing for that day, None when unsure."""
    if not token.get(path):
        page = site.get(KALIMATI + path).text
        m = re.search(r'name="_token"[^>]*value="([^"]+)"', page)
        if not m:
            raise RuntimeError(f"no form token on {path}")
        token[path] = m.group(1)
    r = site.post(KALIMATI + path, {"_token": token[path], "datePricing": day.isoformat()})
    if r.status_code == 419:                                  # the form token expired
        token.pop(path, None)
        return kalimati_page(site, path, day, token)
    if r.status_code == 429:
        raise TooManyRequests()
    r.raise_for_status()
    heading = next((text_of(h) for h in re.findall(r"<h[1-6][^>]*>(.*?)</h[1-6]>", r.text, re.S) if "A.D." in h), "")
    if long_date(heading) != day:
        return None                                           # the page did not answer for this day: try again another time
    found = [t for t in tables(r.text) if t and t[0] and t[0][0].lower().startswith("commodity")]
    return found[0][1:] if found else []                      # [] = the market shows the day and has nothing for it


def collect_kalimati(backfill: int):
    prices = load("kalimati_prices.json", {"days": {}, "units": {}, "empty": []})
    arrivals = load("kalimati_arrivals.json", {"days": {}, "totals": {}, "units": {}, "empty": []})
    site, token, today, note = Site(), {}, today_nepal(), ""
    site.get(KALIMATI + "/lang/en")                            # English commodity names for this session

    # Today's prices come from the market's own feed.
    feed = site.get(KALIMATI + "/api/daily-prices/en").json()
    if feed.get("prices") and feed.get("date"):
        prices["days"][feed["date"]] = {p["commodityname"].strip(): [number(p["minprice"]), number(p["maxprice"]), number(p["avgprice"])] for p in feed["prices"]}
        prices["units"].update({p["commodityname"].strip(): unit_of(p["commodityunit"]) for p in feed["prices"]})

    # Earlier days that are missing: prices and arrivals, one request each, newest first.
    wanted = [today - timedelta(days=n) for n in range(0, backfill + 1)]
    try:
        for day in wanted:
            key = day.isoformat()
            if key not in prices["days"] and key not in prices["empty"]:
                rows = kalimati_page(site, "/price", day, token)
                if rows:
                    prices["days"][key] = {r[0]: [number(r[2]), number(r[3]), number(r[4])] for r in rows if len(r) >= 5 and number(r[4]) is not None}
                    prices["units"].update({r[0]: unit_of(r[1]) for r in rows if len(r) >= 5})
                elif rows == [] and (today - day).days >= 2:
                    prices["empty"].append(key)                # a day without trading is not asked for again
            if key not in arrivals["days"] and key not in arrivals["empty"]:
                rows = kalimati_page(site, "/daily-arrivals", day, token)
                if rows:
                    body = [r for r in rows if len(r) >= 3 and number(r[2]) is not None]
                    total = next((number(r[2]) for r in body if r[0].lower().startswith("total")), None)
                    items = {r[0]: number(r[2]) for r in body if not r[0].lower().startswith("total")}
                    arrivals["days"][key] = items
                    arrivals["totals"][key] = total if total is not None else round(sum(items.values()), 2)
                    arrivals["units"].update({r[0]: unit_of(r[1]) for r in body if not r[0].lower().startswith("total")})
                elif rows == [] and (today - day).days >= 3:
                    arrivals["empty"].append(key)
    except TooManyRequests:
        note = "The market's site asked for fewer requests; the remaining days are fetched on the next run."

    for store in (prices, arrivals):
        store["days"] = trim(store["days"])
        store["empty"] = sorted(set(store["empty"]))[-KEEP_DAYS:]
        store["source"] = KALIMATI
    arrivals["totals"] = {d: v for d, v in sorted(arrivals["totals"].items()) if d in arrivals["days"]}
    prices["note"] = "Wholesale price in rupees for each commodity and day: [minimum, maximum, average]."
    arrivals["note"] = "Quantity arrived at the market by commodity and day, in the unit given under units (kilograms unless stated)."
    save("kalimati_prices.json", prices)
    save("kalimati_arrivals.json", arrivals)
    if not prices["days"]:
        raise RuntimeError("no price data was returned")
    return {"latest": max(prices["days"]), "note": note}


def kalimati_summary():
    prices = load("kalimati_prices.json", {"days": {}, "units": {}})
    arrivals = load("kalimati_arrivals.json", {"days": {}, "totals": {}})
    out = {}
    days = sorted(prices["days"])
    if days:
        latest, now = days[-1], prices["days"][days[-1]]
        out.update({"price_date": latest, "items": len(now)})

        def against(reference):
            if not reference:
                return None
            then = prices["days"][reference]
            moves = [(name, round(100 * (v[2] / then[name][2] - 1), 1), v[2], then[name][2]) for name, v in now.items()
                     if name in then and v[2] and then[name][2]]
            if not moves:
                return None
            ranked = sorted(moves, key=lambda m: m[1])
            row = lambda m: {"name": m[0], "change": m[1], "price": m[2], "before": m[3], "unit": prices["units"].get(m[0], "")}  # noqa: E731
            return {"date": reference, "compared": len(moves), "up": sum(m[1] > 0 for m in moves), "down": sum(m[1] < 0 for m in moves),
                    "same": sum(m[1] == 0 for m in moves), "median_change": round(median(m[1] for m in moves), 1),
                    "risers": [row(m) for m in reversed(ranked[-5:]) if m[1] > 0], "fallers": [row(m) for m in ranked[:5] if m[1] < 0]}

        week_target = (date.fromisoformat(latest) - timedelta(days=7)).isoformat()
        out["day"] = against(days[-2] if len(days) > 1 else None)
        out["week"] = against(max((d for d in days if d <= week_target), default=None))
    totals = arrivals.get("totals", {})
    if totals:
        dates = sorted(totals)
        last = dates[-1]
        recent = [totals[d] for d in dates[-8:-1]]
        out.update({"arrival_date": last, "arrival_total_kg": totals[last], "arrival_previous_kg": totals[dates[-2]] if len(dates) > 1 else None,
                    "arrival_week_average_kg": round(sum(recent) / len(recent)) if recent else None,
                    "arrival_top": [{"name": n, "kg": v} for n, v in sorted(arrivals["days"][last].items(), key=lambda kv: -kv[1])[:5]]})
    return out


# --------------------------------------------------------------------------- Nepal Rastra Bank
def collect_nrb():
    site, today, problems = Site(pause=1.5), today_nepal(), []

    # 1. Deposits and lending: the "Indicators" box on NRB's home page gives the two latest days.
    store = load("nrb_indicators.json", {"days": {}})
    try:
        page = site.get(NRB + "/").text
        box = next((t for t in tables(page) if t and t[0] and t[0][0].lower().startswith("last updated")), None)
        if not box:
            raise RuntimeError("the Indicators box was not found on the home page")
        dates = []
        for cell in box[0][1:]:
            m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", cell)
            dates.append(date(int(m.group(3)), int(m.group(2)), int(m.group(1))).isoformat() if m else None)
        for row in box[1:]:
            label = row[0].lower()
            spec = next((s for s in NRB_INDICATORS if re.match(s[0], label)), None)
            if not spec:
                continue
            for d, cell in zip(dates, row[1:]):
                if d and number(cell) is not None and d <= today.isoformat():
                    store["days"].setdefault(d, {})[spec[1]] = number(cell)
        store["days"] = trim(store["days"])
        store["labels"] = {s[1]: s[2] for s in NRB_INDICATORS}
        store["units"] = {s[1]: s[3] for s in NRB_INDICATORS}
        store["source"] = NRB + "/"
        save("nrb_indicators.json", store)
    except Exception as exc:                                    # noqa: BLE001
        problems.append(f"deposits and lending: {brief(exc)}")

    # 2. Interest rates: NRB's rate pages answer a date range for each rate.
    rates = load("nrb_rates.json", {"series": {}})
    for rate_type, rate_id, key, label, earliest in NRB_RATES:
        have = {p[0]: p[1] for p in rates["series"].get(key, {}).get("points", [])}
        start = (date.fromisoformat(max(have)) - timedelta(days=21)).isoformat() if have else earliest
        try:
            r = site.post(NRB + "/wp-admin/admin-ajax.php", {"action": "get_rates", "date_from": start, "date_to": today.isoformat(),
                                                             "rate_type": rate_type, "rate_id": str(rate_id)})
            data = r.json().get("data") or {}
            for shown, value in zip(data.get("label", []), data.get("values", [])):
                d = long_date(shown)
                if d and d <= today and value is not None and float(value) > 0:
                    have[d.isoformat()] = round(float(value), 4)
            rates["series"][key] = {"label": label, "points": sorted(have.items())}
        except Exception as exc:                                # noqa: BLE001
            problems.append(f"{label}: {brief(exc)}")
    rates["series"] = {k: {"label": v["label"], "points": [list(p) for p in v["points"]]} for k, v in rates["series"].items()}
    rates["source"] = NRB + "/cmfm_rates/short_term_rates"
    rates["unit"] = "Percent"
    save("nrb_rates.json", rates)

    # 3. Exchange rates: NRB's foreign exchange feed, buying and selling rates in rupees.
    forex = load("nrb_forex.json", {"days": {}, "units": {}})
    try:
        start = date.fromisoformat(max(forex["days"])) - timedelta(days=5) if forex["days"] else today - timedelta(days=400)
        while start <= today:
            end = min(start + timedelta(days=89), today)
            page_no = 1
            while True:
                body = site.get(f"{NRB}/api/forex/v1/rates?page={page_no}&per_page=100&from={start.isoformat()}&to={end.isoformat()}").json()
                data = body.get("data") or {}
                for day in data.get("payload") or []:
                    row = {}
                    for rate in day.get("rates", []):
                        code = rate["currency"]["iso3"]
                        if code in CURRENCIES and number(rate.get("buy")) and number(rate.get("sell")):
                            row[code] = [number(rate["buy"]), number(rate["sell"])]
                            forex["units"][code] = rate["currency"].get("unit", 1)
                    if row:
                        forex["days"][day["date"]] = row
                pages = (body.get("pagination") or {}).get("pages") or 1
                if page_no >= int(pages):
                    break
                page_no += 1
            start = end + timedelta(days=1)
        forex["days"] = trim(forex["days"])
        forex["source"] = NRB + "/forex/"
        forex["note"] = "Rupees for the number of units of each currency given under units: [buying rate, selling rate]."
        save("nrb_forex.json", forex)
    except Exception as exc:                                    # noqa: BLE001
        problems.append(f"exchange rates: {brief(exc)}")

    if len(problems) == 2 + len(NRB_RATES):                     # nothing at all could be read
        raise RuntimeError("; ".join(problems[:3]))
    latest = max([*store["days"], *forex["days"]], default=None)
    return {"latest": latest, "note": "; ".join(problems)[:300]}


def nrb_summary():
    out = {}
    store = load("nrb_indicators.json", {"days": {}})
    days = sorted(store["days"])
    if days:
        out["indicators"] = {"date": days[-1], "previous_date": days[-2] if len(days) > 1 else None, "values": store["days"][days[-1]],
                             "previous": store["days"][days[-2]] if len(days) > 1 else {}, "labels": store.get("labels", {}), "units": store.get("units", {})}
    rates = load("nrb_rates.json", {"series": {}})
    out["rates"] = {}
    for key, s in rates["series"].items():
        if s["points"]:
            last, before = s["points"][-1], s["points"][-2] if len(s["points"]) > 1 else None
            out["rates"][key] = {"label": s["label"], "date": last[0], "value": last[1], "previous_date": before[0] if before else None,
                                 "previous": before[1] if before else None}
    forex = load("nrb_forex.json", {"days": {}, "units": {}})
    days = sorted(forex["days"])
    if days:
        week_target = (date.fromisoformat(days[-1]) - timedelta(days=7)).isoformat()
        year_target = (date.fromisoformat(days[-1]) - timedelta(days=365)).isoformat()
        pick = lambda target: max((d for d in days if d <= target), default=None)   # noqa: E731
        out["forex"] = {"date": days[-1], "rates": forex["days"][days[-1]], "units": forex.get("units", {}),
                        "previous_date": days[-2] if len(days) > 1 else None, "previous": forex["days"][days[-2]] if len(days) > 1 else {},
                        "week_date": pick(week_target), "week": forex["days"].get(pick(week_target), {}),
                        "year_date": pick(year_target), "year": forex["days"].get(pick(year_target), {})}
    return out


# --------------------------------------------------------------------------- FCGO
def collect_fcgo():
    """FCGO's daily receipts and payments. The server has only answered from inside Nepal so far, so this
    usually fails on GitHub's own machines; it works on a self-hosted runner or any computer in Nepal."""
    store = load("fcgo.json", {"days": {}})
    today, got = today_nepal(), None
    for day in (today, today - timedelta(days=1)):
        r = requests.get(FCGO_API, params={"date": day.isoformat()}, headers=HEADERS | {"Accept": "application/json"}, timeout=(12, 40))
        r.raise_for_status()
        payload = r.json()
        if not isinstance(payload, dict) or payload.get("hasData") is not True:
            continue
        raw = OUT / "fcgo_raw"
        raw.mkdir(parents=True, exist_ok=True)
        (raw / f"{day.isoformat()}.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        entry = {"fiscal_year": payload.get("fy"), "targets": payload.get("targets") or {}}
        # Receipts in the order FCGO returns them. Payments are kept in the raw file until their layout is confirmed.
        rev = payload.get("rev")
        if isinstance(rev, list):
            names = ["tax_revenue", "non_tax_revenue", "grants", "other_receipts"]
            entry["receipts"] = {names[i] if i < len(names) else f"item_{i + 1}": {"today": number(x.get("today")), "to_date": number(x.get("upto"))}
                                 for i, x in enumerate(rev) if isinstance(x, dict)}
        entry["fields"] = sorted(payload)
        store["days"][day.isoformat()] = entry
        got = got or day.isoformat()
    store["days"] = trim(store["days"])
    store["source"] = "https://dailybudgetary.fcgo.gov.np/"
    save("fcgo.json", store)
    if not got:
        raise RuntimeError("FCGO answered but has no report for today or yesterday yet")
    return {"latest": got, "note": ""}


def fcgo_summary():
    store = load("fcgo.json", {"days": {}})
    days = sorted(store["days"])
    return {"date": days[-1], **store["days"][days[-1]]} if days else {}


# --------------------------------------------------------------------------- run
SOURCES = {
    "kalimati": ("Kalimati Fruits and Vegetable Market", KALIMATI, lambda: collect_kalimati(int(os.environ.get("BACKFILL_DAYS") or 7))),
    "nrb": ("Nepal Rastra Bank", NRB, collect_nrb),
    "fcgo": ("Financial Comptroller General Office", "https://dailybudgetary.fcgo.gov.np/", collect_fcgo),
}


def main():
    only = sys.argv[sys.argv.index("--only") + 1].split(",") if "--only" in sys.argv else list(SOURCES)
    summary = load("summary.json", {"sources": {}})
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for key in only:
        name, url, run = SOURCES[key]
        status = summary["sources"].get(key, {})
        status.update({"name": name, "url": url, "checked": now})
        try:
            result = run()
            status.update({"ok": True, "error": "", "last_success": now, "latest": result.get("latest"), "note": result.get("note", "")})
            print(f"{key}: ok, latest {result.get('latest')}{' (' + result['note'] + ')' if result.get('note') else ''}")
        except Exception as exc:                                # noqa: BLE001
            reason = brief(exc)
            status.update({"ok": False, "error": reason})
            print(f"{key}: FAILED, {reason}")
        summary["sources"][key] = status
    summary.update({"checked": now, "kalimati": kalimati_summary(), "nrb": nrb_summary(), "fcgo": fcgo_summary()})
    save("summary.json", summary)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write("### Daily data\n\n" + "\n".join(f"- {v['name']}: {'ok, latest ' + str(v.get('latest')) if v.get('ok') else 'not read (' + v.get('error', '') + ')'}"
                                                   for v in summary["sources"].values()) + "\n")


if __name__ == "__main__":
    main()
