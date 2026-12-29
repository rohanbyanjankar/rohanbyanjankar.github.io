#!/usr/bin/env python3
"""Build a documented, browser-ready macroeconomic time-series database from NRB workbooks.

Version 2 of the builder. The main changes from version 1 are:

* every source table is parsed on its own, so rows that share a label (for example
  "Recurrent" under sanctioned, unspent and actual expenditure, or "Domestic deposits"
  under four deposit types) are no longer merged into one series;
* quarterly GDP keeps the four published tables apart (year-on-year growth, seasonally
  adjusted quarter-on-quarter growth, unadjusted levels and seasonally adjusted levels);
* monthly CPI and WPI, the Depository Corporation Survey and NRB banking indicators are loaded;
* each series carries a category, a group and a data nature (flow, stock, rate or index)
  that the dashboard uses for navigation and for frequency conversion.

Run from the repository root:  python scripts/build_macro_database.py
"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path("data/nrb")
RAW = ROOT / "raw"
OUT = ROOT / "macro_database.json"
CATALOG_OUT = ROOT / "macro_catalog.json"

MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8,
          "sep": 9, "oct": 10, "nov": 11, "dec": 12}

series: dict[str, dict] = {}
warnings: list[str] = []
used_workbooks: list[str] = []


# --------------------------------------------------------------------------- helpers
def clean(v) -> str:
    return re.sub(r"\s+", " ", str(v)).strip() if v is not None else ""


def number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip().replace(",", "")
        if not s or s in {"-", "—", "–", "NA", "N/A", ".."}:
            return None
        try:
            return float(s)
        except ValueError:
            return None
    return None


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower().replace("+", " plus ")).strip("_")


def fy_start(v):
    """First Gregorian year of a fiscal-year label such as 2024/25, 2005-06 or 2023-2024."""
    m = re.search(r"(19\d{2}|20\d{2})\s*[/\-]\s*(?:19|20)?\d{2}", clean(v))
    return int(m.group(1)) if m else None


def fy_label(start: int) -> str:
    return f"{start}/{str(start + 1)[-2:]}"


def month_num(v):
    """Month number from labels such as Aug, Mid-Aug, August, June or July."""
    s = clean(v).lower().replace(".", "")
    s = re.sub(r"^mid[\s\-]*", "", s)
    return MONTHS.get(s[:3]) if s[:3].isalpha() else None


def nepali_month_end(v):
    """Month number for a Nepali month written as its Gregorian span, e.g. Jul/Aug -> 8."""
    parts = clean(v).split("/")
    if len(parts) != 2:
        return None
    return MONTHS.get(parts[1].strip().lower()[:3])


def mid_month(year: int, month: int) -> str:
    """Observation date used for every monthly series: the 15th of the Gregorian month
    in which the Nepali month ends (mid-August is the end of Shrawan)."""
    return f"{year:04d}-{month:02d}-15"


def fy_month_date(start: int, month: int) -> str:
    return mid_month(start if month >= 8 else start + 1, month)


def fiscal_quarter(month: int) -> int:
    """Nepali fiscal quarter of a mid-month observation (Q1 = mid-Aug to mid-Oct)."""
    return {8: 1, 9: 1, 10: 1, 11: 2, 12: 2, 1: 2, 2: 3, 3: 3, 4: 3, 5: 4, 6: 4, 7: 4}[month]


ACRONYMS = ["M1", "M2", "NRB", "SDR", "IMF", "ODCs", "ODC", "SLF", "VAT", "GDP", "CPI", "WPI", "PRGF", "ESAF",
            "SAF", "CSI", "NPL", "RWA", "ATMs", "BFIs", "GNI", "GNDI", "LAA", "DBs", "FCs", "FIs", "II"]
EXPANSIONS = [(r"\bGovt\.?(?=\s|$)", "Government"), (r"\bEnt\.?(?=\s|$)", "Enterprises"),
              (r"\bn\.i\.e\.?", "n.i.e."), (r"\s+,", ","), (r"\s{2,}", " ")]


def tidy(label: str) -> str:
    """Sentence-case a source label, expand common abbreviations and keep acronyms."""
    s = re.sub(r"nepal\s+rastra\s+bank", "NRB", clean(label), flags=re.I)
    for pattern, repl in EXPANSIONS:
        s = re.sub(pattern, repl, s)
    s = s.strip(" :;*#@+")
    if not s:
        return s
    words = s.split(" ")
    out = []
    for i, w in enumerate(words):
        bare = re.sub(r"[^A-Za-z0-9]", "", w)
        hit = next((a for a in ACRONYMS if a.lower() == bare.lower()), None)
        if hit:
            out.append(w.replace(bare, hit))
        elif i == 0:
            out.append(w[:1].upper() + w[1:].lower() if not w.isupper() or len(w) > 4 else w)
        else:
            out.append(w.lower() if not (w.isupper() and len(bare) <= 4 and bare.isalpha() and len(bare) > 1) else w)
    return " ".join(out)


def lower_first(text: str) -> str:
    first = text.split(" ")[0] if text else ""
    bare = re.sub(r"[^A-Za-z0-9]", "", first)
    if any(a.lower() == bare.lower() for a in ACRONYMS) or (len(bare) > 1 and bare.isupper()):
        return text
    return text[:1].lower() + text[1:]


def is_ad_fiscal_year(v) -> bool:
    """True for a Gregorian fiscal-year label (2024/25); Bikram Sambat labels (2081/82) are excluded."""
    start = fy_start(v)
    return bool(start) and 1950 <= start <= 2060 and bool(re.match(r"^(19|20)\d{2}\s*[/\-]", clean(v)))


def find_workbook(dataset: str, *patterns: str):
    """Locate a raw workbook: first through the download manifest, then by file-name pattern."""
    manifest = ROOT / "workbook_manifest.json"
    if manifest.exists():
        try:
            for item in json.loads(manifest.read_text(encoding="utf-8")):
                if item.get("dataset") == dataset and item.get("status") in {"downloaded", "kept_previous"} and item.get("filename"):
                    path = RAW / item["filename"]
                    if path.exists():
                        return path
        except (ValueError, KeyError):
            pass
    for pattern in patterns:
        hits = sorted(RAW.glob(pattern), key=lambda p: (p.stat().st_mtime, p.name), reverse=True)
        if hits:
            return hits[0]
    return None


def open_workbook(dataset: str, *patterns: str, title: str):
    path = find_workbook(dataset, *patterns)
    if not path:
        warnings.append(f"{title} workbook is missing; its series were not built.")
        return None, None
    if path.name not in used_workbooks:
        used_workbooks.append(path.name)
    return load_workbook(path, read_only=True, data_only=True), path


def sheet_rows(ws):
    return [list(r) for r in ws.iter_rows(values_only=True)]


def cell(row, col):
    """1-based column access that tolerates short rows."""
    return row[col - 1] if 0 < col <= len(row) else None


def add_series(key, label, unit, frequency, rows, source, note="", *, category, group, nature, order=None):
    rows = [r for r in rows if r.get("date") and r.get("value") is not None]
    if not rows:
        return False
    by_date = {}
    for item in rows:
        by_date[item["date"]] = item
    if len(by_date) != len(rows):
        warnings.append(f"{key}: {len(rows) - len(by_date)} repeated observation dates in the source table; the last value was kept.")
    if key in series:
        warnings.append(f"{key}: series id produced twice; the later table was ignored.")
        return False
    merged = sorted(by_date.values(), key=lambda x: x["date"])
    series[key] = {"label": label, "unit": unit, "frequency": frequency, "category": category,
                   "group": group, "nature": nature, "order": order if order is not None else len(series),
                   "source": source, "note": note, "observations": merged}
    return True


# --------------------------------------------------------------------------- real sector
QUARTER_START = {"Q1": (0, "07"), "Q2": (0, "10"), "Q3": (1, "01"), "Q4": (1, "04")}
GDP_TABLES = [
    # (sheet, table number, id prefix, label prefix, unit, nature, note)
    ("Growth_rate", 1, "gdp_growth_yoy", "Real GDP growth, year-on-year", "Percent", "rate",
     "Seasonally unadjusted year-on-year growth by economic activity, at 2010/11 basic prices (Table 1)."),
    ("Growth_rate", 2, "gdp_growth_qoq_sa", "Real GDP growth, quarter-on-quarter (seasonally adjusted)", "Percent", "rate",
     "Seasonally adjusted quarter-on-quarter growth by economic activity (Table 2)."),
    ("label", 3, "gdp_level_basic_price", "Real GDP", "NPR million", "flow",
     "Seasonally unadjusted quarterly GDP at 2010/11 basic prices (Table 3)."),
    ("label", 4, "gdp_level_basic_price_sa", "Real GDP, seasonally adjusted", "NPR million", "flow",
     "Seasonally adjusted quarterly GDP at 2010/11 basic prices (Table 4)."),
]


def read_quarterly_gdp():
    wb, path = open_workbook("quarterly_gdp_new", "Quarterly-GDP*.xlsx", title="Quarterly GDP")
    if not wb:
        return
    for sheet, table_no, key, label, unit, nature, note in GDP_TABLES:
        if sheet not in wb.sheetnames:
            warnings.append(f"{path.name}: worksheet {sheet} not found.")
            continue
        rows = sheet_rows(wb[sheet])
        start = next((i for i, r in enumerate(rows) if re.match(rf"table\s*{table_no}\s*:", clean(cell(r, 1)), re.I)), None)
        if start is None:
            warnings.append(f"{path.name}: Table {table_no} not found in worksheet {sheet}.")
            continue
        # Layout below the title: BS fiscal years, AD fiscal years, quarter labels, then one row per activity.
        ad_row, q_row = rows[start + 2], rows[start + 3]
        columns, current, previous, mislabelled = [], None, None, False
        for c in range(3, len(q_row) + 1):
            fy = fy_start(cell(ad_row, c))
            q = clean(cell(q_row, c)).upper()
            if q not in QUARTER_START:
                continue
            if current is None:
                if not fy:
                    continue
                current = fy
            elif q == "Q1" and previous == "Q4":
                current += 1            # the quarter sequence is authoritative; year labels are only checked
            if fy and fy != current:
                mislabelled = True
            previous = q
            shift, month = QUARTER_START[q]
            columns.append((c, f"{current + shift:04d}-{month}-01", f"{fy_label(current)} {q}", fy_label(current)))
        if mislabelled:
            warnings.append(f"{path.name}: Table {table_no} repeats or skips a fiscal-year label; "
                            "fiscal years were assigned from the quarter sequence instead.")
        order = 0
        for r in rows[start + 4:]:
            code, name = clean(cell(r, 1)), clean(cell(r, 2))
            if re.match(r"table\s*\d+", code, re.I) or re.match(r"table\s*\d+", name, re.I):
                break
            if not name:
                continue
            obs = [{"date": d, "period": p, "fiscal_year": fy, "value": number(cell(r, c))} for c, d, p, fy in columns]
            total = name.lower().startswith(("aggregate", "total"))
            if total:
                sid, shown = f"{key}__{'aggregate' if 'growth' in key else 'total'}", "All activities"
            elif code.replace(" ", "").upper() in {"R,S,T", "R-T"}:
                sid, shown = f"{key}__r_s_t_other_services", "Other services"
            else:
                sid, shown = f"{key}__{slug(code + ' ' + name)}", name
            add_series(sid, f"{label}: {shown}", unit, "Quarterly", obs, path.name, note, category="Real sector",
                       group="Quarterly GDP" + (" (seasonally adjusted)" if key.endswith("_sa") else ""),
                       nature=nature, order=(0 if total else 1 + order))
            order += 1
    wb.close()


def annual_date(fy):
    start = fy_start(fy)
    return f"{start + 1:04d}-07-01" if start else None


def read_annual_national_accounts():
    wb, path = open_workbook("annual_national_accounts", "National-Accounts*.xlsx", title="Annual national accounts")
    if not wb:
        return
    specs = [
        ("GDP Series_Nominal", [(2, "Nominal GDP", "NPR billion", "flow"), (3, "Agriculture share of GDP", "Percent", "rate"),
                                (4, "Industry share of GDP", "Percent", "rate"), (5, "Services share of GDP", "Percent", "rate"),
                                (6, "Final consumption share of GDP", "Percent", "rate"),
                                (7, "Gross capital formation share of GDP", "Percent", "rate"),
                                (8, "Government gross fixed capital formation share of GDP", "Percent", "rate"),
                                (9, "Private gross fixed capital formation share of GDP", "Percent", "rate"),
                                (10, "Gross domestic saving share of GDP", "Percent", "rate"),
                                (11, "Gross national saving share of GDP", "Percent", "rate")]),
        ("GDP Series_Real", [(2, "Real GDP growth at purchasers' prices", "Percent", "rate"),
                             (3, "Real GDP growth at basic prices", "Percent", "rate"),
                             (4, "Agriculture real GDP growth", "Percent", "rate"), (5, "Industry real GDP growth", "Percent", "rate"),
                             (6, "Services real GDP growth", "Percent", "rate"),
                             (7, "Real GDP at purchasers' prices", "NPR billion", "flow"),
                             (8, "Real GDP at basic prices", "NPR billion", "flow"), (9, "Population", "Million", "stock"),
                             (10, "Per capita GDP", "USD", "flow"), (11, "Per capita GNI", "USD", "flow"),
                             (12, "Per capita GNDI", "USD", "flow"), (13, "GDP deflator", "Index", "index")]),
    ]
    for sheet, spec in specs:
        if sheet not in wb.sheetnames:
            warnings.append(f"{path.name}: worksheet {sheet} not found.")
            continue
        rows = sheet_rows(wb[sheet])
        for col, label, unit, nature in spec:
            obs = []
            for r in rows[4:]:
                fy = re.sub(r"[*RP\s]+$", "", clean(cell(r, 1)))
                d, val = annual_date(fy), number(cell(r, col))
                if d and val is not None:
                    obs.append({"date": d, "period": fy, "fiscal_year": fy, "value": val})
            add_series("annual_" + slug(label), label, unit, "Annual", obs, path.name,
                       f"NRB annual national accounts, fiscal-year observations. Source worksheet: {sheet}.",
                       category="Real sector", group="Annual national accounts", nature=nature)
    # Table 1 of the 2010/11-base worksheet: annual growth by industrial activity at constant prices.
    sheet = "GDP_2010_11 Onwards"
    if sheet in wb.sheetnames:
        rows = sheet_rows(wb[sheet])
        header = next((i for i, r in enumerate(rows[:12]) if sum(1 for v in r if is_ad_fiscal_year(v)) >= 5), None)
        if header is None:
            warnings.append(f"{path.name}: fiscal-year header not found in worksheet {sheet}.")
        else:
            years = {c: fy_label(fy_start(v)) for c, v in enumerate(rows[header], start=1) if c >= 3 and is_ad_fiscal_year(v)}
            summary = {"non-agriculture": "Non-agriculture", "gross domestic product (gdp) at basic prices": "GDP at basic prices",
                       "taxes less subsidies on products": "Taxes less subsidies on products", "gross domestic product (gdp)": "GDP at purchasers' prices"}
            for n, r in enumerate(rows[header + 1:]):
                code, name = clean(cell(r, 1)), clean(cell(r, 2))
                if not name:
                    if n > 3:
                        break
                    continue
                if not code and name.lower() not in summary:
                    continue                    # repeats a coded row (agriculture)
                obs = [{"date": annual_date(fy), "period": fy, "fiscal_year": fy, "value": number(cell(r, c))} for c, fy in years.items()]
                shown = summary.get(name.lower(), tidy(name))
                add_series("annual_gdp_growth_activity__" + slug((code + " " if code else "") + name),
                           "Real GDP growth, annual: " + shown, "Percent", "Annual", obs, path.name,
                           f"Annual growth at constant 2010/11 prices. Source worksheet: {sheet}, Table 1.",
                           category="Real sector", group="Annual GDP growth by activity", nature="rate",
                           order=(100 + n if not code else n))
    wb.close()


# --------------------------------------------------------------------------- prices
def read_annual_cpi():
    wb, path = open_workbook("annual_cpi", "Consumer-Price-Index*.xlsx", title="Annual CPI")
    if not wb:
        return
    for sheet, region in [("CPI_National", "National"), ("CPI_KTM Valley", "Kathmandu Valley"), ("CPI_Terai", "Terai"),
                          ("CPI_Hills", "Hills"), ("CPI_Mountain", "Mountain")]:
        if sheet not in wb.sheetnames:
            continue
        rows = sheet_rows(wb[sheet])
        specs = [(2, "Overall CPI", "Index"), (3, "Food and beverages CPI", "Index"), (4, "Non-food and services CPI", "Index")]
        if sheet == "CPI_National":
            specs += [(5, "Overall CPI inflation", "Percent"), (6, "Food and beverages CPI inflation", "Percent"),
                      (7, "Non-food and services CPI inflation", "Percent")]
        for col, label, unit in specs:
            obs = []
            for r in rows[4:]:
                fy = clean(cell(r, 1))
                d, val = annual_date(fy), number(cell(r, col))
                if d and val is not None:
                    obs.append({"date": d, "period": fy_label(fy_start(fy)), "fiscal_year": fy_label(fy_start(fy)), "value": val})
            add_series(f"annual_cpi_{slug(region)}__{slug(label)}", f"{label}, annual: {region}", unit, "Annual", obs, path.name,
                       "Annual average CPI, base year 2023/24 = 100. Inflation rates are NRB-published annual percentage changes.",
                       category="Prices", group="Consumer prices (annual)", nature="rate" if unit == "Percent" else "index")
    wb.close()


def read_monthly_cpi(wb, path):
    if "CPI" not in wb.sheetnames:
        warnings.append(f"{path.name}: worksheet CPI not found; monthly CPI was not built.")
        return
    groups = [(2, "overall", "Overall"), (4, "food_and_beverages", "Food and beverages"), (6, "non_food_and_services", "Non-food and services")]
    index_old = {g: [] for _, g, _ in groups}   # base 2014/15 = 100
    index_new = {g: [] for _, g, _ in groups}   # base 2023/24 = 100
    change = {g: [] for _, g, _ in groups}
    start, rebased = None, False
    for r in wb["CPI"].iter_rows(max_col=8, values_only=True):
        head = clean(r[0])
        if re.search(r"base year\s*2023/24", head, re.I):
            rebased = True
            continue
        if fy_start(head):
            start = fy_start(head)
            continue
        month = nepali_month_end(head)
        if not start or not month:
            continue
        d = fy_month_date(start, month)
        base = {"date": d, "period": d[:7], "fiscal_year": fy_label(start)}
        for col, g, _ in groups:
            idx, pct = number(cell(r, col)), number(cell(r, col + 1))
            if idx is not None:
                (index_new if rebased else index_old)[g].append(base | {"value": idx})
            if pct is not None:
                change[g].append(base | {"value": pct})
    for col, g, shown in groups:
        # Splice the 2014/15-base history onto the 2023/24 base: the new base year averages 100 by definition.
        base_year = [o["value"] for o in index_old[g] if o["fiscal_year"] == "2023/24"]
        spliced, note = list(index_new[g]), "Monthly CPI, base year 2023/24 = 100."
        if index_new[g] and len(base_year) == 12:
            factor = 100.0 / (sum(base_year) / 12.0)
            spliced = [o | {"value": round(o["value"] * factor, 4)} for o in index_old[g]] + index_new[g]
            note = ("Monthly CPI on base year 2023/24 = 100. Observations before mid-August 2024 were published on base "
                    f"2014/15 = 100 and are rescaled by {factor:.5f} so that 2023/24 averages 100; the published "
                    "year-on-year rates are kept in the separate inflation series.")
        elif not index_new[g]:
            spliced, note = list(index_old[g]), "Monthly CPI, base year 2014/15 = 100."
        else:
            warnings.append(f"monthly_cpi__{g}_index: 2023/24 is incomplete on the old base; only the rebased observations were kept.")
        add_series(f"monthly_cpi__{g}_index", f"Consumer price index: {shown}", "Index", "Monthly", spliced, path.name, note,
                   category="Prices", group="Consumer prices", nature="index", order=10 + col)
        add_series(f"monthly_cpi__{g}_inflation", f"CPI inflation, year-on-year: {shown}", "Percent", "Monthly", change[g], path.name,
                   "Year-on-year percentage change in the monthly CPI as published by NRB.",
                   category="Prices", group="Consumer prices", nature="rate", order=col)


def read_monthly_wpi(wb, path):
    if "WPI" not in wb.sheetnames:
        warnings.append(f"{path.name}: worksheet WPI not found; monthly WPI was not built.")
        return
    rows = sheet_rows(wb["WPI"])
    old = [(2, "overall", "Overall"), (4, "agricultural_commodities", "Agricultural commodities"),
           (6, "domestic_manufactured_commodities", "Domestic manufactured commodities"), (8, "imported_commodities", "Imported commodities")]
    old_index = {g: [] for _, g, _ in old}
    old_change = {g: [] for _, g, _ in old}
    new_index, new_change = [], []
    # Two tables sit side by side: columns A-I on base 1999/00, columns K-M on base 2017/18.
    for first, block in ((1, "old"), (11, "new")):
        start = None
        for r in rows[5:]:
            head = clean(cell(r, first))
            if fy_start(head):
                start = fy_start(head)
                continue
            month = nepali_month_end(head)
            if not start or not month:
                continue
            d = fy_month_date(start, month)
            base = {"date": d, "period": d[:7], "fiscal_year": fy_label(start)}
            if block == "old":
                for col, g, _ in old:
                    idx, pct = number(cell(r, col)), number(cell(r, col + 1))
                    if idx is not None:
                        old_index[g].append(base | {"value": idx})
                    if pct is not None:
                        old_change[g].append(base | {"value": pct})
            else:
                idx, pct = number(cell(r, first + 1)), number(cell(r, first + 2))
                if idx is not None:
                    new_index.append(base | {"value": idx})
                if pct is not None:
                    new_change.append(base | {"value": pct})
    common = dict(category="Prices", group="Wholesale prices")
    add_series("monthly_wpi__overall_inflation", "WPI inflation, year-on-year: Overall", "Percent", "Monthly",
               old_change["overall"] + new_change, path.name,
               "Year-on-year percentage change in the wholesale price index as published by NRB "
               "(base 1999/00 to 2015/16, base 2017/18 afterwards).", nature="rate", **common)
    add_series("monthly_wpi__overall_index", "Wholesale price index: Overall", "Index", "Monthly", new_index, path.name,
               "Monthly WPI, base year 2017/18 = 100.", nature="index", **common)
    for col, g, shown in old:
        add_series(f"monthly_wpi_1999__{g}_index", f"Wholesale price index (1999/00 base): {shown}", "Index", "Monthly",
                   old_index[g], path.name, "Monthly WPI on the discontinued base 1999/00 = 100.", nature="index",
                   category="Prices", group="Wholesale prices (1999/00 base)")
        if g != "overall":
            add_series(f"monthly_wpi_1999__{g}_inflation", f"WPI inflation (1999/00 base): {shown}", "Percent", "Monthly",
                       old_change[g], path.name, "Year-on-year change on the discontinued base 1999/00 = 100.", nature="rate",
                       category="Prices", group="Wholesale prices (1999/00 base)")


def read_swri(wb, path):
    if "SWRI" not in wb.sheetnames:
        return
    specs = [(3, "Overall salary and wage rate index"), (5, "Salary index"), (7, "Wage rate index"),
             (9, "Agricultural wage rate index"), (11, "Industrial wage rate index"), (13, "Construction wage rate index")]
    index = {c: [] for c, _ in specs}
    change = {c: [] for c, _ in specs}
    new_index, new_change = [], []
    start, rebased = None, False
    for r in wb["SWRI"].iter_rows(min_row=7, max_col=15, values_only=True):
        head = clean(r[0])
        if re.search(r"base year\s*2023/24", head, re.I):
            rebased = True
            continue
        if fy_start(head):
            start = fy_start(head)
        month = month_num(r[1])
        if not start or not month:
            continue
        d = fy_month_date(start, month)
        base = {"date": d, "fiscal_year": fy_label(start)}
        if rebased:
            period = f"{fy_label(start)} Q{fiscal_quarter(month)}"
            if number(r[2]) is not None:
                new_index.append(base | {"period": period, "value": number(r[2])})
            if number(r[3]) is not None:
                new_change.append(base | {"period": period, "value": number(r[3])})
            continue
        for c, _ in specs:
            idx, pct = number(cell(r, c)), number(cell(r, c + 1))
            if idx is not None:
                index[c].append(base | {"period": d[:7], "value": idx})
            if pct is not None:
                change[c].append(base | {"period": d[:7], "value": pct})
    for c, label in specs:
        add_series("monthly_swri__" + slug(label), label + " (2004/05 base)", "Index", "Monthly", index[c], path.name,
                   "NRB salary and wage rate index, base year 2004/05 = 100. Discontinued after mid-July 2024.",
                   category="Prices", group="Salary and wage rates", nature="index")
        add_series("monthly_swri__" + slug(label) + "_change", label.replace(" index", "") + " growth, year-on-year (2004/05 base)",
                   "Percent", "Monthly", change[c], path.name,
                   "Year-on-year percentage change in the 2004/05-base salary and wage rate index.",
                   category="Prices", group="Salary and wage rates", nature="rate")
    add_series("quarterly_swri__overall_index", "Salary and wage rate index: Overall (2023/24 base)", "Index", "Quarterly",
               new_index, path.name, "NRB salary and wage rate index, base year 2023/24 = 100, published quarterly.",
               category="Prices", group="Salary and wage rates", nature="index")
    add_series("quarterly_swri__overall_change", "Salary and wage rate growth, year-on-year: Overall (2023/24 base)", "Percent",
               "Quarterly", new_change, path.name, "Year-on-year percentage change in the 2023/24-base index.",
               category="Prices", group="Salary and wage rates", nature="rate")


def read_monthly_prices():
    wb, path = open_workbook("monthly_prices", "Price-Monthly*.xlsx", title="Monthly prices")
    if not wb:
        return
    read_monthly_cpi(wb, path)
    read_monthly_wpi(wb, path)
    read_swri(wb, path)
    wb.close()


# --------------------------------------------------------------------------- monetary
def read_monetary_aggregates(wb, path):
    if "MA" not in wb.sheetnames:
        warnings.append(f"{path.name}: worksheet MA not found.")
        return
    specs = [("M1", "Narrow money (M1)", 3), ("M2", "Broad money (M2)", 5),
             ("private_credit", "Private sector credit", 7), ("bfi_deposits", "Deposits of banks and financial institutions", 9)]
    levels = {k: [] for k, *_ in specs}
    growth = {k: [] for k, *_ in specs}
    year, first_block = None, True
    for r in wb["MA"].iter_rows(min_row=4, max_col=10, values_only=True):
        y = number(r[0])
        if y is not None and 1900 < y < 2200:
            year, first_block = int(y), False
        month = month_num(r[1])
        if not month:
            continue
        # The first rows (mid-Aug to mid-Dec) precede the first printed calendar year.
        obs_year = 1997 if first_block else year
        d = mid_month(obs_year, month)
        for key, _, col in specs:
            v, g = number(cell(r, col)), number(cell(r, col + 1))
            if v is not None:
                levels[key].append({"date": d, "period": d[:7], "value": v})
            if g is not None:
                growth[key].append({"date": d, "period": d[:7], "value": g})
    for n, (key, label, _) in enumerate(specs):
        add_series("monetary_" + key, label, "NPR million", "Monthly", levels[key], path.name,
                   "End-of-month stock from the Monetary Aggregates worksheet.",
                   category="Monetary", group="Monetary aggregates", nature="stock", order=n)
        add_series(f"monetary_{key}_growth_yoy", label + " growth, year-on-year", "Percent", "Monthly", growth[key], path.name,
                   "Year-on-year growth rate as reported by NRB.", category="Monetary", group="Monetary aggregates",
                   nature="rate", order=10 + n)


def survey_date(v):
    """Column header of a survey worksheet -> mid-month date. Headers carrying extra text are skipped."""
    if isinstance(v, (datetime, date)):
        return mid_month(v.year, v.month)
    s = clean(v)
    m = re.fullmatch(r"([A-Za-z]{3,9})[-\s]+(\d{2,4})", s)
    if not m:
        return None
    month = MONTHS.get(m.group(1).lower()[:3])
    year = int(m.group(2))
    if year < 100:
        year += 2000 if year < 80 else 1900
    return mid_month(year, month) if month else None


ROMAN = {"i", "ii", "iii", "iv", "v", "vi", "vii"}
SURVEY_GENERIC = {"government", "non-government", "deposits", "other", "principal", "interest accrued"}
SURVEYS = [
    ("DCS", "dcs", "Monetary survey", "monetary survey", "Depository Corporation Survey (NRB and other depository corporations consolidated)."),
    ("CBS", "cbs", "Central bank survey", "NRB", "Central Bank Survey (balance sheet of Nepal Rastra Bank)."),
    ("ODC", "odc", "Banks and financial institutions", "BFIs", "Other Depository Corporations Survey (commercial banks, development banks and finance companies)."),
]


def survey_level(raw: str, last_letter: str):
    """Depth of a survey row from its numbering: 1., 1.1, a., i. or unnumbered."""
    s = raw.strip()
    m = re.match(r"^(\d+)\.(\d+)\.?\s*(.*)$", s)
    if m:
        return 2, m.group(3), None
    m = re.match(r"^(\d+)\.\s*(.*)$", s)
    if m:
        return 1, m.group(2), None
    m = re.match(r"^([a-z]{1,3})\.\s*(.*)$", s)
    if m:
        token = m.group(1)
        follows_letter = len(token) == 1 and last_letter and ord(token) == ord(last_letter) + 1
        if token in ROMAN and not follows_letter:
            return 4, m.group(2), None
        if len(token) == 1:
            return 3, m.group(2), token
    return None, s, None


def read_monetary_surveys(wb, path):
    for sheet, prefix, group, suffix, about in SURVEYS:
        if sheet not in wb.sheetnames:
            warnings.append(f"{path.name}: worksheet {sheet} not found.")
            continue
        rows = sheet_rows(wb[sheet])
        header = next((i for i, r in enumerate(rows[:8]) if sum(1 for v in r if isinstance(v, (datetime, date))) > 10), None)
        if header is None:
            warnings.append(f"{path.name}: date header not found in worksheet {sheet}.")
            continue
        dates = {c: survey_date(v) for c, v in enumerate(rows[header], start=1) if c >= 3}
        dates = {c: d for c, d in dates.items() if d}
        latest = {d: c for c, d in dates.items()}
        if len(latest) != len(dates):
            repeated = sorted({d[:7] for c, d in dates.items() if latest[d] != c})
            warnings.append(f"{path.name}: worksheet {sheet} has two columns for {', '.join(repeated)}; the later column was kept.")
            dates = {c: d for d, c in latest.items()}
            dates = dict(sorted(dates.items()))
        items, stack, last_letter = [], {}, ""
        for r in rows[header + 1:]:
            raw = str(cell(r, 2)) if cell(r, 2) is not None else ""
            if not raw.strip():
                continue
            if re.match(r"\s*change in net foreign assets", raw, re.I):
                break       # reconciliation tables below the survey are not part of it
            values = {c: number(cell(r, c)) for c in dates}
            if not any(v is not None for v in values.values()):
                continue
            level, name, letter = survey_level(raw, last_letter)
            if level is None:
                level = 1 if re.search(r"assets\s*=\s*liabilities", name, re.I) else max(stack, default=0) + 1
            if letter:
                last_letter = letter
            elif level <= 2:
                last_letter = ""
            stack = {k: v for k, v in stack.items() if k < level}
            parent = stack[max(stack)] if stack else None
            name = tidy(name)
            stack[level] = name
            items.append((name, parent, values))
        counts = Counter(name for name, _, _ in items)
        for n, (name, parent, values) in enumerate(items):
            qualified = parent and (counts[name] > 1 or name.lower() in SURVEY_GENERIC)
            sid = f"{prefix}__{slug(parent + ' ' + name) if qualified else slug(name)}"
            shown = f"{parent}: {lower_first(name)}" if qualified else name
            obs = [{"date": d, "period": d[:7], "value": values[c]} for c, d in dates.items()]
            add_series(sid, f"{shown} ({suffix})", "NPR million", "Monthly", obs, path.name,
                       about + " End-of-month stock as published. Observations before 2012 follow an earlier compilation "
                       "and differ from the Monetary Aggregates worksheet; from July 2021 the survey is on a residency basis.",
                       category="Monetary", group=group, nature="stock", order=n)


def read_monetary():
    wb, path = open_workbook("monetary_survey", "Monetary-survey*.xlsx", title="Monetary survey")
    if not wb:
        return
    read_monetary_aggregates(wb, path)
    read_monetary_surveys(wb, path)
    wb.close()


# --------------------------------------------------------------------------- financial sector
MONTH_FY_TABLES = {
    # sheet title keyword -> (id prefix, group, unit, nature, scale)
    "Credit, Deposit Ratios": ("bank_ratio", "Credit and deposit ratios", "Percent", "rate", 1),
    "Liquidity & Capital Adequacy": ("bank_ratio", "Liquidity and capital adequacy", "Percent", "rate", 1),
    "Financial Access": ("bank_access", "Financial access", "Number", "stock", 1),
    "Interest Rate of Commercial Banks": ("bank_rate", "Interest rates", "Percent", "rate", 1),
}
YM_TABLES = {
    "Deposits of A, B, C": ("bank_deposits", "Deposits by type", "NPR million", "stock", 1),
    "Base Rate": ("bank_rate", "Interest rates", "Percent", "rate", 100),
    "Spread Rate": ("bank_rate", "Interest rates", "Percent", "rate", 100),
}
BS_QUARTER_END = {3: (7, -57), 6: (10, -57), 9: (1, -56), 12: (4, -56)}   # BS month -> (AD month, year shift)
BANK_LABELS = {
    "Total Deposit/GDP": "Deposits to GDP", "Total Credit/GDP": "Credit to GDP", "Total Credit/Total Deposit": "Credit to deposit ratio",
    "NPL/ Total Loan": "Non-performing loans to total loans", "Deprived Sector Loan/ Total Loan": "Deprived sector loans to total loans",
    "Cash & Bank Balance/Total Deposit": "Cash and bank balance to deposits", "Total Liquid Assets/Total Deposit": "Liquid assets to deposits",
    "Core Capital/RWA": "Core capital to risk-weighted assets", "Total Capital/RWA": "Total capital to risk-weighted assets",
    "Weighted Average Interest Rate on Deposit": "Weighted average deposit rate", "Saving Deposit": "Saving deposit rate",
    "Fixed Deposit": "Fixed deposit rate", "Call Deposit": "Call deposit rate",
    "Weighted Average Interest Rate on Credit": "Weighted average lending rate",
    "Base Rate": "Base rate", "Spread Rate": "Interest rate spread",
    "Total Deposits": "Deposits of BFIs: total", "Savings": "Deposits of BFIs: saving", "Fixed": "Deposits of BFIs: fixed",
    "Call": "Deposits of BFIs: call",
}


def read_banking_statistics():
    wb, path = open_workbook("monthly_statistics", "*Publish*.xlsx", title="NRB banking and financial statistics")
    if not wb:
        return
    built = 0
    for ws in wb.worksheets:
        rows = sheet_rows(ws)
        title = " ".join(clean(v) for r in rows[:3] for v in r if v is not None)
        coverage = "commercial banks" if "Commercial Banks" in title else "class A, B and C banks and financial institutions"
        header = next((i for i, r in enumerate(rows[:6]) if clean(cell(r, 2)) == "Fiscal Year"), None)
        if header is None:
            continue
        spec = next((v for k, v in MONTH_FY_TABLES.items() if k in title), None)
        ym = next((v for k, v in YM_TABLES.items() if k in title), None)
        npl = "NPL of A, B and C" in title
        if not (spec or ym or npl):
            continue
        first = 4 if spec else 3
        cols = {c: clean(v) for c, v in enumerate(rows[header], start=1) if c >= first and clean(v)}
        data = {c: [] for c in cols}
        start = None
        for r in rows[header + 1:]:
            key = clean(cell(r, 2))
            if spec:
                if fy_start(key):
                    start = fy_start(key)
                month = month_num(cell(r, 3))
                if not start or not month:
                    continue
                d = fy_month_date(start, month)
                period = d[:7]
            else:
                m = re.fullmatch(r"(\d{4})-(\d{2})", key)
                if not m:
                    continue
                y, mo = int(m.group(1)), int(m.group(2))
                if npl:
                    if mo not in BS_QUARTER_END:
                        continue
                    ad_month, shift = BS_QUARTER_END[mo]
                    d = mid_month(y + shift, ad_month)
                    fy0 = y + shift if ad_month >= 8 else y + shift - 1
                    period = f"{fy_label(fy0)} Q{fiscal_quarter(ad_month)}"
                else:
                    d, period = mid_month(y, mo), key
            for c in cols:
                v = number(cell(r, c))
                if v is not None:
                    data[c].append({"date": d, "period": period, "value": v})
        for n, (c, head) in enumerate(cols.items()):
            if npl:
                prefix, group, unit, nature, scale = "bank_npl", "Non-performing loans", "Percent", "rate", 100
                label = "Non-performing loan ratio: " + ("all classes" if head == "Aggregate" else f"class {head}")
                sid, frequency = f"bank_npl__{'aggregate' if head == 'Aggregate' else 'class_' + slug(head)}", "Quarterly"
            else:
                prefix, group, unit, nature, scale = spec or ym
                label = BANK_LABELS.get(head, tidy(head))
                sid, frequency = f"{prefix}__{slug(label)}", "Monthly"
            obs = [o | {"value": o["value"] * scale} for o in data[c]]
            shown = label if label.startswith("Deposits of BFIs") else f"{label} ({'commercial banks' if coverage == 'commercial banks' else 'BFIs'})"
            if add_series(sid, shown, unit, frequency, obs,
                          path.name, f"NRB Banking and Financial Statistics, {clean(title)[:110]}; coverage: {coverage}.",
                          category="Financial sector", group=group, nature=nature, order=n):
                built += 1
    wb.close()
    if not built:
        warnings.append(f"{path.name}: no banking time-series tables were recognised; the workbook layout needs review.")


# --------------------------------------------------------------------------- fiscal
GBO_SECTIONS = [
    (r"^sanctioned expenditure$", "sanctioned"), (r"^unspent government balance$", "unspent"),
    (r"^expenditure from freeze accounts?$", "freeze"),
    (r"^(actual )?expend[iu]ture( of budget)?$", "expenditure"), (r"^total expenditure$", "expenditure_total"),
    (r"^(total )?resources$", "resources"), (r"^deficits?\s*/?\s*surplus$", "balance"),
    (r"^sources of financing( deficit)?$", "financing"),
    (r"^total resources available to the federal government", "post"),
]
GBO_SUBHEADS = {"regular": "regular", "development": "development", "recurrent": "recurrent", "capital": "capital",
                "financial": "financial", "principal repayment": "principal_repayment", "others freeze account": "freeze"}
GBO_RESOURCES = [
    (r"^revenue and grants$", "revenue_and_grants", "Revenue and grants"), (r"^revenue$", "revenue", "Revenue"),
    (r"^federal government$", "revenue_federal", "Revenue: federal government"),
    (r"^province and local govt", "revenue_transferable", "Revenue: transferable to provinces and local governments"),
    (r"^foreign (cash )?grants$", "foreign_grants", "Foreign grants"),
    (r"^non\s?budgetary receipts,?\s?net$", "non_budgetary_receipts", "Non-budgetary receipts, net"),
    (r"^other receipts$", "other_receipts", "Other receipts"), (r"^others$", "other_resources", "Other resources"),
    (r"^vat\b", "vat_fund_account", "VAT fund account"), (r"^customs?( fund account)?$", "customs_fund_account", "Customs fund account"),
    (r"^reconstruction fund account$", "reconstruction_fund_account", "Reconstruction fund account"),
    (r"^local authorit(y|ies) accounts?", "local_authority_accounts", "Local authority accounts"),
]
GBO_FINANCING = [
    (r"^internal loans$", "internal_loans", "Internal loans (net)"),
    (r"^(government bonds and securities|domestic borrowings?)$", "domestic_borrowing", "Domestic borrowing"),
    (r"^treasury bills$", "treasury_bills", "Domestic borrowing: treasury bills"),
    (r"^development bonds$", "development_bonds", "Domestic borrowing: development bonds"),
    (r"^national savings? certificates$", "national_saving_certificates", "Domestic borrowing: national saving certificates"),
    (r"^citizen savings? certificates$", "citizen_saving_certificates", "Domestic borrowing: citizen saving certificates"),
    (r"^foreign employment bond$", "foreign_employment_bond", "Domestic borrowing: foreign employment bond"),
    (r"^overdrafts$", "overdrafts", "Overdrafts"), (r"^others$", "financing_others", "Other internal financing"),
    (r"^princip(al|le) refund and share divestment$", "principal_refund_and_share_divestment", "Principal refund and share divestment"),
    (r"^foreign (cash )?loans$", "foreign_loans", "Foreign loans"),
]
GBO_POST = [
    (r"^province government expenditure$", "province_expenditure", "Province government expenditure", "flow"),
    (r"^province government resources$", "province_resources", "Province government resources", "flow"),
    (r"^change in balance of local government$", "local_government_balance_change", "Change in balance of local governments", "flow"),
    (r"^cash balance of general government$", "cash_balance_general_government", "Cash balance of general government", "stock"),
]
GBO_EXPENDITURE_LABELS = {
    "regular": "Regular expenditure", "development": "Development expenditure", "recurrent": "Recurrent expenditure",
    "capital": "Capital expenditure", "financial": "Financial expenditure (financing provision)",
    "principal_repayment": "Principal repayment", "freeze": "Expenditure from freeze accounts",
}
GBO_SOURCE_OF_FUNDS = {"domestic resources": "domestic resources", "foreign loans": "foreign loans", "foreign grants": "foreign grants"}


def gbo_norm(label: str):
    """Normalise a budgetary-operations row label and report whether it was an a./b./c. sub-item."""
    s = clean(label).lower()
    s = re.sub(r"\[[^\]]*\]", "", s)
    s = re.sub(r"\(\s*[-+]\s*\)", " ", s)                       # Deficit(-) Surplus(+)
    s = re.sub(r"\bv\s*\.\s*a\s*\.\s*t\s*\.?", "vat ", s)
    sub_item = bool(re.match(r"^[a-c]\s*\.", s))
    s = re.sub(r"^(\(?[ivx]+\)|[ivx]+\.[a-z]\.|[ivx]+\.|\d+(\.\d+)*\.?|[a-d]\s*\.)\s*", "", s)   # (i), i.a., ii., 2.1, a.
    s = re.sub(r"[*#@+]+", " ", s)
    s = s.replace("'", "").replace("’", "")
    s = re.sub(r"[()]", " ", s)
    s = re.sub(r"non\s*-\s*budgetary", "non budgetary", s)
    return re.sub(r"\s+", " ", s).strip(" ,:"), sub_item


def read_gbo():
    wb, path = open_workbook("government_budgetary_operation", "Government-budgetary-operation*.xlsx",
                             title="Government budgetary operations")
    if not wb:
        return
    cumulative = defaultdict(dict)       # id -> {(fy_start, month): value}
    meta = {}                            # id -> (label, nature, order)

    def put(sid, label, nature, order, fy, month, value):
        meta.setdefault(sid, (label, nature, order))
        cumulative[sid].setdefault((fy, month), value)

    for ws in wb.worksheets:
        rows = sheet_rows(ws)
        header = next((i for i, r in enumerate(rows[:12]) if sum(1 for v in r if month_num(v)) >= 3), None)
        if header is None or header == 0:
            continue
        columns, current = [], None
        for c in range(2, len(rows[header]) + 1):
            fy = fy_start(cell(rows[header - 1], c))
            if fy:
                current = fy
            m = month_num(cell(rows[header], c))
            if m and current:
                columns.append((c, current, m))
        if not columns:
            continue
        section, sub = None, None
        for r in rows[header + 1:]:
            raw = cell(r, 1)
            if raw is None or not str(raw).strip():
                continue
            name, sub_item = gbo_norm(str(raw))
            values = [(fy, m, number(cell(r, c))) for c, fy, m in columns]
            values = [(fy, m, v) for fy, m, v in values if v is not None]
            if not values:
                continue
            hit = None if sub_item else next((sec for pattern, sec in GBO_SECTIONS if re.search(pattern, name)), None)
            target = None
            if hit:
                sub = None
                if hit == "expenditure_total":
                    # From 2017/18 the total heads the breakdown; before that it closes the expenditure block.
                    section = "expenditure"
                    target = ("total_expenditure", "Total expenditure", "flow", 0, True)
                elif hit == "expenditure":
                    section = hit
                    target = ("total_expenditure", "Total expenditure", "flow", 0, False)
                elif hit == "freeze":
                    section = hit
                    target = ("freeze_account_expenditure", GBO_EXPENDITURE_LABELS["freeze"], "flow", 8, False)
                elif hit == "resources":
                    section = hit
                    target = ("total_resources", "Total resources", "flow", 20, False)
                elif hit == "balance":
                    section = hit
                    target = ("deficit_surplus", "Budget deficit (-) or surplus (+)", "flow", 40, False)
                elif hit == "financing":
                    section = hit
                    target = ("financing", "Sources of financing", "flow", 50, False)
                else:
                    section = hit
            elif section == "expenditure":
                key = re.sub(r"[^a-z ]", "", name).strip()
                if not sub_item and key in GBO_SUBHEADS:
                    sub = GBO_SUBHEADS[key]
                    order = list(GBO_EXPENDITURE_LABELS).index(sub) + 1
                    sid = "freeze_account_expenditure" if sub == "freeze" else f"{sub}_expenditure" if sub != "principal_repayment" else sub
                    target = (sid, GBO_EXPENDITURE_LABELS[sub], "flow", order, False)
                elif sub_item and sub in {"recurrent", "capital", "financial"} and name in GBO_SOURCE_OF_FUNDS:
                    order = 10 + 3 * ["recurrent", "capital", "financial"].index(sub) + list(GBO_SOURCE_OF_FUNDS).index(name)
                    target = (f"{sub}_expenditure__{slug(name)}", f"{GBO_EXPENDITURE_LABELS[sub].split(' (')[0]}: from {name}", "flow", order, False)
            elif section == "resources" and not sub_item:
                hit2 = next(((sid, label, n) for n, (pattern, sid, label) in enumerate(GBO_RESOURCES) if re.search(pattern, name)), None)
                if hit2:
                    target = (hit2[0], hit2[1], "flow", 21 + hit2[2], False)
            elif section == "financing":
                hit2 = next(((sid, label, n) for n, (pattern, sid, label) in enumerate(GBO_FINANCING) if re.search(pattern, name)), None)
                if hit2:
                    target = (hit2[0], hit2[1], "flow", 51 + hit2[2], False)
            if target is None and section in {"post", "financing", "balance"} and not sub_item:
                hit2 = next(((sid, label, nature, n) for n, (pattern, sid, label, nature) in enumerate(GBO_POST) if re.search(pattern, name)), None)
                if hit2:
                    section = "post"
                    target = (hit2[0], hit2[1], hit2[2], 70 + hit2[3], False)
            if not target:
                continue
            sid, label, nature, order, override = target
            for fy, m, v in values:
                if override:
                    meta.setdefault("gbo__" + sid, (label, nature, order))
                    cumulative["gbo__" + sid][(fy, m)] = v
                else:
                    put("gbo__" + sid, label, nature, order, fy, m, v)

    # Recurrent, capital and financial rows are published as zeros in recent years: drop those years.
    for sid in list(cumulative):
        if re.fullmatch(r"gbo__(recurrent|capital|financial)_expenditure(__.*)?", sid):
            by_year = defaultdict(list)
            for (fy, m), v in cumulative[sid].items():
                by_year[fy].append(v)
            # A year with at most one non-zero month carries no monthly breakdown (only the year-end total, if that).
            dead = {fy for fy, vals in by_year.items() if len(vals) >= 6 and sum(1 for v in vals if v != 0) <= 1}
            cumulative[sid] = {k: v for k, v in cumulative[sid].items() if k[0] not in dead}
    for sid, points in cumulative.items():
        label, nature, order = meta[sid]
        obs, prev = [], {}
        for (fy, m) in sorted(points, key=lambda k: (k[0], (k[1] - 8) % 12)):
            v = points[(fy, m)]
            value = v if nature == "stock" else v - prev.get(fy, 0.0)
            prev[fy] = v
            obs.append({"date": fy_month_date(fy, m), "period": fy_month_date(fy, m)[:7], "fiscal_year": fy_label(fy), "value": round(value, 4)})
        note = ("End-of-month position, as published." if nature == "stock" else
                "Monthly flow obtained by differencing the published cumulative fiscal-year-to-date figures (cash basis). "
                "Definitions and coverage changed over time; from 2019/20 revenue includes the share transferable to "
                "provinces and local governments, and expenditure covers the federal government. Fiscal years for which "
                "only a year-end total was published are omitted from the recurrent, capital and financial breakdown.")
        add_series(sid, label, "NPR million", "Monthly", obs, path.name, note, category="Fiscal",
                   group=("Expenditure" if order < 20 else "Resources" if order < 40 else "Balance and financing" if order < 70 else "Sub-national and cash position"),
                   nature=nature, order=order)
    wb.close()


# --------------------------------------------------------------------------- external
BOP_GENERIC = {"business", "personal", "other", "health-related", "education-related", "nrb", "drawings", "repayments",
               "general government", "other sectors", "interest", "debt instruments", "securities", "other claims",
               "financial derivatives", "deposit-taking corporations, except the nrb"}


def read_bop():
    wb, path = open_workbook("balance_of_payments_bpm6", "Balance-of-Payments-BPM6*.xlsx", title="Balance of payments (BPM6)")
    if not wb:
        return
    rows = sheet_rows(wb[wb.sheetnames[0]])
    fy_row = next((i for i, r in enumerate(rows[:8]) if sum(1 for v in r if fy_start(v)) >= 1 and clean(cell(r, 2)).lower().startswith("particular")), None)
    if fy_row is None:
        warnings.append(f"{path.name}: balance-of-payments header not found.")
        wb.close()
        return
    month_row, measure_row = rows[fy_row + 1], rows[fy_row + 2]
    columns, current, month = [], None, None
    for c in range(3, len(measure_row) + 1):
        fy = fy_start(cell(rows[fy_row], c))
        if fy:
            current = fy
        m = month_num(cell(month_row, c))
        if m:
            month = m
        measure = clean(cell(measure_row, c)).lower()
        if current and month and measure in {"credit", "debit", "net"}:
            columns.append((c, current, month, measure))
    items, stack = [], []
    for r in rows[fy_row + 3:]:
        code, name = clean(cell(r, 1)), clean(cell(r, 2))
        if not name:
            continue
        depth = len([p for p in code.split(".") if p]) if code else 0
        if depth:
            stack = [s for s in stack if s[0] < depth]
        ancestors = [s[1] for s in stack] if depth else []
        if depth:
            stack.append((depth, name))
        values = {(fy, m, measure): number(cell(r, c)) for c, fy, m, measure in columns}
        if any(v is not None for v in values.values()):
            items.append((name, ancestors, values))

    def strip(text):
        text = re.sub(r"^O/W\s+", "", text).strip()
        return re.sub(r"\s*\((balance from[^)]*|Current transfers between[^)]*|Capital transfers\s*|Net incurrence of liabilities"
                      r"|other than reserves|F\d+)\)?", "", text).strip()

    # Qualify repeated names (Direct investment, NRB, Drawings ...) with as many ancestors as it takes to be unique.
    paths = []
    for name, ancestors, _ in items:
        used = 0
        while True:
            path_key = tuple(a.lower() for a in ancestors[len(ancestors) - used:]) + (name.lower(),)
            clash = sum(1 for n2, a2, _ in items
                        if tuple(a.lower() for a in a2[len(a2) - used:] if used) + (n2.lower(),) == path_key and len(a2) >= used)
            if clash <= 1 or used >= len(ancestors):
                break
            used += 1
        paths.append(used)
    shown_counts = Counter(strip(name).lower() for name, _, _ in items)
    major = {"current account": "Current account", "capital account": "Capital account", "financial account": "Financial account"}
    account = "Current account"
    for n, (name, ancestors, values) in enumerate(items):
        account = next((v for k, v in major.items() if name.lower().startswith(k)), account)
        group = "Balances and reserves" if name.lower().startswith(("net errors", "changes in reserve", "net lending")) else account
        used, shown = paths[n], strip(name)
        base = slug(" ".join(ancestors[len(ancestors) - used:] + [name]) if used else name)
        repeated = shown_counts[shown.lower()] > 1 or shown.lower() in BOP_GENERIC
        context = ancestors[len(ancestors) - used:] if used else (ancestors[-1:] if repeated else [])
        parts = [tidy(strip(a)) for a in context] + [tidy(shown)]
        label = ": ".join([parts[0]] + [lower_first(p) for p in parts[1:]])
        if name.lower().startswith("net lending"):
            label = "Net lending (+) / borrowing (-): " + ("current and capital account" if "current" in name.lower() else "financial account")
        for measure in ("credit", "debit", "net"):
            points = {(fy, m): v for (fy, m, ms), v in values.items() if ms == measure and v is not None}
            obs, prev = [], {}
            for (fy, m) in sorted(points, key=lambda k: (k[0], (k[1] - 8) % 12)):
                v = points[(fy, m)]
                obs.append({"date": fy_month_date(fy, m), "period": fy_month_date(fy, m)[:7], "fiscal_year": fy_label(fy),
                            "value": round(v - prev.get(fy, 0.0), 4)})
                prev[fy] = v
            add_series(f"bop_{base}_{measure}", f"{label} ({measure})", "NPR million", "Monthly", obs, path.name,
                       "Balance of payments, BPM6 presentation. Monthly flow obtained by differencing the published "
                       "cumulative fiscal-year-to-date figures.", category="External", group=group, nature="flow",
                       order=n * 3 + ("credit", "debit", "net").index(measure))
    wb.close()


# --------------------------------------------------------------------------- output
METHODOLOGY = {
    "dates": "Monthly observations are dated on the 15th of the Gregorian month in which the Nepali month ends "
             "(mid-August is the end of Shrawan, the first month of the fiscal year). Quarterly GDP is dated on the first day "
             "of the quarter; annual observations on 1 July of the year in which the fiscal year ends.",
    "fiscal_and_bop": "Government budgetary operations and the balance of payments are published as cumulative "
                      "fiscal-year-to-date figures. They are differenced within each fiscal year to obtain monthly flows; "
                      "the first month equals the first cumulative figure and negative revisions are retained.",
    "gdp": "Quarterly GDP keeps the four NRB tables apart: unadjusted year-on-year growth, seasonally adjusted "
           "quarter-on-quarter growth, and unadjusted and seasonally adjusted levels at 2010/11 basic prices.",
    "prices": "Monthly CPI is on base 2023/24 = 100; observations published on base 2014/15 = 100 are rescaled so that "
              "2023/24 averages 100. Year-on-year inflation rates are kept exactly as published.",
    "monetary": "Monetary, central bank and banking series are end-of-month stocks, kept as published. Growth rates in the "
                "Monetary Aggregates worksheet are NRB-reported.",
    "units": "NPR million unless stated; ratios, rates and growth are in percent.",
}


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    read_quarterly_gdp()
    read_annual_national_accounts()
    read_annual_cpi()
    read_monthly_prices()
    read_monetary()
    read_banking_statistics()
    read_gbo()
    read_bop()
    catalog = [{"id": k, "indicator": v["label"], "frequency": v["frequency"], "unit": v["unit"], "category": v["category"],
                "group": v["group"], "nature": v["nature"], "order": v["order"], "observations": len(v["observations"]),
                "start": v["observations"][0]["date"], "end": v["observations"][-1]["date"], "source": v["source"],
                "note": v["note"]} for k, v in series.items()]
    payload = {"title": "Nepal Macroeconomic Database", "version": 2,
               "generated_utc": datetime.now(timezone.utc).isoformat(),
               "sources": [{"name": "Nepal Rastra Bank", "url": "https://www.nrb.org.np/database-on-nepalese-economy/",
                            "workbooks": used_workbooks}],
               "series": series, "catalog": catalog, "warnings": warnings, "methodology": METHODOLOGY}
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    # A small companion file (no observations) that the dashboard loads first for navigation and search.
    CATALOG_OUT.write_text(json.dumps({k: v for k, v in payload.items() if k != "series"}, ensure_ascii=False,
                                      separators=(",", ":")), encoding="utf-8")
    print(f"Built {OUT}: {len(series)} series, {sum(len(x['observations']) for x in series.values()):,} observations")
    for category, count in Counter(v["category"] for v in series.values()).most_common():
        print(f"  {category}: {count}")
    for w in warnings:
        print("WARNING:", w)
    if not series:
        raise SystemExit("No series were generated. Check NRB workbook availability and layouts.")


if __name__ == "__main__":
    main()
