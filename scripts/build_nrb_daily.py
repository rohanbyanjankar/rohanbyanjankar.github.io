#!/usr/bin/env python3
"""Daily series of the financial sector from NRB's "Database on the Nepalese Economy".

Reads the two workbooks that scripts/download_nrb_workbooks.py keeps in data/nrb/raw:

    Liquidity-and-interbank-rate*.xlsx           banks' balance at NRB above the required reserve, the
                                                 interbank rate, and each day's interbank lending
    NEPSE-index-and-market-capitalization*.xlsx  the NEPSE index and market capitalisation, with sectors

and writes these files to data/nrb/daily for the dashboard's "Daily data" page:

    nrb_liquidity.json      liquidity, interbank rates, interbank lending
    nrb_nepse.json          NEPSE, sensitive and float indices, total market capitalisation, latest day by sector
    sectors/<sector>.json   one sector's index and market capitalisation (read only when that sector is chosen)

NRB adds to these workbooks from time to time, not every day, so the series end where the workbook ends.
Nothing here is estimated. What is left out is listed in each file under "left_out".

Usage:  python scripts/build_nrb_daily.py
"""
from __future__ import annotations

import json
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path("data/nrb")
RAW = ROOT / "raw"
OUT = ROOT / "daily"
PAGE = "https://www.nrb.org.np/database-on-nepalese-economy/financial-sector/"

# NRB's column headings -> (key, name shown on the dashboard)
INDEX_COLUMNS = {
    "commercial bank": ("commercial_banks", "Commercial banks"),
    "development bank": ("development_banks", "Development banks"),
    "finance": ("finance", "Finance companies"),
    "microfinance": ("microfinance", "Microfinance"),
    "hotel": ("hotels", "Hotels and tourism"),
    "hydropower": ("hydropower", "Hydropower"),
    "manufacturing & processing": ("manufacturing", "Manufacturing and processing"),
    "trading": ("trading", "Trading"),
    "insurance/ life insurance": ("life_insurance", "Life insurance"),
    "non-life insurance": ("non_life_insurance", "Non-life insurance"),
    "investment": ("investment", "Investment"),
    "mutual fund": ("mutual_funds", "Mutual funds"),
    "other": ("others", "Others"),
    "sensitive float": ("sensitive_float", "Sensitive float index"),
    "sensitive index": ("sensitive", "Sensitive index"),
    "nepse": ("nepse", "NEPSE index"),
}
CAP_COLUMNS = {
    "commercial": ("commercial_banks", "Commercial banks"),
    "manufacturing & processing": ("manufacturing", "Manufacturing and processing"),
    "hotel": ("hotels", "Hotels and tourism"),
    "others": ("others", "Others"),
    "hydro": ("hydropower", "Hydropower"),
    "trading": ("trading", "Trading"),
    "life insurance": ("life_insurance", "Life insurance"),
    "nonlife insurance": ("non_life_insurance", "Non-life insurance"),
    "finance": ("finance", "Finance companies"),
    "microfinance": ("microfinance", "Microfinance"),
    "development": ("development_banks", "Development banks"),
    "investment": ("investment", "Investment"),
    "total": ("total", "Total market capitalisation"),
}
# In the workbook's first two months the sector columns of market capitalisation hold other sectors than
# their headings say (the figures move from one column to the next on this day). The total is not affected.
CAP_SECTORS_FROM = "2003-09-18"
HEADLINES = ("nepse", "sensitive", "sensitive_float")


def squash(value) -> str:
    return re.sub(r"\s+", " ", str(value if value is not None else "").replace("\xa0", " ")).strip().lower()


def as_day(cell):
    if isinstance(cell, datetime):
        return cell.date().isoformat()
    if isinstance(cell, date):
        return cell.isoformat()
    if isinstance(cell, (int, float)) and 30000 < cell < 70000:          # a date left as a serial number
        return (date(1899, 12, 30) + timedelta(days=int(cell))).isoformat()
    if isinstance(cell, str):
        hit = re.fullmatch(r"\s*(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?\s*", cell)
        if hit:
            try:
                return date(int(hit.group(1)), int(hit.group(2)), int(hit.group(3))).isoformat()
            except ValueError:
                return None
    return None


def as_number(cell):
    if isinstance(cell, bool) or cell is None:
        return None
    if isinstance(cell, (int, float)):
        return float(cell)
    text = str(cell).replace(",", "").strip()
    if re.fullmatch(r"-?\d+(\.\d+)?", text):
        return float(text)
    return None


def find_workbook(pattern: str):
    found = sorted(RAW.glob(pattern), key=lambda p: p.stat().st_mtime, reverse=True)
    return found[0] if found else None


def sheet_rows(path: Path, wanted: str):
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        for ws in wb.worksheets:
            if squash(ws.title) == wanted:
                return [list(r) for r in ws.iter_rows(values_only=True)]
    finally:
        wb.close()
    return None


def header_row(rows, *needles, within=12):
    """Index of the first row, near the top, whose cells include every needle."""
    for i, row in enumerate(rows[:within]):
        cells = {squash(c) for c in row}
        if all(n in cells for n in needles):
            return i
    return None


def tidy(points, spikes=False):
    """Sort by day, keep the last figure NRB gives for a day and, for price-like series, leave out a figure that
    differs by half or more from the days either side of it while those two agree with each other."""
    by_day = {}
    repeated = 0
    for day, value in points:
        if day in by_day:
            repeated += 1
        by_day[day] = value
    ordered = sorted(by_day.items())
    dropped = []
    if spikes:
        kept = []
        for i, (day, value) in enumerate(ordered):
            if 0 < i < len(ordered) - 1:
                a, b = ordered[i - 1][1], ordered[i + 1][1]
                if a > 0 and b > 0 and abs(a - b) / max(a, b) < 0.10 and (value < 0.65 * min(a, b) or value > 1.5 * max(a, b)):
                    dropped.append(day)
                    continue
            kept.append((day, value))
        ordered = kept
    return ordered, repeated, dropped


def pairs(points, digits):
    return [[d, round(v, digits)] for d, v in points]


def build_liquidity(path: Path, notes: list):
    series = {}
    rows = sheet_rows(path, "liquidity series")
    if rows is None:
        notes.append("The sheet 'Liquidity Series' was not found.")
    else:
        h = header_row(rows, "date (english)", "balance at nrb minus crr")
        if h is None:
            notes.append("The headings of 'Liquidity Series' have changed; it was not read.")
        else:
            col = {squash(c): j for j, c in enumerate(rows[h]) if squash(c)}
            wanted = {"balance at nrb minus crr": ("liquidity", "Banks' balance at NRB above the required reserve", "Rs million", 1, False),
                      "primary rate": ("interbank_primary", "Interbank rate: primary", "Percent", 4, True),
                      "secondary rate": ("interbank_secondary", "Interbank rate: secondary", "Percent", 4, True),
                      "overall rate": ("interbank_overall", "Interbank rate: overall", "Percent", 4, True)}
            d = col["date (english)"]
            for heading, (key, label, unit, digits, rate) in wanted.items():
                if heading not in col:
                    notes.append(f"'Liquidity Series' has no column '{heading}'.")
                    continue
                j, points = col[heading], []
                for row in rows[h + 1:]:
                    day, value = as_day(row[d] if d < len(row) else None), as_number(row[j] if j < len(row) else None)
                    # A rate of zero marks a day without interbank lending, not a rate of nought percent.
                    if day and value is not None and not (rate and value == 0):
                        points.append((day, value))
                ordered, repeated, _ = tidy(points)
                if repeated:
                    notes.append(f"{label}: {repeated} days appear twice in the workbook; the later row is used.")
                series[key] = {"label": label, "unit": unit, "points": pairs(ordered, digits)}
    rows = sheet_rows(path, "daily_interbank details")
    if rows is None:
        notes.append("The sheet 'Daily_Interbank Details' was not found.")
    else:
        h = header_row(rows, "reporting date", "amount", "rate")
        sub = rows[h + 1] if h is not None and h + 1 < len(rows) else []
        ad = next((j for j, c in enumerate(sub) if squash(c) == "a.d"), None)
        if h is None or ad is None:
            notes.append("The headings of 'Daily_Interbank Details' have changed; it was not read.")
        else:
            col = {squash(c): j for j, c in enumerate(rows[h]) if squash(c)}
            wanted = {"amount": ("interbank_amount", "Interbank lending on the day", "Rs million", 1),
                      "rate": ("interbank_deal_rate", "Interbank rate on the day's lending", "Percent", 4),
                      "number of borrower": ("interbank_borrowers", "Institutions that borrowed", "Number", 0),
                      "number of lender": ("interbank_lenders", "Institutions that lent", "Number", 0)}
            for heading, (key, label, unit, digits) in wanted.items():
                if heading not in col:
                    notes.append(f"'Daily_Interbank Details' has no column '{heading}'.")
                    continue
                j, points = col[heading], []
                for row in rows[h + 2:]:
                    day, value = as_day(row[ad] if ad < len(row) else None), as_number(row[j] if j < len(row) else None)
                    if day and value is not None and not (key == "interbank_deal_rate" and value == 0):
                        points.append((day, value))
                ordered, repeated, _ = tidy(points)
                series[key] = {"label": label, "unit": unit, "points": pairs(ordered, digits) if digits else [[d, int(v)] for d, v in ordered]}
    return series


def read_wide(rows, columns, anchor, notes, name):
    """{key: [(day, value)]} for a sheet with one row a day and one column a series."""
    h = header_row(rows, "date/month", anchor)
    if h is None:
        notes.append(f"The headings of '{name}' have changed; it was not read.")
        return {}
    out, seen = {}, set()
    for j, cell in enumerate(rows[h]):
        heading = squash(cell)
        if heading in columns and heading not in seen:
            seen.add(heading)
            key = columns[heading][0]
            points = []
            for row in rows[h + 1:]:
                day, value = as_day(row[0] if row else None), as_number(row[j] if j < len(row) else None)
                if day and value is not None and value > 0:      # NRB writes 0 before a sector exists
                    points.append((day, value))
            out[key] = points
    for heading in columns:
        if heading not in seen:
            notes.append(f"'{name}' has no column '{heading}'.")
    return out


def change(points, days_back):
    """Percent change of the latest figure from the last figure on or before `days_back` days earlier."""
    if len(points) < 2:
        return None
    last_day, last = points[-1]
    target = (date.fromisoformat(last_day) - timedelta(days=days_back)).isoformat()
    earlier = [v for d, v in points[:-1] if d <= target] if days_back else [points[-2][1]]
    if not earlier or not earlier[-1]:
        return None
    return round(100 * (last / earlier[-1] - 1), 2)


def build_nepse(path: Path, notes: list):
    left_out = []
    index, caps = {}, {}
    rows = sheet_rows(path, "nepse index")
    if rows is None:
        notes.append("The sheet 'NEPSE Index' was not found.")
    else:
        for key, points in read_wide(rows, INDEX_COLUMNS, "nepse", notes, "NEPSE Index").items():
            ordered, repeated, dropped = tidy(points, spikes=True)
            index[key] = ordered
            label = next(v[1] for v in INDEX_COLUMNS.values() if v[0] == key)
            left_out += [f"{label}, {d}: a figure far from the days either side of it" for d in dropped]
    rows = sheet_rows(path, "market capitalization")
    if rows is None:
        notes.append("The sheet 'Market capitalization' was not found.")
    else:
        for key, points in read_wide(rows, CAP_COLUMNS, "total", notes, "Market capitalization").items():
            if key != "total":
                points = [(d, v) for d, v in points if d >= CAP_SECTORS_FROM]
            ordered, repeated, dropped = tidy(points, spikes=True)
            caps[key] = ordered
            label = next(v[1] for v in CAP_COLUMNS.values() if v[0] == key)
            left_out += [f"Market capitalisation of {label.lower()}, {d}: a figure far from the days either side of it" for d in dropped]
        left_out.append(f"Market capitalisation by sector before {CAP_SECTORS_FROM}: in those first two months the workbook's sector columns do not match their headings")
    names = {v[0]: v[1] for v in INDEX_COLUMNS.values()} | {v[0]: v[1] for v in CAP_COLUMNS.values()}
    sectors = [k for k in names if k not in HEADLINES and k != "total"]
    latest = []
    total_now = caps.get("total", [])[-1][1] if caps.get("total") else None
    for key in sectors:
        ix, cp = index.get(key, []), caps.get(key, [])
        if not ix and not cp:
            continue
        latest.append({"key": key, "name": names[key],
                       "index": round(ix[-1][1], 2) if ix else None, "index_date": ix[-1][0] if ix else None,
                       "day": change(ix, 0), "year": change(ix, 365),
                       "cap": round(cp[-1][1], 1) if cp else None, "cap_date": cp[-1][0] if cp else None,
                       "share": round(100 * cp[-1][1] / total_now, 1) if cp and total_now and cp[-1][0] == caps["total"][-1][0] else None})
    headline = {"series": {}, "latest": latest, "left_out": left_out}
    for key in HEADLINES:
        if index.get(key):
            headline["series"][key] = {"label": names[key], "unit": "Index", "points": pairs(index[key], 2)}
    if caps.get("total"):
        headline["series"]["market_cap"] = {"label": "Total market capitalisation", "unit": "Rs million", "points": pairs(caps["total"], 1)}
    detail = {k: {"key": k, "label": names[k], "units": {"index": "Index", "market_cap": "Rs million"},
                  "index": pairs(index.get(k, []), 2), "market_cap": pairs(caps.get(k, []), 1)}
              for k in sectors if index.get(k) or caps.get(k)}
    return headline, detail


def last_day(series: dict):
    days = [s["points"][-1][0] for s in series.values() if s.get("points")]
    return max(days) if days else None


def write(name: str, payload: dict, path: Path, notes: list):
    payload = {"source": PAGE, "workbook": path.name, **payload}
    if notes:
        payload["notes"] = notes
    target = OUT / name
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if target.exists() and target.read_text(encoding="utf-8") == text:      # nothing new from NRB: leave the file as it is
        print(f"OK {name}: unchanged")
        return
    target.write_text(text, encoding="utf-8")
    print(f"OK {name}: {target.stat().st_size:,} bytes")


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    done = 0
    path = find_workbook("Liquidity-and-interbank-rate*.xlsx")
    if path is None:
        print("WARNING: the liquidity and interbank workbook is not in data/nrb/raw; nrb_liquidity.json was left as it is.")
    else:
        notes: list = []
        series = build_liquidity(path, notes)
        if series.get("liquidity", {}).get("points"):
            write("nrb_liquidity.json", {"to": last_day(series), "series": series}, path, notes)
            done += 1
        else:
            print("WARNING: no liquidity figures could be read; nrb_liquidity.json was left as it is.", *notes, sep="\n  ")
    path = find_workbook("NEPSE-index-and-market-capitalization*.xlsx")
    if path is None:
        print("WARNING: the NEPSE workbook is not in data/nrb/raw; the NEPSE files were left as they are.")
    else:
        notes = []
        headline, detail = build_nepse(path, notes)
        if headline["series"].get("nepse", {}).get("points"):
            write("nrb_nepse.json", {"to": last_day(headline["series"]), **headline}, path, notes)
            (OUT / "sectors").mkdir(exist_ok=True)
            for key, sector in detail.items():
                write(f"sectors/{key}.json", sector, path, [])
            done += 1
        else:
            print("WARNING: the NEPSE index could not be read; the NEPSE files were left as they are.", *notes, sep="\n  ")
    return 0 if done else 1


if __name__ == "__main__":
    sys.exit(main())
