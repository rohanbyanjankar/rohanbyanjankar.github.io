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
from statistics import median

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


def parse_quarterly_gdp(wb, path):
    """The four quarterly GDP tables of one workbook: [(series id, label, unit, observations, note, group, nature, order)].

    The National Statistics Office compiles the tables and NRB republishes them later; the two workbooks hold the same
    four tables, on different worksheets, so each table is found by its printed title wherever it sits.
    """
    out, sheets = [], {name: sheet_rows(wb[name]) for name in wb.sheetnames}
    for _, table_no, key, label, unit, nature, note in GDP_TABLES:
        rows, start = None, None
        for sheet_rows_ in sheets.values():
            # The title also appears in a contents list; the table is where quarter labels follow it.
            start = next((i for i, r in enumerate(sheet_rows_) if re.match(rf"table\s*{table_no}\s*:", clean(cell(r, 1)), re.I)
                          and i + 4 < len(sheet_rows_) and any(clean(v).upper() in QUARTER_START for v in sheet_rows_[i + 3])), None)
            if start is not None:
                rows = sheet_rows_
                break
        if rows is None:
            warnings.append(f"{path.name}: Table {table_no} not found.")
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
            if not name or name.lower().startswith("note"):
                continue
            obs = [{"date": d, "period": p, "fiscal_year": fy, "value": number(cell(r, c))} for c, d, p, fy in columns]
            total = name.lower().startswith(("aggregate", "total", "qgdp", "gdp"))
            if total:
                sid, shown = f"{key}__{'aggregate' if 'growth' in key else 'total'}", "All activities"
            elif code.replace(" ", "").upper() in {"R,S,T", "R-T"}:
                sid, shown = f"{key}__r_s_t_other_services", "Other services"
            else:
                sid, shown = f"{key}__{slug(code + ' ' + name)}", name
            out.append((sid, f"{label}: {shown}", unit, obs, note, "Quarterly GDP" + (" (seasonally adjusted)" if key.endswith("_sa") else ""),
                        nature, 0 if total else 1 + order))
            order += 1
    return out


def read_quarterly_gdp():
    """Quarterly GDP from the workbook that reaches the latest quarter: NSO's own release, or NRB's copy of it."""
    found = []
    for dataset, pattern, title in (("quarterly_gdp_nso", "Quarterly-GDP-NSO*.xls*", "Quarterly GDP (National Statistics Office)"),
                                    ("quarterly_gdp_new", "Quarterly-GDP-2*.xlsx", "Quarterly GDP (NRB)")):
        path = find_workbook(dataset, pattern)
        if not path:
            continue
        try:
            wb = load_workbook(path, read_only=True, data_only=True)
            tables = parse_quarterly_gdp(wb, path)
            wb.close()
        except Exception as exc:                          # noqa: BLE001
            warnings.append(f"{path.name}: the quarterly GDP workbook could not be read ({exc}).")
            continue
        last = max((o["date"] for t in tables for o in t[3] if o["value"] is not None), default="")
        if tables:
            found.append((last, len(tables), dataset, path, tables))
    if not found:
        warnings.append("Quarterly GDP workbook is missing; its series were not built.")
        return
    # The later quarter wins; with the same quarter in both, NSO's workbook (the original) is used.
    found.sort(key=lambda f: (f[0], f[2] == "quarterly_gdp_nso"), reverse=True)
    last, _, dataset, path, tables = found[0]
    used_workbooks.append(path.name)
    origin = ("National Statistics Office, Quarterly National Accounts" if dataset == "quarterly_gdp_nso"
              else "NRB Database on the Nepalese Economy (compiled by the National Statistics Office)")
    for sid, label, unit, obs, note, group, nature, order in tables:
        add_series(sid, label, unit, "Quarterly", obs, path.name, f"{note} Source: {origin}.", category="Real sector",
                   group=group, nature=nature, order=order)
    print(f"Quarterly GDP: {path.name}, latest quarter {last}" + "".join(f"; {f[3].name} reaches {f[0]}" for f in found[1:]))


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
        read_expenditure_accounts(rows, path.name, sheet)
    wb.close()


# Tables 6 to 8 of the 2010/11-base worksheet, in the order the rows are published. Several rows share a name
# ("Goods", "Services", "Private", "GDP"), so each is identified by its place in the table, not by its name alone.
EXPENDITURE_ROWS = [
    ("grossdomesticproductgdp", "gdp", "GDP at purchasers' prices"),
    ("finalconsumptionexpenditure", "final_consumption", "Final consumption expenditure"),
    ("governmentconsumption", "government_consumption", "Government consumption"),
    ("collectiveconsumption", "government_collective_consumption", "Government consumption: collective"),
    ("individualconsumption", "government_individual_consumption", "Government consumption: individual"),
    ("privateconsumption", "private_consumption", "Private consumption"),
    ("food", "private_consumption_food", "Private consumption: food"),
    ("nonfood", "private_consumption_non_food", "Private consumption: non-food"),
    ("services", "private_consumption_services", "Private consumption: services"),
    ("nonprofitinstitutionsservinghouseholds", "npish_consumption", "Consumption of non-profit institutions serving households"),
    ("actualfinalconsumptionexpenditureofhousehold", "household_actual_consumption", "Actual final consumption of households"),
    ("grosscapitalformation", "gross_capital_formation", "Gross capital formation"),
    ("grossfixedcapitalformationgfcf", "gross_fixed_capital_formation", "Gross fixed capital formation"),
    ("generalgovernment", "gfcf_general_government", "Gross fixed capital formation: general government"),
    ("stateownedenterprises", "gfcf_state_owned_enterprises", "Gross fixed capital formation: state-owned enterprises"),
    ("private", "gfcf_private", "Gross fixed capital formation: private"),
    ("changeinstock", "change_in_stocks", "Change in stocks"),
    ("netexportsofgoodsandservices", "net_exports", "Net exports of goods and services"),
    ("imports", "imports", "Imports of goods and services"),
    ("goods", "imports_goods", "Imports of goods"),
    ("services", "imports_services", "Imports of services"),
    ("exports", "exports", "Exports of goods and services"),
    ("goods", "exports_goods", "Exports of goods"),
    ("services", "exports_services", "Exports of services"),
    ("gdp", "gdp_sum_of_components", "GDP, sum of expenditure components"),
    ("statisticaldiscrepancies", "statistical_discrepancy", "Statistical discrepancy"),
    ("statisticaldiscrepanciesas", "statistical_discrepancy_share_of_gdp", "Statistical discrepancy, share of GDP"),
]
INCOME_ROWS = [
    ("grossdomesticproductgdp", None, ""),
    ("compensationofemployees", "compensation_of_employees", "Compensation of employees"),
    ("taxeslesssubsidiesonproductionandimports", "taxes_less_subsidies_on_production_and_imports", "Taxes less subsidies on production and imports"),
    ("othertaxeslesssubsidiesonproduction", "other_taxes_less_subsidies_on_production", "Other taxes less subsidies on production"),
    ("taxeslesssubsidiesonproducts", "taxes_less_subsidies_on_products", "Taxes less subsidies on products"),
    ("operatingsurplusmixedincomegross", "operating_surplus_and_mixed_income", "Operating surplus and mixed income, gross"),
    ("primaryincomereceivable", "primary_income_receivable", "Primary income receivable from abroad"),
    ("primaryincomepayable", "primary_income_payable", "Primary income payable abroad"),
    ("grossnationalincomegni", "gross_national_income", "Gross national income"),
    ("currenttransfersreceivable", "current_transfers_receivable", "Current transfers receivable from abroad"),
    ("currenttransferspayable", "current_transfers_payable", "Current transfers payable abroad"),
    ("grossnationaldisposableincomegndi", "gross_national_disposable_income", "Gross national disposable income"),
    ("finalconsumptionexpenditure", None, ""),
    ("grossdomesticsaving", "gross_domestic_saving", "Gross domestic saving"),
    ("grossnationalsaving", "gross_national_saving", "Gross national saving"),
    ("grosscapitalformation", None, ""),
    ("lendingborrowingresourcegap", "net_lending_or_borrowing", "Net lending (+) or borrowing (-), resource gap"),
]


def read_expenditure_accounts(rows, source, sheet):
    """GDP by expenditure at current and constant prices, and national income and saving, from NSO's annual accounts."""
    squash = lambda v: re.sub(r"[^a-z]", "", clean(v).lower())
    tables = [
        (6, r"expenditure", EXPENDITURE_ROWS, "annual_gdp_expenditure_current__", "GDP by expenditure, current prices",
         "at current prices"),
        (7, r"expenditure", EXPENDITURE_ROWS, "annual_gdp_expenditure_constant__", "GDP by expenditure, constant prices",
         "at constant 2010/11 prices"),
        (8, r"disposable income|saving", INCOME_ROWS, "annual_national_income__", "National income and saving", "at current prices"),
    ]
    for number_, wanted, spec, prefix, group, basis in tables:
        start = next((i for i, r in enumerate(rows) if re.match(rf"\s*Table\s*{number_}\s*:", clean(cell(r, 2))) and re.search(wanted, clean(cell(r, 2)), re.I)), None)
        if start is None:
            warnings.append(f"{source}: Table {number_} ({group}) not found in worksheet {sheet}.")
            continue
        header = next((i for i in range(start + 1, min(start + 8, len(rows))) if sum(1 for v in rows[i] if is_ad_fiscal_year(v)) >= 5), None)
        if header is None:
            warnings.append(f"{source}: fiscal-year header not found for Table {number_} in worksheet {sheet}.")
            continue
        years = {c: fy_label(fy_start(v)) for c, v in enumerate(rows[header], start=1) if c >= 3 and is_ad_fiscal_year(v)}
        at, made, missed = 0, 0, []
        for r in rows[header + 1:header + 60]:
            name = squash(cell(r, 2))
            if not name:
                continue
            if name.startswith("rrevised") or re.match(r"\s*Table\s*\d+", clean(cell(r, 2))):
                break
            # The next expected row, or one a little further on if a row has been dropped from the table.
            hit = next((j for j in range(at, min(at + 4, len(spec))) if name == spec[j][0] or (spec[j][0].endswith("as") and name.startswith(spec[j][0]))), None)
            if hit is None:
                missed.append(clean(cell(r, 2)))
                continue
            at = hit + 1
            key, label = spec[hit][1], spec[hit][2]
            if not key:
                continue                                     # a line already carried by another table
            share = key.endswith("share_of_gdp")
            obs = [{"date": annual_date(fy), "period": fy, "fiscal_year": fy, "value": number(cell(r, c))} for c, fy in years.items()]
            if add_series(prefix + key, label + ", " + basis, "Percent" if share else "NPR million", "Annual", obs, source,
                          f"National Statistics Office annual national accounts, {basis}, as republished by NRB. Source worksheet: {sheet}, Table {number_}."
                          + (" GDP equals the sum of expenditure components plus the statistical discrepancy." if number_ in (6, 7) else ""),
                          category="Real sector", group=group, nature="rate" if share else "flow"):
                made += 1
        if missed:
            warnings.append(f"{source}: Table {number_} has rows that were not recognised and were left out ({', '.join(missed[:4])}).")
        if made < len([x for x in spec if x[1]]) - 2:
            warnings.append(f"{source}: Table {number_} gave {made} of {len([x for x in spec if x[1]])} expected series; its layout may have changed.")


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


def read_monthly_statistics_pages():
    """Monthly series by class of institution, credit by sector and product, and balance sheet lines, from the text of
    each month's Banking and Financial Statistics (kept by collect_monthly_statistics.py)."""
    import monthly_statistics as ms

    months = ms.read_all()
    if not months:
        return
    # A month is used only where it is consistent with itself, so that a file laid out differently cannot put wrong figures in a series.
    dropped = []
    for key, got in months.items():
        ind = got["indicators"]
        whole = ind.get(("branches", "all"))
        if ind and (not whole or abs(sum(ind.get(("branches", c), 0) for c in "abc") - whole) > 1):
            got["indicators"] = {}
            dropped.append(f"{key} indicators")
        for part in ("sectors", "products"):
            total = got[part].get("total")
            if got[part] and (not total or abs(sum(v for k, v in got[part].items() if k != "total") / total - 1) > 0.002):
                got[part] = {}
                dropped.append(f"{key} credit by {part[:-1]}")
        if got["sectors"] and got["products"] and abs(got["sectors"]["total"] / got["products"]["total"] - 1) > 0.0005:
            got["sectors"], got["products"] = {}, {}
            dropped.append(f"{key} credit tables")
        bal = got["balance"]
        if bal and any(bal.get((line, "all")) and abs(sum(bal.get((line, c), 0) for c in "abc") / bal[(line, "all")] - 1) > 0.005 for line in ("deposits", "total_assets")):
            got["balance"] = {}
            dropped.append(f"{key} balance sheet")
    if dropped:
        warnings.append(f"Monthly statistics: {len(dropped)} tables were left out because their parts did not add up ({', '.join(dropped[:8])}{'…' if len(dropped) > 8 else ''}).")
    source = "Banking-and-Financial-Statistics-monthly.pdf"
    span = f"read from each month's file, {min(months)} to {max(months)} in the Bikram Sambat calendar ({len(months)} months so far; earlier months are added as they are read)"
    base = "NRB Banking and Financial Statistics (monthly), "

    def rows(pick):
        out = []
        for key, got in sorted(months.items()):
            v = pick(got)
            if v is not None:
                d = ms.month_date(key)
                out.append({"date": d, "period": d[:7], "value": v})
        return out

    quarterly = " NRB updates this ratio at the end of each quarter; the months in between repeat it."
    existing = {"deposits_to_gdp", "credit_to_gdp", "credit_to_deposit_ratio", "npl", "deprived_sector_loans", "cash_and_bank_balance_to_deposits", "liquid_assets_to_deposits",
                "core_capital_to_rwa", "total_capital_to_rwa", "institutions", "branches", "deposit_accounts", "loan_accounts", "mobile_banking_customers",
                "internet_banking_customers", "atms", "debit_cards"}
    groups = {"ratio": "Credit and deposit ratios", "liquidity": "Liquidity and capital adequacy", "access": "Financial access"}
    built = 0
    for n, (_, key, name, unit, section) in enumerate(ms.INDICATORS):
        for cls, who, title in ms.CLASSES:
            data = rows(lambda got, k=(key, cls): got["indicators"].get(k))
            if not data:
                continue
            note = base + "Major Financial Indicators; " + span + "." + (quarterly if key in ("npl", "deprived_sector_loans") else "")
            nature = "rate" if unit == "Percent" else "stock"
            if cls == "all":
                if key in existing:
                    continue                                    # NRB's own time-series tables already give these for all classes together
                prefix = "bank_access" if section == "access" else "bank_ratio"
                built += add_series(f"{prefix}__{key}", f"{name} (BFIs)", unit, "Monthly", data, source, note + " Coverage: class A, B and C banks and financial institutions.",
                                    category="Financial sector", group=groups[section], nature=nature, order=100 + n)
            elif key != "npl":                                  # the ratio by class is already a quarterly series
                built += add_series(f"bank_{cls}__{key}", f"{name}: {who}", unit, "Monthly", data, source, note,
                                    category="Financial sector", group=f"{title}: indicators", nature=nature, order=n)
    for table, part, prefix, group, lead in ((ms.SECTORS, "sectors", "bfi_credit_sector", "Credit of banks and financial institutions by sector", "Credit by sector"),
                                             (ms.PRODUCTS, "products", "bfi_credit_product", "Credit of banks and financial institutions by product", "Credit by product")):
        for n, (_, key, name) in enumerate(table):
            label = f"{lead}: {lower_first(name)} (BFIs)" if key != "total" else f"{lead}: total loans and advances (BFIs)"
            built += add_series(f"{prefix}__{key}", label, "NPR million", "Monthly", rows(lambda got, k=key, p=part: got[p].get(k)), source,
                                base + "Statement of Loans and Advances of class A, B and C institutions together; outstanding at the end of the month; " + span + ".",
                                category="Financial sector", group=group, nature="stock", order=n)
    lines = ms.LIABILITIES + ms.ASSETS
    for n, (_, key, name) in enumerate(lines):
        # The lines for all classes together are already monthly series with a long history (the survey of banks and
        # financial institutions in the monetary statistics), so only the split by class is taken from the monthly files.
        if key in ms.BY_CLASS_LINES:
            for c, (cls, who, _) in enumerate(ms.CLASSES[:3]):
                built += add_series(f"bfi_balance__{key}_{cls}", f"{name}: {who}", "NPR million", "Monthly", rows(lambda got, k=(key, cls): got["balance"].get(k)), source,
                                    base + f"Statement of Assets and Liabilities of {who}; end of the month; " + span + ".",
                                    category="Financial sector", group="Balance sheet by class of institution", nature="stock", order=n * 10 + c)
    # The monthly files and NRB's own time-series table should tell the same story for total deposits.
    table = {o["date"]: o["value"] for o in series.get("bank_deposits__deposits_of_bfis_total", {}).get("observations", [])}
    gaps = [(abs(got["balance"][("deposits", "all")] / table[ms.month_date(k)] - 1), k) for k, got in months.items()
            if ("deposits", "all") in got["balance"] and table.get(ms.month_date(k))]
    if gaps and max(gaps)[0] > 0.01:
        warnings.append(f"Monthly statistics: total deposits read from the monthly file differ from NRB's time-series table by {100 * max(gaps)[0]:.1f}% in {max(gaps)[1]}.")
    for line in ("loans_and_advances", "total_assets", "deposits"):
        off = [(abs(sum(got["balance"].get((line, c), 0) for c in "abc") / got["balance"][(line, "all")] - 1), k) for k, got in months.items() if got["balance"].get((line, "all"))]
        if off and max(off)[0] > 0.005:
            warnings.append(f"Monthly statistics: {line} of classes A, B and C do not add up to all institutions ({100 * max(off)[0]:.2f}% off in {max(off)[1]}).")
    thin = [k for k, got in months.items() if len(got["indicators"]) < 60 or len(got["sectors"]) < 10 or len(got["balance"]) < 30]
    if thin:
        warnings.append(f"Monthly statistics: {len(thin)} monthly files gave fewer figures than expected ({', '.join(sorted(thin)[:6])}{'…' if len(thin) > 6 else ''}); their layout may differ.")
    if not built:
        warnings.append("Monthly statistics: the monthly files gave no series; their layout needs review.")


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
    try:
        splice_bop_history()
    except Exception as exc:                              # noqa: BLE001 - the BPM6 series stand without their history
        warnings.append(f"Balance of payments merge failed ({exc}); the series begin with the BPM6 presentation.")


# NRB publishes the balance of payments twice: on the BPM6 presentation from 2022/23, and on the earlier BPM5
# presentation monthly from 2000/01 to 2023/24. The accounts are the same ones under different names, and on the 24
# months both cover the figures are equal for almost every line. The BPM5 months before the first BPM6 month are
# therefore placed behind the BPM6 series, line by line, after checking each pair on the months they share.
# (line in the BPM5 table, BPM6 series, sign, test). "same": the shared months must agree. "close": primary income paid
# abroad, and so the current account balance, differs a little between the two on some months; a small median gap is
# accepted and stated in the note of the series.
BPM5_LINES = [
    ("a. current account", "bop_current_account_net", 1, "close"),
    ("a. current account > goods: exports f.o.b.", "bop_goods_credit", 1, "same"),
    ("a. current account > goods: exports f.o.b. > oil", "bop_o_w_oil_petrol_credit", 1, "same"),
    ("a. current account > goods: imports f.o.b.", "bop_goods_debit", -1, "same"),
    ("a. current account > goods: imports f.o.b. > oil", "bop_o_w_oil_petrol_debit", -1, "same"),
    ("a. current account > balance on goods", "bop_goods_net", 1, "same"),
    ("a. current account > services: net", "bop_services_net", 1, "same"),
    ("a. current account > services: net > services: credit", "bop_services_credit", 1, "same"),
    ("a. current account > services: net > services: credit > travel", "bop_travel_credit", 1, "same"),
    ("a. current account > services: net > services: credit > government n.i.e.", "bop_government_goods_and_services_n_i_e_credit", 1, "same"),
    ("a. current account > services: net > services: debit", "bop_services_debit", -1, "same"),
    ("a. current account > services: net > services: debit > transportation", "bop_transport_debit", -1, "same"),
    ("a. current account > services: net > services: debit > travel", "bop_travel_debit", -1, "same"),
    ("a. current account > services: net > services: debit > travel > o/w: education", "bop_education_related_debit", -1, "same"),
    ("a. current account > services: net > services: debit > govt. services: debit", "bop_government_goods_and_services_n_i_e_debit", -1, "same"),
    ("a. current account > balance on goods and services", "bop_goods_and_services_net", 1, "same"),
    ("a. current account > income: net", "bop_primary_income_net", 1, "close"),
    ("a. current account > income: net > income: credit", "bop_primary_income_credit", 1, "same"),
    ("a. current account > income: net > income: debit", "bop_primary_income_debit", -1, "close"),
    ("a. current account > transfers: net", "bop_secondary_income_net", 1, "same"),
    ("a. current account > transfers: net > current transfers: credit", "bop_secondary_income_credit", 1, "same"),
    ("a. current account > transfers: net > current transfers: credit > workers' remittances", "bop_o_w_workers_remittances_credit", 1, "same"),
    ("a. current account > transfers: net > current transfers: credit > pensions", "bop_social_benefits_pension_credit", 1, "same"),
    ("a. current account > transfers: net > current transfers: debit", "bop_secondary_income_debit", -1, "same"),
    ("b capital account (capital transfer)", "bop_capital_account_capital_transfers_net", 1, "same"),
    ("total, groups a plus b", "bop_net_lending_plus_net_borrowing_balance_from_current_and_capital_account_net", 1, "close"),
    ("c financial account (excluding group e) > direct investment in nepal", "bop_financial_account_direct_investment_debit", 1, "same"),
    ("c financial account (excluding group e) > direct investment in nepal > foreign direct investment", "bop_equity_other_than_reinvestment_of_earnings_debit", 1, "same"),
    ("c financial account (excluding group e) > direct investment in nepal > repatriation of investment", "bop_refund_of_investment_debit", 1, "same"),
    ("c financial account (excluding group e) > other investment: assets > trade credits", "bop_trade_credit_and_advances_credit", -1, "same"),
    ("c financial account (excluding group e) > other investment: liabilities > trade credits", "bop_trade_credit_and_advances_debit", 1, "same"),
    ("e. reserves and related items > reserve assets", "bop_financial_account_reserve_assets_net", -1, "same"),
    ("changes in reserve net ( - increase )", "bop_changes_in_reserve_net_net", -1, "same"),
]
# Totals the BPM5 table does not print but that follow from the lines above: (series, [(part, sign)]).
BPM5_SUMS = [
    ("bop_goods_and_services_credit", [("bop_goods_credit", 1), ("bop_services_credit", 1)]),
    ("bop_goods_and_services_debit", [("bop_goods_debit", 1), ("bop_services_debit", 1)]),
    ("bop_travel_net", [("bop_travel_credit", 1), ("bop_travel_debit", -1)]),
    ("bop_government_goods_and_services_n_i_e_net", [("bop_government_goods_and_services_n_i_e_credit", 1), ("bop_government_goods_and_services_n_i_e_debit", -1)]),
    ("bop_o_w_oil_petrol_net", [("bop_o_w_oil_petrol_credit", 1), ("bop_o_w_oil_petrol_debit", -1)]),
]
BOP_REPORT = ROOT / "bop_merge_report.json"


def bop_agreement(left, right):
    """How two monthly series compare on the months both have: (months, months that agree, median gap as a share)."""
    shared = sorted(set(left) & set(right))
    if not shared:
        return 0, 0, None
    scale = median([abs(left[d]) for d in shared]) or 1.0
    gaps = [abs(left[d] - right[d]) for d in shared]
    agree = sum(1 for d, g in zip(shared, gaps) if g <= max(0.02 * abs(right[d]), 0.002 * scale, 0.6))
    return len(shared), agree, median(gaps) / scale


def read_bop_bpm5():
    """Monthly flows of the BPM5 table: line path -> {period: (date, fiscal year, value)}."""
    path = find_workbook("balance_of_payments_bpm5", "Balance-of-Payments-BPM5*.xlsx")
    if not path:
        return None, {}
    wb = load_workbook(path, read_only=True, data_only=True)
    rows = sheet_rows(wb[wb.sheetnames[0]])
    wb.close()
    fy_row = next((i for i, r in enumerate(rows[:8]) if sum(1 for v in r if fy_start(v)) >= 3), None)
    if fy_row is None:
        warnings.append(f"{path.name}: balance-of-payments header not found; the BPM5 history was not used.")
        return path, {}
    month_row, columns, current = rows[fy_row + 1], [], None
    for c in range(2, len(month_row) + 1):
        current = fy_start(cell(rows[fy_row], c)) or current
        m = month_num(cell(month_row, c))
        if current and m:
            columns.append((c, current, m))
    lines, stack = {}, []
    for r in rows[fy_row + 2:]:
        cells = [clean(cell(r, c)) for c in range(1, 6)]
        level = next((i for i, x in enumerate(cells) if x), None)
        if level is None:
            continue
        name = " ".join(x for x in cells if x).lower()
        if name.startswith("note"):
            break
        stack = [s_ for s_ in stack if s_[0] < level] + [(level, name)]
        cumulative = {(fy, m): number(cell(r, c)) for c, fy, m in columns}
        flows, previous = {}, {}
        for (fy, m) in sorted(cumulative, key=lambda k: (k[0], (k[1] - 8) % 12)):
            v = cumulative[(fy, m)]
            if v is None:
                previous[fy] = None                      # a gap: the next month cannot be differenced
                continue
            if m == 8 or previous.get(fy) is not None:
                flows[fy_month_date(fy, m)[:7]] = (fy_month_date(fy, m), fy_label(fy), round(v - (previous.get(fy) or 0.0), 4))
            previous[fy] = v
        lines[" > ".join(s_[1] for s_ in stack)] = flows
    return path, lines


def splice_bop_history():
    """Place the BPM5 months before the first BPM6 month behind each BPM6 series that passes the comparison."""
    path, lines = read_bop_bpm5()
    if not lines:
        return
    report, done = [], {}
    for line, key, sign, test in BPM5_LINES:
        target, old = series.get(key), lines.get(line)
        if target is None or old is None:
            warnings.append(f"Balance of payments merge: {'series ' + key if target is None else 'BPM5 line ' + line} not found; not merged.")
            continue
        new = {o["period"]: o["value"] for o in target["observations"]}
        first = min(new)
        months, agree, gap = bop_agreement({p: sign * v[2] for p, v in old.items()}, new)
        accepted = months >= 12 and (agree / months >= 0.9 if test == "same" else gap is not None and gap <= 0.05)
        entry = {"series": key, "label": target["label"], "bpm5_line": line, "test": test, "months_shared": months, "months_agreeing": agree,
                 "median_gap_percent": None if gap is None else round(gap * 100, 2), "merged": accepted}
        if not accepted:
            warnings.append(f"Balance of payments merge: {key} differs from the BPM5 line '{line}' on the months they share "
                            f"({agree} of {months} agree, median gap {entry['median_gap_percent']}%); the BPM5 history was not added.")
            report.append(entry)
            continue
        history = [{"date": d, "period": p, "fiscal_year": fy, "value": round(sign * v, 4)} for p, (d, fy, v) in sorted(old.items()) if p < first]
        if not history:
            report.append(entry)
            continue
        target["observations"] = history + target["observations"]
        same = ("the two presentations agree" if test == "same" else
                f"the figures are equal; over all {months} the two differ by a median of {entry['median_gap_percent']}%, because primary income paid abroad is recorded slightly differently")
        target["note"] = (f"Balance of payments. From {first} on NRB's BPM6 presentation; earlier months from NRB's BPM5 presentation of the same account, "
                          f"monthly from {history[0]['period']}. On {agree} of the {months} months both cover, {same}. "
                          "Monthly flow obtained by differencing the published cumulative fiscal-year-to-date figures.")
        if path.name not in used_workbooks:
            used_workbooks.append(path.name)
        done[key] = (first, {o["period"]: o for o in history})
        entry.update(first_month=history[0]["period"], bpm6_from=first, months_added=len(history))
        report.append(entry)
    for key, parts in BPM5_SUMS:
        target = series.get(key)
        if target is None or key in done or any(part not in done for part, _ in parts):
            continue
        new = {o["period"]: o["value"] for o in target["observations"]}
        first = min(new)
        whole = {part: {o["period"]: o["value"] for o in series[part]["observations"]} for part, _ in parts}
        months = [p for p in new if all(p in whole[part] for part, _ in parts)]
        holds = sum(1 for p in months if abs(sum(sg * whole[part][p] for part, sg in parts) - new[p]) <= max(0.005 * abs(new[p]), 0.6))
        entry = {"series": key, "label": target["label"], "bpm5_line": "sum of " + ", ".join(part for part, _ in parts), "test": "identity",
                 "months_shared": len(months), "months_agreeing": holds, "median_gap_percent": None, "merged": bool(months) and holds / len(months) >= 0.9}
        if entry["merged"]:
            periods = sorted(p for p in done[parts[0][0]][1] if p < first and all(p in done[part][1] for part, _ in parts))
            history = [{"date": done[parts[0][0]][1][p]["date"], "period": p, "fiscal_year": done[parts[0][0]][1][p]["fiscal_year"],
                        "value": round(sum(sg * done[part][1][p]["value"] for part, sg in parts), 4)} for p in periods]
            if history:
                target["observations"] = history + target["observations"]
                target["note"] = (f"Balance of payments. From {first} on NRB's BPM6 presentation; earlier months, from {history[0]['period']}, are the sum of the "
                                  "same components on NRB's BPM5 presentation. Monthly flow obtained by differencing the published cumulative fiscal-year-to-date figures.")
                entry.update(first_month=history[0]["period"], bpm6_from=first, months_added=len(history))
        report.append(entry)
    merged = [e for e in report if e.get("months_added")]
    BOP_REPORT.write_text(json.dumps({"note": "How NRB's BPM5 balance of payments history was joined to the BPM6 series: one entry per series, "
                                              "with the comparison on the months both presentations cover.", "series": report}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Balance of payments: BPM5 history joined to {len(merged)} BPM6 series ({sum(e['months_added'] for e in merged):,} months added); "
          f"{len(report) - len(merged)} not joined.")


# --------------------------------------------------------------------------- quarterly economic bulletin
# NRB's Quarterly Economic Bulletin is one workbook of about a hundred numbered tables. The tables loaded
# here are the ones that add something to the other sources: exchange rates, reserves, trade by partner,
# policy and market interest rates, the stock market, government debt and revenue by head, CPI by
# category, credit by sector and the long annual balance of payments on the BPM5 presentation.
QEB_NOTE = "NRB Quarterly Economic Bulletin, Table {n}."
BULLETIN_TITLES = {
    "22": r"sectorwise outstanding credit of commercial", "36": r"structure of interest", "37": r"treasury bills rate \(28",
    "38": r"treasury bills rate \(91", "39": r"treasury bills rate \(182", "40": r"treasury bills rate \(364",
    "41": r"interbank rate", "49": r"number of banks", "55": r"nepal stock exchange", "59A": r"government revenue",
    "63a": r"national consumer price", "69": r"direction of foreign trade", "84": r"summary of balance of payments",
    "88": r"outstanding debt", "89": r"exchange rate", "91": r"international reserves",
}


def bulletin_tables(wb):
    """Locate the wanted tables by their printed number and title: table id -> rows from the title down."""
    found = {}
    any_title = re.compile(r"^\s*\d{1,2}\s*\(?[A-Za-z]?\)?\.\s+\S")
    for ws in wb.worksheets:
        rows = sheet_rows(ws)
        starts = []
        for i, r in enumerate(rows):
            head = clean(cell(r, 1))
            if not head or not any_title.match(head):
                continue
            hit = next((k for k, kw in BULLETIN_TITLES.items()
                        if re.match(rf"^\s*{re.escape(k)}\.\s", head, re.I) and re.search(kw, head, re.I)), None)
            starts.append((i, hit))
        for n, (i, key) in enumerate(starts):
            if key and key not in found:
                end = starts[n + 1][0] if n + 1 < len(starts) else len(rows)
                found[key] = rows[i:end]
    return found


def bulletin_time_rows(rows, label_col=1):
    """Classify data rows by their time label: ('A', fy, None), ('M', fy, month) or ('P', year, month)."""
    out, fy = [], None
    for r in rows:
        v = cell(r, label_col)
        if isinstance(v, (datetime, date)):
            out.append(("P", v.year, v.month, r))
            continue
        text = clean(v)
        m = re.match(r"^((?:19|20)\d{2})\s*/\s*\d{2}", text)
        if m:
            fy = int(m.group(1))
            out.append(("A", fy, None, r))
            continue
        m = re.match(r"^((?:19|20)\d{2})\s*([A-Za-z]{3,9})", text)
        if m and MONTHS.get(m.group(2).lower()[:3]):
            out.append(("P", int(m.group(1)), MONTHS[m.group(2).lower()[:3]], r))
            continue
        month = nepali_month_end(text)
        if month and fy is not None:
            out.append(("M", fy, month, r))
    # A point-in-time label whose year breaks an otherwise unbroken month sequence is a typing slip in the source.
    points = [i for i, item in enumerate(out) if item[0] == "P"]
    for a, b in zip(points, points[1:]):
        (_, y0, m0, _), (_, y1, m1, row) = out[a], out[b]
        ey, em = (y0 + 1, 1) if m0 == 12 else (y0, m0 + 1)
        if m1 == em and y1 != ey and abs(y1 - ey) == 1:
            out[b] = ("P", ey, em, row)
            warnings.append(f"Quarterly Economic Bulletin: the row labelled {y1} {list(MONTHS)[m1 - 1].title()} was read as {ey}.")
    return out


def emit_time_table(table, prefix, rows, cols, *, category, group, source, label_col=1, drop_zero=False):
    """One series per column and frequency. cols: (column, slug, label, unit, nature)."""
    timed = bulletin_time_rows(rows, label_col)
    replaced = set()
    for order, (col, key, label, unit, nature) in enumerate(cols):
        annual, monthly, points = [], [], []
        for kind, y, m, r in timed:
            v = number(cell(r, col))
            if v is None or (drop_zero and v == 0):
                continue
            if kind == "A":
                annual.append({"date": annual_date(fy_label(y)), "period": fy_label(y), "fiscal_year": fy_label(y), "value": v})
            elif kind == "M":
                d = fy_month_date(y, m)
                monthly.append({"date": d, "period": d[:7], "fiscal_year": fy_label(y), "value": v})
            else:
                points.append((y * 12 + m - 1, y, m, v))
        # Point-in-time tables give mid-July figures for early years and monthly or quarterly ones later.
        for _, y, m, v in points:
            if m == 7 and not any(o["period"] == fy_label(y - 1) for o in annual):
                annual.append({"date": annual_date(fy_label(y - 1)), "period": fy_label(y - 1), "fiscal_year": fy_label(y - 1), "value": v})
        quarterly = []
        for step, bucket in ((1, monthly), (3, quarterly)):
            run = []
            for item in reversed(points):
                if run and run[-1][0] - item[0] != step:
                    break
                run.append(item)
            if len(run) >= (12 if step == 1 else 8) and not (step == 3 and monthly):
                for _, y, m, v in reversed(run):
                    d = mid_month(y, m)
                    fy0 = y if m >= 8 else y - 1
                    bucket.append({"date": d, "period": d[:7] if step == 1 else f"{fy_label(fy0)} Q{fiscal_quarter(m)}",
                                   "fiscal_year": fy_label(fy0), "value": v})
        # Fiscal years that have all twelve months: fill a missing annual figure, and replace a published one
        # that disagrees with its own months (the bulletin sometimes leaves a part-year total in the latest row).
        by_year = defaultdict(list)
        for o in monthly:
            by_year[o["fiscal_year"]].append(o["value"])
        published = {o["period"]: o for o in annual}
        for fy, vals in by_year.items():
            if len(vals) != 12:
                if fy in published and published[fy]["date"] >= monthly[0]["date"]:
                    annual.remove(published[fy])        # a part-year figure is not an annual one
                continue
            value = sum(vals) if nature == "flow" else vals[-1] if nature == "stock" else sum(vals) / 12
            if fy not in published:
                annual.append({"date": annual_date(fy), "period": fy, "fiscal_year": fy, "value": round(value, 4)})
            elif nature == "flow" and abs(published[fy]["value"] - value) > 0.01 * max(1.0, abs(value)):
                replaced.add(fy)
                published[fy]["value"] = round(value, 4)
        note = QEB_NOTE.format(n=table)
        common = dict(category=category, group=group, nature=nature)
        add_series(f"qeb_{prefix}__{key}", label, unit, "Monthly", monthly, source, note, order=order, **common)
        add_series(f"qeb_{prefix}__{key}_quarterly", label + ", quarterly", unit, "Quarterly", quarterly, source, note, order=100 + order, **common)
        add_series(f"qeb_{prefix}__{key}_annual", label + ", annual", unit, "Annual", annual, source,
                   note + (" Fiscal-year figure." if nature in {"flow", "rate"} else " Mid-July (fiscal year end) figure."), order=200 + order, **common)
    if replaced:
        warnings.append(f"Quarterly Economic Bulletin, Table {table}: the annual row for {', '.join(sorted(replaced))} does not equal the "
                        "sum of its months; the sum of the months was used.")


CPI_GROUPS = [(4, "Cereal", "Cereal grains and their products"), (5, "Pulses", "Pulses and legumes"), (6, "Vegetable", "Vegetables"),
              (7, "Meat", "Meat and fish"), (8, "Milk", "Milk products and eggs"), (9, "Ghee", "Ghee and oil"), (10, "Fruit", "Fruit"),
              (11, "Sugar", "Sugar and sugar products"), (12, "Spices", "Spices"), (13, "alcoholic", "Non-alcoholic drinks"),
              (16, "Alcoholic", "Alcoholic drinks"), (17, "Tobacco", "Tobacco products"), (18, "Clothes", "Clothes and footwear"),
              (19, "Housing", "Housing and utilities"), (20, "Furnishing", "Furnishing and household equipment"), (21, "Health", "Health"),
              (22, "Transpor", "Transportation"), (23, "Commu", "Communication"), (24, "Recreation", "Recreation and culture"),
              (25, "Educatio", "Education"), (26, "Restaurant", "Restaurant and hotel"), (27, "Insurance", "Insurance and financial services"),
              (28, "Miscellaneous", "Miscellaneous goods and services")]
CREDIT_SECTORS = ["Agriculture", "Mines", "Production", "Construction", "Metal products, machinery and electrical tools",
                  "Transportation equipment production and fitting", "Transportation, communications and public services",
                  "Wholesalers and retailers", "Finance, insurance and fixed assets", "Service industries", "Consumable loans",
                  "Local government", "Others", "Total"]
BPM5_ROWS = [  # (parent label or None, label start, id, shown)
    (None, "A. Current Account", "current_account", "Current account balance"),
    (None, "Goods: exports", "goods_exports", "Goods exports, f.o.b."), (None, "Goods: imports", "goods_imports", "Goods imports, f.o.b."),
    ("Goods: imports", "Oil", "oil_imports", "Goods imports: oil"), (None, "Balance on Goods", "goods_balance", "Balance on goods"),
    (None, "Service: Net", "services_net", "Services, net"), ("Services: credit", "Travel", "travel_receipts", "Travel receipts"),
    ("Services: debit", "Travel", "travel_payments", "Travel payments"), (None, "Income : Net", "income_net", "Income, net"),
    (None, "Transfers: Net", "transfers_net", "Current transfers, net"), ("Current transfers: credit", "Workers' remittances", "remittances", "Workers' remittances"),
    ("Current transfers: credit", "Pensions", "pensions", "Pensions received"), ("Current transfers: credit", "Grants", "grants", "Grants received"),
    (None, "B. Capital Account", "capital_account", "Capital account"), (None, "C. Financial Account", "financial_account", "Financial account"),
    ("C. Financial Account", "Direct investment in Nepal", "direct_investment", "Foreign direct investment in Nepal"),
    ("E. Reserves and Related Items", "Reserve assets", "reserve_assets", "Reserve assets (minus sign = increase)"),
]


def read_bulletin():
    wb, path = open_workbook("quarterly_economic_bulletin", "Quarterly-Economic-Bulletin*.xls*", title="Quarterly Economic Bulletin")
    if not wb:
        return
    if path.suffix.lower() != ".xlsx":
        warnings.append(f"{path.name}: only .xlsx bulletins can be read; its tables were not loaded.")
        return
    tables = bulletin_tables(wb)
    wb.close()
    src = path.name
    for key in BULLETIN_TITLES:
        if key not in tables:
            warnings.append(f"{src}: Table {key} was not found; its series were not built.")
    T = lambda key: tables.get(key) or []           # noqa: E731

    emit_time_table("89", "fx", T("89"), [
        (4, "usd_average", "Exchange rate: rupees per US dollar, period average", "NPR per USD", "rate"),
        (7, "usd_period_end", "Exchange rate: rupees per US dollar, end of period", "NPR per USD", "stock"),
    ], category="External", group="Exchange rate and reserves", source=src)
    emit_time_table("91", "reserves", T("91"), [
        (8, "total", "International reserves of NRB: total", "USD million", "stock"),
        (5, "foreign_exchange", "International reserves of NRB: foreign exchange", "USD million", "stock"),
        (6, "convertible", "International reserves of NRB: convertible currencies", "USD million", "stock"),
        (7, "inconvertible", "International reserves of NRB: inconvertible currencies", "USD million", "stock"),
        (2, "gold", "International reserves of NRB: gold", "USD million", "stock"),
    ], category="External", group="Exchange rate and reserves", source=src)
    trade = [(2, "exports_total", "Goods exports: total"), (3, "exports_india", "Goods exports: India"), (4, "exports_china", "Goods exports: China"),
             (5, "exports_other", "Goods exports: other countries"), (6, "imports_total", "Goods imports: total"),
             (7, "imports_india", "Goods imports: India"), (8, "imports_china", "Goods imports: China"),
             (9, "imports_other", "Goods imports: other countries"), (10, "balance_total", "Trade balance: total"),
             (11, "balance_india", "Trade balance: India"), (12, "balance_china", "Trade balance: China"),
             (13, "balance_other", "Trade balance: other countries")]
    emit_time_table("69", "trade", T("69"), [(c, k, f"{label} (customs data)", "NPR million", "flow") for c, k, label in trade],
                    category="External", group="Merchandise trade by partner", source=src)

    rates = [(2, "repo_rate", "Policy rate (repo rate)"), (3, "deposit_collection_rate", "Deposit collection rate (corridor floor)"),
             (4, "standing_liquidity_facility_rate", "Standing liquidity facility rate"), (5, "bank_rate", "Bank rate"),
             (10, "crr_commercial_banks", "Cash reserve ratio: commercial banks")]
    emit_time_table("36", "rates", T("36"), [(c, k, label, "Percent", "rate") for c, k, label in rates],
                    category="Monetary", group="Policy and market interest rates", source=src)
    for key, slug_, label in [("37", "tbill_28_day", "Treasury bill rate, 28-day"), ("38", "tbill_91_day", "Treasury bill rate, 91-day"),
                              ("39", "tbill_182_day", "Treasury bill rate, 182-day"), ("40", "tbill_364_day", "Treasury bill rate, 364-day"),
                              ("41", "interbank_rate", "Interbank rate among commercial banks")]:
        rows = T(key)
        head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if month_num(v)) >= 6), None)
        obs = []
        if head is not None:
            months = {c: month_num(v) for c, v in enumerate(rows[head], start=1) if month_num(v) and "annual" not in clean(v).lower()}
            for r in rows[head + 1:]:
                fy = fy_start(cell(r, 1))
                if not fy:
                    continue
                for c, m in months.items():
                    v = number(cell(r, c))
                    if v:                               # zero means no auction or no transaction that month
                        d = fy_month_date(fy, m)
                        obs.append({"date": d, "period": d[:7], "fiscal_year": fy_label(fy), "value": v})
        add_series(f"qeb_rates__{slug_}", label, "Percent", "Monthly", obs, src,
                   QEB_NOTE.format(n=key) + " Weighted average, annualised. Months without an auction or transaction are left out.",
                   category="Monetary", group="Policy and market interest rates", nature="rate", order=20 + int(key))

    emit_time_table("55", "nepse", T("55"), [
        (6, "index", "NEPSE index", "Index", "index"), (4, "market_capitalisation", "Stock market capitalisation", "NPR million", "stock"),
        (2, "listed_companies", "Companies listed on NEPSE", "Number", "stock"),
    ], category="Financial sector", group="Stock market", source=src)
    emit_time_table("49", "institutions", T("49"), [
        (2, "commercial_banks", "Number of commercial banks", "Number", "stock"), (3, "development_banks", "Number of development banks", "Number", "stock"),
        (4, "finance_companies", "Number of finance companies", "Number", "stock"),
        (5, "microfinance_institutions", "Number of microfinance institutions", "Number", "stock"),
        (6, "total", "Number of banks and financial institutions", "Number", "stock"),
    ], category="Financial sector", group="Number of institutions", source=src)
    emit_time_table("22", "credit", T("22"), [(c, slug(name), f"Commercial bank credit: {name[:1].lower() + name[1:]}", "NPR million", "stock")
                                              for c, name in enumerate(CREDIT_SECTORS, start=2)],
                    category="Financial sector", group="Commercial bank credit by sector", source=src)

    # CPI by category: check that each column is where it is expected before trusting it.
    rows = T("63a")
    first = next((i for i, r in enumerate(rows) if fy_start(cell(r, 1)) and number(cell(r, 2)) is not None), None)
    if first is not None:
        header = [" ".join(clean(cell(r, c)) for r in rows[:first]) for c in range(1, 30)]
        good = [(c, k, name) for c, k, name in CPI_GROUPS if k.lower() in header[c - 1].lower()]
        if len(good) != len(CPI_GROUPS):
            warnings.append(f"{src}: Table 63a has moved columns; {len(CPI_GROUPS) - len(good)} CPI categories were skipped.")
        emit_time_table("63a", "cpi", rows[first:], [(c, slug(name), f"Consumer price index: {name}", "Index", "index") for c, _, name in good],
                        category="Prices", group="Consumer prices by category", source=src)

    # Government debt: quarter rows precede the fiscal-year row that closes them.
    rows, debt = T("88"), [(4, "domestic", "Government debt: domestic", "NPR million"), (5, "external", "Government debt: external", "NPR million"),
                           (6, "total", "Government debt: total", "NPR million"), (7, "domestic_share_of_gdp", "Government debt: domestic, share of GDP", "Percent"),
                           (8, "external_share_of_gdp", "Government debt: external, share of GDP", "Percent"),
                           (9, "total_share_of_gdp", "Government debt: total, share of GDP", "Percent")]
    annual = {k: [] for _, k, _, _ in debt}
    quarterly = {k: [] for _, k, _, _ in debt}
    last_fy, pending = None, []
    for r in rows:
        text = clean(cell(r, 1))
        fy = fy_start(text) if re.match(r"^(19|20)\d{2}\s*/", text) else None
        q = {"i qtr": 1, "ii qtr": 2, "iii qtr": 3}.get(text.lower())
        if q:
            pending.append((q, r))
        elif fy:
            for qn, qr in pending + [(4, r)]:
                if not pending and last_fy is None:
                    break
                month = {1: 10, 2: 1, 3: 4, 4: 7}[qn]
                for c, k, _, _ in debt:
                    v = number(cell(qr, c))
                    if v is not None and (pending or quarterly[k]):
                        quarterly[k].append({"date": fy_month_date(fy, month), "period": f"{fy_label(fy)} Q{qn}", "fiscal_year": fy_label(fy), "value": v})
            for c, k, _, _ in debt:
                v = number(cell(r, c))
                if v is not None:
                    annual[k].append({"date": annual_date(fy_label(fy)), "period": fy_label(fy), "fiscal_year": fy_label(fy), "value": v})
            last_fy, pending = fy, []
    for n, (c, k, label, unit) in enumerate(debt):
        nature = "rate" if unit == "Percent" else "stock"
        add_series(f"qeb_debt__{k}_annual", label + ", annual", unit, "Annual", annual[k], src, QEB_NOTE.format(n="88") + " Outstanding at the end of the fiscal year.",
                   category="Fiscal", group="Government debt", nature=nature, order=n)
        add_series(f"qeb_debt__{k}_quarterly", label + ", quarterly", unit, "Quarterly", quarterly[k], src, QEB_NOTE.format(n="88") + " Outstanding at the end of the quarter.",
                   category="Fiscal", group="Government debt", nature="stock" if nature == "stock" else "rate", order=10 + n)

    # Government revenue by head: fiscal years across the columns, with cumulative quarters for recent years.
    rows = T("59A")
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if is_ad_fiscal_year(v)) >= 3), None)
    if head is not None:
        columns, fy, previous = [], None, None
        for c in range(3, max(len(rows[head]), len(rows[head + 1])) + 1):
            label, quarter = cell(rows[head], c), clean(cell(rows[head + 1], c)).lower()
            if is_ad_fiscal_year(label):
                fy = fy_start(label)
            elif not quarter and previous is not None and fy == previous[0]:
                fy = fy + 1                              # an unlabelled annual column between two labelled years
            if fy is None:
                continue
            qn = {"i qtr": 1, "ii qtr": 2, "iii qtr": 3, "iv qtr": 4}.get(quarter)
            columns.append((c, fy, qn))
            previous = (fy, qn)
        parent, order = "", 0
        for r in rows[head + 2:]:
            name = clean(cell(r, 2))
            if not name or name.lower().startswith("source"):
                continue
            name = re.sub(r"\s*\([\d+\s]+\)\s*$", "", name)
            numbered = number(cell(r, 1)) is not None or name.lower().startswith("total")
            if numbered:
                parent = name
            shown = tidy(name) if numbered else f"{tidy(parent)}: {lower_first(tidy(name))}"
            sid = slug(name) if numbered else slug(parent + " " + name)
            annual, quarterly, prev = [], [], {}
            for c, fy, qn in columns:
                v = number(cell(r, c))
                if v is None:
                    continue
                if qn is None or qn == 4:
                    annual.append({"date": annual_date(fy_label(fy)), "period": fy_label(fy), "fiscal_year": fy_label(fy), "value": v})
                if qn:
                    quarterly.append({"date": fy_month_date(fy, {1: 10, 2: 1, 3: 4, 4: 7}[qn]), "period": f"{fy_label(fy)} Q{qn}",
                                      "fiscal_year": fy_label(fy), "value": round(v - prev.get(fy, 0.0), 4)})
                    prev[fy] = v
            add_series(f"qeb_revenue__{sid}_annual", f"Government revenue: {lower_first(shown)}, annual", "NPR million", "Annual", annual, src,
                       QEB_NOTE.format(n="59A") + " Fiscal-year total (new series, from 2018/19).", category="Fiscal", group="Revenue by head", nature="flow", order=order)
            add_series(f"qeb_revenue__{sid}_quarterly", f"Government revenue: {lower_first(shown)}, quarterly", "NPR million", "Quarterly", quarterly, src,
                       QEB_NOTE.format(n="59A") + " Quarterly flow obtained by differencing the published cumulative figures.",
                       category="Fiscal", group="Revenue by head", nature="flow", order=100 + order)
            order += 1

    # Balance of payments on the BPM5 presentation: a long annual history that the BPM6 file does not have.
    rows = T("84")
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if is_ad_fiscal_year(v)) >= 5), None)
    if head is not None:
        years = {c: fy_start(v) for c, v in enumerate(rows[head], start=1) if is_ad_fiscal_year(v)}
        parent, done = "", set()
        for r in rows[head + 1:]:
            top, sub = clean(cell(r, 1)), clean(cell(r, 2)) or clean(cell(r, 3))
            if top:
                parent = top
            name = top or sub
            for want_parent, start, key, shown in BPM5_ROWS:
                if key in done or not name.lower().startswith(start.lower()):
                    continue
                if (want_parent is None) != bool(top) or (want_parent and not parent.lower().startswith(want_parent.lower())):
                    continue
                obs = [{"date": annual_date(fy_label(fy)), "period": fy_label(fy), "fiscal_year": fy_label(fy), "value": number(cell(r, c))} for c, fy in years.items()]
                if add_series(f"qeb_bop5__{key}_annual", f"{shown} (BPM5 presentation), annual", "NPR million", "Annual", obs, src,
                              QEB_NOTE.format(n="84") + " Balance of payments on the BPM5 presentation, fiscal-year totals; discontinued after 2023/24.",
                              category="External", group="Balance of payments, annual (BPM5)", nature="flow", order=len(done)):
                    done.add(key)
                break


# --------------------------------------------------------------------------- current macroeconomic situation
# NRB's monthly "Current Macroeconomic and Financial Situation" tables come out weeks before the database
# workbooks are extended. They are used in two ways: to carry existing series forward by the newest
# months (only where the two sources agree on the months they share), and for a few tables found nowhere
# else (electronic payments, tourist arrivals, month-on-month price changes).
CME_TITLE = "Current Macroeconomic and Financial Situation"
NEPALI_MONTHS = [(r"shr|sra|saun|sawan", 8), (r"bhad", 9), (r"aso|asw|ashw|asau|asho", 10), (r"kart", 11), (r"man|marg", 12), (r"pou|pau|pus", 1),
                 (r"magh", 2), (r"fal|fag|phal", 3), (r"chai", 4), (r"bai|vai", 5), (r"je", 6), (r"asa|asha|ashad", 7)]
cme_extended: dict[str, int] = {}
provisional_from: dict[str, str] = {}      # series id -> first observation date taken from the monthly situation tables


def month_obs(year: int, month: int, value):
    d = mid_month(year, month)
    return {"date": d, "period": d[:7], "fiscal_year": fy_label(year if month >= 8 else year - 1), "value": value}


def span_end(v):
    """Month in which a Nepali month written as a Gregorian span ends: 'Oct-Nov' or 'June-July' -> 11, 7."""
    parts = re.split(r"\s*[-/]\s*", clean(v))
    return MONTHS.get(parts[1].lower()[:3]) if len(parts) == 2 and parts[0][:3].lower() in MONTHS else None


def extend_series(key, new, table, *, tol, absolute=False, need=3):
    """Append observations newer than the series' last one, provided both sources agree where they overlap."""
    s = series.get(key)
    new = sorted({o["date"]: o for o in new if o["value"] is not None}.values(), key=lambda o: o["date"])
    if s is None or not new:
        return None
    have = {o["date"]: o["value"] for o in s["observations"]}
    last = s["observations"][-1]["date"]
    fresh = [o for o in new if o["date"] > last]
    if not fresh:
        return 0
    pairs = [(have[o["date"]], o["value"]) for o in new if o["date"] in have][-12:]
    if len(pairs) < need:
        warnings.append(f"{CME_TITLE}, {table}: too few months in common with {key} to check it; the series was not carried forward.")
        return None
    gaps = sorted(abs(a - b) if absolute else abs(a - b) / max(abs(a), 1e-9) for a, b in pairs)
    if gaps[len(gaps) // 2] > tol:
        warnings.append(f"{CME_TITLE}, {table}: differs from {key} on the months they share (median gap {gaps[len(gaps) // 2]:.4f}); the series was not carried forward.")
        return None
    keys = set(s["observations"][-1])
    s["observations"] += [{k: v for k, v in o.items() if k in keys} for o in fresh]
    provisional_from[key] = fresh[0]["date"]
    s["note"] = (s["note"] + " " if s["note"] else "") + (f"Observations after {last[:7]} are from NRB's {CME_TITLE} tables ({table}) and are provisional.")
    cme_extended[key] = len(fresh)
    return len(fresh)


def extend_growth(stock_key, growth_key):
    """Carry a year-on-year growth series forward from the stock it describes."""
    s, g = series.get(stock_key), series.get(growth_key)
    if not s or not g:
        return
    by = {o["date"]: o["value"] for o in s["observations"]}
    last, keys = g["observations"][-1]["date"], set(g["observations"][-1])
    for o in s["observations"]:
        prior = by.get(f"{int(o['date'][:4]) - 1}{o['date'][4:]}")
        if o["date"] > last and prior and prior > 0:
            g["observations"].append({k: v for k, v in (o | {"value": 100 * (o["value"] / prior - 1)}).items() if k in keys})


def read_cme():
    wb, path = open_workbook("current_macroeconomic_situation", "Current-Macroeconomic-Situation-Tables*.xlsx", title=CME_TITLE)
    if not wb:
        return
    src = path.name
    sheets = {}
    for ws in wb.worksheets:
        m = re.match(r"\s*(A?\d+)(?:[^0-9]|$)", ws.title)
        if m and m.group(1) not in sheets:
            sheets[m.group(1)] = ws
    grab = lambda n: sheet_rows(sheets[n]) if n in sheets else []      # noqa: E731
    missing = [n for n in ("65", "A2", "A7", "A10", "A13", "A14", "A19", "A20", "A21", "A22", "27", "64", "32", "57", "31", "37") if n not in sheets]
    if missing:
        warnings.append(f"{src}: table(s) {', '.join(missing)} were not found; what depends on them was skipped.")
    note = lambda n: f"NRB {CME_TITLE}, Table {n}."                     # noqa: E731

    def annex(n, fy_col, month_col, first_value_col, rows=None):
        """Rows of a monthly annex as (year, month, row); the fiscal year is carried down from its first month."""
        fy, seen, out = None, set(), []
        for r in (grab(n) if rows is None else rows):
            label = clean(cell(r, month_col))
            m = month_num(label) or next((v for k, v in NEPALI_MONTHS if re.match(k, label.lower())), None)
            named = fy_start(cell(r, fy_col))
            if named:
                fy, seen = named, set()
            elif fy and m in seen:                              # a new year that NRB left unlabelled
                fy, seen = fy + 1, set()
            if fy and m and "average" not in label.lower() and number(cell(r, first_value_col)) is not None:
                seen.add(m)
                start = fy - 57 if fy > 2040 else fy            # Bikram Sambat fiscal years
                out.append((int(fy_month_date(start, m)[:4]), m, r))
        return out

    def flows(table, c):
        """Monthly amounts from a column that accumulates within the fiscal year."""
        out, run, year = [], 0.0, None
        for y, m, r in table:
            fy0 = y if m >= 8 else y - 1
            v = number(cell(r, c))
            if v is None:
                continue
            if fy0 != year:
                run, year = 0.0, fy0
            out.append(month_obs(y, m, round(v - run, 4)))
            run = v
        return out

    # Annexes 20 to 22: money, credit and interest rates for every month.
    for n, cols in [("A20", [(3, ["monetary_M2", "dcs__broad_money_m2"]), (5, ["dcs__money_supply_m1_plus"]), (7, ["dcs__currency"]),
                             (9, ["dcs__saving_and_call_deposits"]), (11, ["dcs__time_deposits"])]),
                    ("A21", [(3, ["dcs__foreign_assets_net"]), (5, ["dcs__net_domestic_assets"]), (7, ["dcs__domestic_credit"]),
                             (11, ["dcs__government_deposits"]), (13, ["dcs__claims_on_private_sector", "monetary_private_credit"])])]:
        table = annex(n, 1, 2, 3)
        for c, keys in cols:
            for key in keys:
                extend_series(key, [month_obs(y, m, number(cell(r, c))) for y, m, r in table], f"Annex {n[1:]}", tol=0.005)
    rates = annex("A22", 1, 2, 3)
    for c, key in [(3, "qeb_rates__interbank_rate"), (4, "qeb_rates__tbill_91_day")]:
        extend_series(key, [month_obs(y, m, number(cell(r, c)) or None) for y, m, r in rates], "Annex 22", tol=0.06, absolute=True)
    for stock, growth in [("monetary_M2", "monetary_M2_growth_yoy"), ("monetary_private_credit", "monetary_private_credit_growth_yoy")]:
        if stock in cme_extended:
            extend_growth(stock, growth)

    # Annexes found nowhere else: reserves and import cover, the treasury, federal receipts and spending, labour migration.
    table = annex("A10", 2, 3, 4)
    for c, key, label, unit, f in [(5, "gross_usd", "Gross foreign exchange reserves of the banking system", "USD million", 1),
                                   (4, "gross_npr", "Gross foreign exchange reserves of the banking system, in rupees", "NPR million", 1000),
                                   (6, "import_cover_goods", "Import cover of reserves: merchandise imports", "Months", 1),
                                   (7, "import_cover_goods_services", "Import cover of reserves: merchandise and services imports", "Months", 1)]:
        add_series(f"cme_reserves__{key}", label, unit, "Monthly", [month_obs(y, m, (number(cell(r, c)) or 0) * f or None) for y, m, r in table], src,
                   note("Annex 10") + " End of month; NRB and banks and financial institutions together.", category="External", group="Exchange rate and reserves",
                   nature="stock" if unit != "Months" else "rate")
    add_series("cme_treasury_position", "Government treasury position (cash balance at NRB)", "NPR million", "Monthly",
               [month_obs(y, m, number(cell(r, 4))) for y, m, r in annex("A14", 2, 3, 4)], src, note("Annex 14") + " End of month, banking transactions basis.",
               category="Fiscal", group="Sub-national and cash position", nature="stock")
    table = annex("A19", 2, 3, 4)
    for n_, (c, key, label, target) in enumerate([(4, "tax_revenue", "Tax revenue", None), (5, "non_tax_revenue", "Non-tax revenue", None),
                                                 (6, "total_revenue", "Total revenue", "gbo__revenue"), (7, "other_receipts", "Other receipts", None),
                                                 (8, "grants", "Grants", None), (9, "total_receipts", "Total receipts", None),
                                                 (10, "recurrent_expenditure", "Recurrent expenditure", "gbo__recurrent_expenditure"),
                                                 (11, "capital_expenditure", "Capital expenditure", "gbo__capital_expenditure"),
                                                 (12, "financing_expenditure", "Financing expenditure", "gbo__financial_expenditure"),
                                                 (13, "total_expenditure", "Total expenditure", "gbo__total_expenditure")]):
        obs = flows(table, c)
        add_series(f"cme_fcgo__{key}", f"Federal government, monthly: {label.lower()}", "NPR million", "Monthly", obs, src,
                   note("Annex 19") + " Monthly amount, from the cumulative figures of the Financial Comptroller General Office.", category="Fiscal",
                   group="Federal receipts and spending by month (FCGO)", nature="flow", order=n_)
        if target:
            before = len(warnings)
            if extend_series(target, obs, "Annex 19", tol=0.02) is None:
                del warnings[before:]                      # a different accounting basis; the FCGO series stands on its own
    rows = grab("A13")
    starts = [i for i, r in enumerate(rows) if clean(cell(r, 2)).lower() == "month"]
    for n_block, head in enumerate(starts):
        end = starts[n_block + 1] if n_block + 1 < len(starts) else len(rows)
        title = " ".join(clean(v) for r in rows[max(0, head - 3):head] for v in r).lower()
        kind, words = ("renew", "renewed approvals") if "renew" in title else ("new", "new approvals")
        table = annex("A13", 1, 2, 3, rows[head + 1:end])
        names = [(c, clean(v)) for c, v in enumerate(rows[head], start=1) if c > 2 and clean(v)]
        for n_, (c, name) in enumerate(sorted(names, key=lambda z: z[1].lower() != "total")):
            add_series(f"cme_migrants_{kind}__{slug(name)}", f"Labour permits for foreign employment, {words}: {'all countries' if name.lower() == 'total' else name}",
                       "Number", "Monthly", [month_obs(y, m, number(cell(r, c))) for y, m, r in table], src,
                       note("Annex 13") + " Permits issued in the Nepali month.", category="External", group="Labour migration", nature="flow", order=n_block * 100 + n_)

    # Table 65: monthly path of the main indicators, in Rs billion.
    rows = grab("65")
    head = next((i for i, r in enumerate(rows[:12]) if sum(1 for v in r if span_end(v)) >= 10), None)
    mei = {}
    if head is not None:
        year, cols = None, {}
        years = next((r for r in rows[:head] if sum(1 for v in r if re.fullmatch(r"(19|20)\d{2}", clean(v))) >= 3), [])
        for c, label in enumerate(rows[head], start=1):
            if re.fullmatch(r"(19|20)\d{2}", clean(cell(years, c))):
                year = int(clean(cell(years, c)))
            end = span_end(label)
            if end and year:
                cols[c] = (year + 1 if end == 1 else year, end)
        for r in rows[head + 1:]:
            name = clean(cell(r, 1))
            if name and not name.lower().startswith("source"):
                mei[name.lower()] = [month_obs(y, m, number(cell(r, c))) for c, (y, m) in cols.items()]
    pick = lambda start: next((v for k, v in mei.items() if k.startswith(start)), [])      # noqa: E731
    scaled = lambda obs, f: [o | {"value": o["value"] * f} for o in obs if o["value"] is not None]   # noqa: E731
    for start, targets in [("exports", ["qeb_trade__exports_total", "bop_goods_credit"]), ("imports", ["qeb_trade__imports_total", "bop_goods_debit"]),
                           ("travel income", ["bop_travel_credit"]), ("travel spending", ["bop_travel_debit"]),
                           ("remittance", ["bop_o_w_workers_remittances_credit"]), ("government expenditure", ["gbo__total_expenditure"]),
                           ("current expenditure", ["gbo__recurrent_expenditure"]), ("capital expenditure", ["gbo__capital_expenditure"]),
                           ("revenue", ["gbo__revenue"])]:
        obs = scaled(pick(start), 1000)
        for key in targets:
            before = len(warnings)
            if extend_series(key, obs, "Table 65", tol=0.02) is not None:
                del warnings[before:]
                break
            if key != targets[-1]:
                del warnings[before:]              # the next candidate may be the matching definition
    for start, key, label in [("consumer price inflation (compared", "overall", "Overall"), ("food and beverage", "food_and_beverages", "Food and beverages"),
                              ("non food", "non_food_and_services", "Non-food and services")]:
        add_series(f"cme_cpi_mom__{key}", f"Consumer prices, change on the previous month: {label}", "Percent", "Monthly", pick(start), src,
                   note("65") + " Percent change of the index from the previous month.", category="Prices", group="Consumer prices, month-on-month", nature="rate")
    for start, key, label, stock, growth in [("deposit mobil", "deposit_mobilisation", "Deposit mobilisation of banks and financial institutions, monthly change", "monetary_bfi_deposits", "monetary_bfi_deposits_growth_yoy"),
                                             ("private sector credit", "private_sector_credit", "Private sector credit of banks and financial institutions, monthly change", "monetary_private_credit", "monetary_private_credit_growth_yoy")]:
        flow = scaled(pick(start), 1000)
        add_series(f"cme_flow__{key}", label, "NPR million", "Monthly", flow, src, note("65") + " Change in the outstanding amount during the month.",
                   category="Monetary", group="Monetary aggregates", nature="flow")
        s = series.get(stock)
        if s and flow and stock not in cme_extended:
            # Build the level forward from the last published one, if the published levels moved by these changes before.
            level = {o["date"]: o["value"] for o in s["observations"]}
            dates = sorted(level)
            checks = [abs((level[d] - level[p]) - f["value"]) / abs(level[d]) for p, d in zip(dates, dates[1:]) for f in flow if f["date"] == d][-12:]
            if len(checks) >= 6 and sorted(checks)[len(checks) // 2] <= 0.003:
                run, out = level[dates[-1]], []
                for f in flow:
                    if f["date"] > dates[-1]:
                        run += f["value"]
                        out.append(f | {"value": run})
                contiguous = all((int(b["date"][:4]) * 12 + int(b["date"][5:7])) - (int(a["date"][:4]) * 12 + int(a["date"][5:7])) == 1
                                 for a, b in zip([{"date": dates[-1]}] + out, out))
                if out and contiguous:
                    keys = set(s["observations"][-1])
                    s["observations"] += [{k: v for k, v in o.items() if k in keys} for o in out]
                    s["note"] = (s["note"] + " " if s["note"] else "") + f"Levels after {dates[-1][:7]} add the monthly changes in NRB's {CME_TITLE} tables (Table 65) to the last published level and are provisional."
                    cme_extended[stock] = len(out)
                    provisional_from[stock] = out[0]["date"]
                    extend_growth(stock, growth)
            else:
                warnings.append(f"{CME_TITLE}, Table 65: monthly changes do not reproduce {stock}; its level was not carried forward.")

    # Annex 2: consumer and wholesale price indices with year-on-year changes.
    fy = None
    price = defaultdict(list)
    for r in grab("A2"):
        fy = fy_start(cell(r, 1)) or fy
        m = month_num(cell(r, 2))
        if fy and m and number(cell(r, 3)) is not None:
            for c, key in [(3, "monthly_cpi__overall_index"), (4, "monthly_cpi__overall_inflation"), (5, "monthly_cpi__food_and_beverages_index"),
                           (6, "monthly_cpi__food_and_beverages_inflation"), (7, "monthly_cpi__non_food_and_services_index"),
                           (8, "monthly_cpi__non_food_and_services_inflation"), (9, "monthly_wpi__overall_index"), (10, "monthly_wpi__overall_inflation")]:
                d = fy_month_date(fy, m)
                price[key].append(month_obs(int(d[:4]), m, number(cell(r, c))))
    for key, obs in price.items():
        extend_series(key, obs, "Annex 2", tol=0.06 if key.endswith("inflation") else 0.005, absolute=key.endswith("inflation"))

    # Annex 7: balance of payments, cumulative within the fiscal year; monthly flows by differencing.
    fy, prev, bop = None, {}, defaultdict(list)
    for r in grab("A7"):
        if fy_start(cell(r, 2)):
            fy, prev = fy_start(cell(r, 2)), {}
        m = month_num(cell(r, 3))
        if not (fy and m):
            continue
        for c, key in [(4, "bop_current_account_net"), (5, "bop_goods_net"), (6, "bop_services_net"), (7, "bop_o_w_workers_remittances_credit")]:
            v = number(cell(r, c))
            if v is None:
                continue
            d = fy_month_date(fy, m)
            bop[key].append(month_obs(int(d[:4]), m, v - prev.get(c, 0.0)))
            prev[c] = v
    for key, obs in bop.items():
        if key not in cme_extended:
            extend_series(key, obs, "Annex 7", tol=0.03)

    # Table 32: US dollar exchange rate, month end and monthly average (middle rates).
    fy, fx = None, defaultdict(list)
    for r in grab("32"):
        fy = fy_start(cell(r, 2)) or fy
        m = month_num(cell(r, 3))
        if fy and m and "average" not in clean(cell(r, 3)).lower():
            d = fy_month_date(fy, m)
            fx["qeb_fx__usd_period_end"].append(month_obs(int(d[:4]), m, number(cell(r, 6))))
            fx["qeb_fx__usd_average"].append(month_obs(int(d[:4]), m, number(cell(r, 9))))
    for key, obs in fx.items():
        extend_series(key, obs, "Table 32", tol=0.003)

    # Table 57: Treasury bill rates, fiscal years across the columns in a 91-day and a 364-day block.
    rows = grab("57")
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if is_ad_fiscal_year(v)) >= 4), None)
    if head is not None:
        block, cols = None, {}
        for c in range(1, len(rows[head]) + 1):
            tag = clean(cell(rows[head - 1], c)).lower()
            block = "qeb_rates__tbill_91_day" if "91" in tag else "qeb_rates__tbill_364_day" if "364" in tag else block
            if block and is_ad_fiscal_year(cell(rows[head], c)):
                cols[c] = (block, fy_start(cell(rows[head], c)))
        bills = defaultdict(list)
        for r in rows[head + 1:]:
            m = month_num(cell(r, 2)) if "average" not in clean(cell(r, 2)).lower() else None
            if m:
                for c, (key, fy0) in cols.items():
                    v = number(cell(r, c))
                    if v:                               # zero: no auction that month
                        d = fy_month_date(fy0, m)
                        bills[key].append(month_obs(int(d[:4]), m, v))
        for key, obs in bills.items():
            extend_series(key, obs, "Table 57", tol=0.06, absolute=True)

    # Table 56: interbank rate among commercial banks, last and current fiscal year.
    rows = grab("56")
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if is_ad_fiscal_year(v)) >= 2), None)
    if head is not None:
        rate_cols = [(c + 1, fy_start(cell(rows[head], c))) for c in range(2, 6) if is_ad_fiscal_year(cell(rows[head], c))][:2]
        inter = []
        for r in rows[head + 2:]:
            m = month_num(cell(r, 1))
            if m and "total" not in clean(cell(r, 1)).lower():
                for c, fy0 in rate_cols:
                    v = number(cell(r, c))
                    if v:
                        d = fy_month_date(fy0, m)
                        inter.append(month_obs(int(d[:4]), m, v))
        extend_series("qeb_rates__interbank_rate", inter, "Table 56", tol=0.06, absolute=True)

    # Tables 31 and 37: reserves and money at the latest month (the months in between are not in this issue).
    def endpoints(rows, wanted, table, tol=0.005):
        head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if month_num(v)) >= 3), None)
        if head is None:
            return
        cols = {}
        for c, label in enumerate(rows[head], start=1):
            y, m = clean(cell(rows[head - 1], c)), month_num(label)
            if m and re.fullmatch(r"(19|20)\d{2}", y):
                cols[c] = (int(y), m)
        section = ""
        for r in rows[head + 1:]:
            name = (clean(cell(r, 1)) or clean(cell(r, 2)) or clean(cell(r, 3))).lower()
            if re.match(r"^[a-z0-9]+\.", name):
                section = name
            for test, key in wanted:
                if test(name, section) and key not in cme_extended:
                    extend_series(key, [month_obs(y, m, number(cell(r, c))) for c, (y, m) in cols.items()], table, tol=tol, need=1)
    endpoints(grab("31"), [(lambda n, s: n.startswith("a. nepal rastra bank"), "qeb_reserves__total"),
                           (lambda n, s: n.startswith("2. foreign exchange"), "qeb_reserves__foreign_exchange"),
                           (lambda n, s: n == "convertible" and s.startswith("2. foreign exchange"), "qeb_reserves__convertible"),
                           (lambda n, s: n == "inconvertible" and s.startswith("2. foreign exchange"), "qeb_reserves__inconvertible")], "Table 31")
    endpoints(grab("37"), [(lambda n, s: bool(re.match(r"^(\d+\.\s*)?broad money( \(m2\))?$", n)), "monetary_M2"),
                           (lambda n, s: bool(re.match(r"^(\d+(\.\d+)?\.?\s*)?(narrow )?money( supply)? \(m1\)$", n)), "monetary_M1")], "Table 37")
    extend_growth("monetary_M2", "monetary_M2_growth_yoy")
    extend_growth("monetary_M1", "monetary_M1_growth_yoy")

    # Table 64: electronic payments, number and value of transactions by instrument.
    rows, block = grab("64"), None
    i = 0
    while i < len(rows):
        text = " ".join(clean(v) for v in rows[i]).lower()
        if "no. of transaction" in text or "number of transaction" in text:
            block = ("count", "number of transactions", "Number")
        elif "total amount" in text or "amount (rs" in text:
            block = ("amount", "value of transactions", "NPR million")
        if block and sum(1 for v in rows[i] if span_end(v)) >= 6:
            fy, cols = None, {}
            for c, label in enumerate(rows[i], start=1):
                fy = fy_start(cell(rows[i - 1], c)) or fy
                end = span_end(label)
                if end and fy:
                    d = fy_month_date(fy, end)
                    cols[c] = (int(d[:4]), end)
            i += 1
            while i < len(rows) and clean(cell(rows[i], 2)) and not clean(cell(rows[i], 2)).lower().startswith("particular"):
                name = re.sub(r"[*†#]+", "", clean(cell(rows[i], 2))).strip()
                if name and not name.startswith("("):
                    add_series(f"cme_epay__{slug(name)}_{block[0]}", f"Electronic payments: {name}, {block[1]}", block[2], "Monthly",
                               [month_obs(y, m, number(cell(rows[i], c))) for c, (y, m) in cols.items()], src, note("64"),
                               category="Financial sector", group="Electronic payments", nature="flow")
                i += 1
            block = None
            continue
        i += 1

    # Table 27: tourist arrivals by calendar month.
    rows = grab("27")
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if re.fullmatch(r"(19|20)\d{2}\s*[A-Za-z]?", clean(v))) >= 8), None)
    if head is not None:
        years = {c: int(clean(v)[:4]) for c, v in enumerate(rows[head], start=1) if re.fullmatch(r"(19|20)\d{2}\s*[A-Za-z]?", clean(v))}
        obs = []
        for r in rows[head + 1:]:
            m = month_num(cell(r, 2))
            if m and "total" not in clean(cell(r, 2)).lower():
                obs += [{"date": mid_month(y, m), "period": f"{y:04d}-{m:02d}", "value": number(cell(r, c))} for c, y in years.items()]
        add_series("cme_tourist_arrivals", "Tourist arrivals", "Number", "Monthly", [o for o in obs if o["value"]], src,
                   note("27") + " Arrivals in the calendar month (January is 1 to 31 January), shown at the middle of that month.",
                   category="External", group="Tourism", nature="flow")

    # ---- Annual annexes: long fiscal-year histories (most start in 1974/75), and the quarterly wage index.
    def fy_table(n, fy_col, first_value_col):
        """Rows of an annual annex as (fiscal-year label, row)."""
        out, seen = [], set()
        for r in grab(n):
            start = fy_start(cell(r, fy_col))
            if start and start not in seen and any(number(cell(r, c)) is not None for c in range(first_value_col, first_value_col + 4)):
                seen.add(start)
                out.append((fy_label(start), r))
        return out

    def fy_obs(table, c, scale=1.0):
        return [{"date": annual_date(fy), "period": fy, "fiscal_year": fy, "value": v * scale}
                for fy, r in table if (v := number(cell(r, c))) is not None]

    def agrees(key, obs, table, tol=0.01):
        """Warn when an annual annex and a series already in the database disagree on the years they share."""
        have = {o["date"]: o["value"] for o in series.get(key, {}).get("observations", [])}
        gaps = sorted(abs(have[o["date"]] - o["value"]) / max(abs(have[o["date"]]), 1e-9) for o in obs if o["date"] in have)
        if gaps and gaps[len(gaps) // 2] > tol:
            warnings.append(f"{CME_TITLE}, {table}: annual figures differ from {key} (median gap {gaps[len(gaps) // 2]:.2%}).")

    gdp_note = " Share of nominal GDP as published by NRB; the GDP series was rebased in 2010/11."

    table = fy_table("A6", 2, 4)
    bop_note = note("Annex 6") + " Fiscal-year totals; a minus sign is a deficit. The latest year is provisional."
    for c, key, label in [(4, "goods_services_balance", "Net exports of goods and services"), (5, "current_account", "Current account balance"),
                          (6, "overall_balance", "Balance of payments (overall balance)"), (7, "workers_remittances", "Workers' remittances")]:
        add_series(f"cme_bop_annual__{key}", f"{label}, annual", "NPR million", "Annual", fy_obs(table, c), src, bop_note,
                   category="External", group="Balance of payments, annual summary", nature="flow")
        add_series(f"cme_bop_annual__{key}_share_of_gdp", f"{label}, share of GDP, annual", "Percent", "Annual", fy_obs(table, c + 4), src,
                   bop_note + gdp_note, category="External", group="Balance of payments, annual summary", nature="rate")

    table = fy_table("A8", 2, 4)
    trade_note = note("Annex 8") + " Customs data, fiscal-year totals. The latest year is provisional."
    for c, key, label in [(4, "exports", "Goods exports"), (5, "imports", "Goods imports"), (6, "balance", "Trade balance"), (7, "total", "Total goods trade")]:
        if key == "total":
            add_series("cme_trade_annual__total", "Total goods trade (exports plus imports), annual", "NPR million", "Annual", fy_obs(table, c), src,
                       trade_note, category="External", group="Merchandise trade, annual", nature="flow")
        else:
            agrees(f"qeb_trade__{key}_total_annual", fy_obs(table, c), "Annex 8")
        add_series(f"cme_trade_annual__{key}_share_of_gdp", f"{label}, share of GDP, annual", "Percent", "Annual", fy_obs(table, c + 8), src,
                   trade_note + gdp_note, category="External", group="Merchandise trade, annual", nature="rate")

    table = fy_table("A11", 2, 4)
    for c, key, label, unit, f in [(5, "gross_usd", "Gross foreign exchange reserves of the banking system", "USD million", 1),
                                   (4, "gross_npr", "Gross foreign exchange reserves of the banking system, in rupees", "NPR million", 1000),
                                   (6, "import_cover_goods", "Import cover of reserves: merchandise imports", "Months", 1),
                                   (7, "import_cover_goods_services", "Import cover of reserves: merchandise and services imports", "Months", 1)]:
        add_series(f"cme_reserves__{key}_annual", label + ", annual", unit, "Annual", fy_obs(table, c, f), src,
                   note("Annex 11") + " At mid-July, the end of the fiscal year; NRB and banks and financial institutions together.",
                   category="External", group="Exchange rate and reserves", nature="stock" if unit != "Months" else "rate")

    # Annex 12: international investment position at mid-July.
    rows = grab("A12")
    is_year = lambda v: re.fullmatch(r"(19|20)\d{2}\s*[A-Za-z]?", clean(v))                 # noqa: E731
    head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if is_year(v)) >= 5), None)
    if head is not None:
        years = {c: int(clean(v)[:4]) for c, v in enumerate(rows[head], start=1) if is_year(v)}
        side, parent, order = None, "", 0
        for r in rows[head + 1:]:
            sn, name = clean(cell(r, 1)), re.sub(r"\*+", "", clean(cell(r, 2))).strip()
            if sn.lower().startswith("net iip"):
                key, label = "net", "Net international investment position"
            elif sn in ("A", "B"):
                side = "assets" if sn == "A" else "liabilities"
                key, label = side, f"International investment position: total {side}"
            elif side and sn.isdigit() and name:
                parent = name.lower().replace("investments", "investment")
                key, label = f"{side}_{slug(parent)}", f"International investment position, {side}: {parent}"
            elif side and not sn and name:
                key = f"{side}_{slug(parent)}_{slug(re.sub(r'[(].*', '', name))}"
                label = f"International investment position, {side}: {parent}, {name.lower().replace('special drawing right', 'special drawing rights')}"
            else:
                continue
            obs = [{"date": f"{y:04d}-07-01", "period": fy_label(y - 1), "fiscal_year": fy_label(y - 1), "value": number(cell(r, c))} for c, y in years.items()]
            order += 1
            if not any(o["value"] for o in obs):                # a line NRB reports as nil in every year
                continue
            add_series(f"cme_iip__{key}", label, "NPR million", "Annual", obs, src,
                       note("Annex 12") + " Position at mid-July, resident and non-resident basis. Direct investment is from NRB's survey; "
                       "the latest year is an estimate.", category="External", group="International investment position", nature="stock", order=order)

    # Annexes 15 and 17: the government budget on the Economic Survey basis, in rupees and as a share of GDP.
    budget = [(3, "recurrent_expenditure", "recurrent expenditure"), (4, "capital_expenditure", "capital expenditure"),
              (5, "financial_expenditure", "financial expenditure (financing provision)"), (6, "total_expenditure", "total expenditure"),
              (7, "revenue", "revenue"), (8, "foreign_grants", "foreign grants"), (9, "foreign_loans", "foreign loans"),
              (10, "foreign_assistance", "foreign assistance (grants and loans)"), (11, "domestic_borrowing", "domestic borrowing")]
    budget_note = (" From the Economic Survey and budget speeches, so it differs from NRB's monthly cash-basis series. Reported on the Government "
                   "Finance Statistics 2001 basis from 2009/10; before 2004/05 spending was classed as regular and development. Revenue includes "
                   "other receipts. The latest year is a preliminary estimate and the year before a revised estimate.")
    levels, shares = fy_table("A15", 1, 3), fy_table("A17", 1, 3)
    for n_, (c, key, label) in enumerate(budget):
        add_series(f"cme_budget_annual__{key}", f"Government budget: {label}, annual", "NPR million", "Annual", fy_obs(levels, c), src,
                   note("Annex 15") + budget_note, category="Fiscal", group="Government budget, annual", nature="flow", order=n_)
        add_series(f"cme_budget_annual__{key}_share_of_gdp", f"Government budget: {label}, share of GDP, annual", "Percent", "Annual", fy_obs(shares, c), src,
                   note("Annex 17") + budget_note + gdp_note, category="Fiscal", group="Government budget, share of GDP", nature="rate", order=n_)
    debt = fy_table("A18", 1, 3)
    for c, key in [(3, "domestic"), (4, "external"), (5, "total")]:
        agrees(f"qeb_debt__{key}_annual", fy_obs(debt, c), "Annex 18")
    agrees("annual_cpi_national__overall_cpi", fy_obs(fy_table("A1", 1, 3), 3), "Annex 1")

    # Annexes 23 to 25: money, credit and interest rates at mid-July.
    money = [(3, "m1", "Narrow money (M1)"), (4, "m2", "Broad money (M2)"), (5, "domestic_credit", "Domestic credit"),
             (6, "private_sector_credit", "Private sector credit"), (7, "deposits", "Deposits of banks and financial institutions")]
    levels, shares = fy_table("A23", 1, 3), fy_table("A25", 1, 3)
    for n_, (c, key, label) in enumerate(money):
        add_series(f"cme_money_annual__{key}", f"{label}, annual", "NPR million", "Annual", fy_obs(levels, c), src,
                   note("Annex 23") + " Outstanding at mid-July. Development banks and finance companies are included from 2010/11, so the series has a break there.",
                   category="Monetary", group="Money and credit, annual", nature="stock", order=n_)
        add_series(f"cme_money_annual__{key}_share_of_gdp", f"{label}, share of GDP, annual", "Percent", "Annual", fy_obs(shares, c), src,
                   note("Annex 25") + " Outstanding at mid-July as a share of nominal GDP. Development banks and finance companies are included from 2010/11, and NRB has not updated the earlier ratios for the rebased GDP, so the series has a break there.",
                   category="Monetary", group="Money and credit, annual", nature="rate", order=10 + n_)
    rate_cols = [(7, "tbill_91_day", "91-day Treasury bill rate"), (9, "interbank_rate", "Interbank rate (commercial banks)"),
                 (10, "weighted_average_deposit_rate", "Weighted average deposit rate (commercial banks)"),
                 (11, "weighted_average_lending_rate", "Weighted average lending rate (commercial banks)"), (12, "base_rate", "Base rate (commercial banks)")]
    rate_obs = {key: [] for _, key, _ in rate_cols}
    for r in grab("A24"):
        when = cell(r, 1)
        if hasattr(when, "year"):
            y = when.year if when.month == 7 else None
        else:
            m = re.match(r"\s*((?:19|20)\d{2})\s+Jul", clean(when))
            y = int(m.group(1)) if m else None
        if y:
            for c, key, _ in rate_cols:
                if (v := number(cell(r, c))) is not None:
                    rate_obs[key].append({"date": f"{y:04d}-07-01", "period": fy_label(y - 1), "fiscal_year": fy_label(y - 1), "value": v})
    for c, key, label in rate_cols:
        add_series(f"cme_rates__{key}_annual", f"{label}, at mid-July (annual)", "Percent", "Annual", rate_obs[key], src,
                   note("Annex 24") + " The rate for the month ending mid-July, the last month of the fiscal year.",
                   category="Monetary", group="Policy and market interest rates", nature="rate")

    # Annexes 3 to 5: the salary and wage rate index by province, industry and occupation, every quarter since 2004.
    renames = {"agriculture, forestry & fishing": "Agriculture, forestry and fishing",
               "wholesale and retail trade; repair of motor vehicles and motorcycles": "Wholesale and retail trade",
               "public administartion and defence": "Public administration and defence", "others": "Other occupations",
               "skilled agricultural, forestry & fishery workers": "Skilled agricultural, forestry and fishery workers",
               "plant and machine operators & assemblers": "Plant and machine operators and assemblers"}

    def merge_history(key, new, tol, absolute=False):
        """Add the quarters an existing series lacks, before and after, when both sources agree where they overlap."""
        s = series[key]
        have = {o["date"]: o["value"] for o in s["observations"]}
        gaps = sorted(abs(have[o["date"]] - o["value"]) / (1 if absolute else max(abs(have[o["date"]]), 1e-9)) for o in new if o["date"] in have)
        if len(gaps) < 3 or gaps[len(gaps) // 2] > tol:
            warnings.append(f"{CME_TITLE}, Annex 3: does not match {key} on the quarters they share; the series was left as it is.")
            return
        first, last = s["observations"][0]["date"], s["observations"][-1]["date"]
        older, newer = [o for o in new if o["date"] < first], [o for o in new if o["date"] > last]
        s["observations"] = older + s["observations"] + newer
        s["note"] += f" Quarters before {first[:7]} and after {last[:7]} are from NRB's {CME_TITLE} tables (Annex 3)."
        if newer:
            provisional_from[key], cme_extended[key] = newer[0]["date"], len(newer)

    for n, kind, suffix in [("A3", "province", " province"), ("A4", "industry", ""), ("A5", "occupation", "")]:
        rows = grab(n)
        head = next((i for i, r in enumerate(rows[:10]) if sum(1 for v in r if clean(v).lower().startswith("% growth")) >= 3), None)
        if head is None:
            continue
        quarters = []
        for r in rows[head + 1:]:
            m = re.match(r"\s*((?:19|20)\d{2})\s+([A-Za-z]{3})", clean(cell(r, 1)))
            mo = MONTHS.get(m.group(2).lower()) if m else None
            if mo in (10, 1, 4, 7):
                y = int(m.group(1))
                start = y if mo >= 8 else y - 1
                quarters.append(({"date": mid_month(y, mo), "fiscal_year": fy_label(start), "period": f"{fy_label(start)} Q{fiscal_quarter(mo)}"}, r))
        for c, v in enumerate(rows[head], start=1):
            name = clean(v)
            if c < 3 or not name or name.lower().startswith("% growth"):
                continue
            index = [base | {"value": x} for base, r in quarters if (x := number(cell(r, c))) is not None]
            change = [base | {"value": x} for base, r in quarters if (x := number(cell(r, c + 1))) is not None]
            if name.lower().startswith("overall"):
                if n == "A3":
                    for key, obs, tol, absolute in [("quarterly_swri__overall_index", index, 0.005, False), ("quarterly_swri__overall_change", change, 0.06, True)]:
                        if key in series:
                            merge_history(key, obs, tol, absolute)
                continue
            shown = renames.get(name.lower(), name[:1].upper() + name[1:].lower()) + suffix
            wage_note = (note(f"Annex {n[1:]}") + " Base year 2023/24 = 100; earlier quarters are NRB's back-linked series. "
                         "The latest quarter is provisional.")
            add_series(f"cme_swri_{kind}__{slug(shown.replace(' province', ''))}", f"Salary and wage rate index: {shown}", "Index", "Quarterly", index, src,
                       wage_note, category="Prices", group=f"Salary and wage rates by {kind}", nature="index")
            add_series(f"cme_swri_{kind}__{slug(shown.replace(' province', ''))}_change", f"Salary and wage rate growth, year-on-year: {shown}", "Percent",
                       "Quarterly", change, src, wage_note, category="Prices", group=f"Salary and wage rates by {kind}", nature="rate")
    wb.close()
    if cme_extended:
        newest = max(series[k]["observations"][-1]["date"] for k in cme_extended)
        print(f"{CME_TITLE}: carried {len(cme_extended)} series forward to {newest[:7]}")


# --------------------------------------------------------------------------- output
METHODOLOGY = {
    "dates": "Monthly observations are dated on the 15th of the Gregorian month in which the Nepali month ends "
             "(mid-August is the end of Shrawan, the first month of the fiscal year). Quarterly GDP is dated on the first day "
             "of the quarter; annual observations on 1 July of the year in which the fiscal year ends.",
    "fiscal_and_bop": "Government budgetary operations and the balance of payments are published as cumulative "
                      "fiscal-year-to-date figures. They are differenced within each fiscal year to obtain monthly flows; "
                      "the first month equals the first cumulative figure and negative revisions are retained.",
    "gdp": "Quarterly GDP keeps the four published tables apart: unadjusted year-on-year growth, seasonally adjusted "
           "quarter-on-quarter growth, and unadjusted and seasonally adjusted levels at 2010/11 basic prices. The tables are "
           "read from the National Statistics Office's own quarterly workbook or from NRB's copy of it, whichever reaches "
           "the later quarter.",
    "bop_history": "The monthly balance of payments is on NRB's BPM6 presentation from 2022/23. Earlier months, back to "
                   "2000/01, are taken from NRB's BPM5 presentation for the lines that are the same account under both; each "
                   "pair is compared on the months both cover before it is joined, and data/nrb/bop_merge_report.json lists the result.",
    "prices": "Monthly CPI is on base 2023/24 = 100; observations published on base 2014/15 = 100 are rescaled so that "
              "2023/24 averages 100. Year-on-year inflation rates are kept exactly as published.",
    "monetary": "Monetary, central bank and banking series are end-of-month stocks, kept as published. Growth rates in the "
                "Monetary Aggregates worksheet are NRB-reported.",
    "units": "NPR million unless stated; ratios, rates and growth are in percent.",
}


# --------------------------------------------------------------------------- economic activities study
# NRB's Economic Activities Study surveys major industries twice a year. Its tables workbook is typed in the
# Preeti font, so product names arrive as Latin letters; they are matched to English names here.
ACTIVITY_PRODUCTS = {
    "jg:ktL l3p": "Vegetable ghee", "tf]/Lsf] t]n": "Mustard oil", "e6df;sf] t]n": "Soybean oil", 'k|zf]lwt b"w': "Processed milk", "rfdn": "Rice",
    "ux'+sf] lk7f]": "Wheat flour", "kz'bfgf": "Animal feed", "lj:s'6": "Biscuits", "kfp/f]6L": "Bread", "lrgL": "Sugar", "rsn]6": "Chocolate and confectionery",
    "rfprfp": "Noodles", "k|zf]lwt lrof": "Processed tea", "dlb/f": "Liquor", "ljo/": "Beer", "xNsf k]o kbfy{": "Soft drinks", "r'/f]6": "Cigarettes",
    "wfuf]": "Yarn", "l;Gy]l6s sk8f": "Synthetic textiles", ";'lt sk8f": "Cotton textiles", "9fsfsf sk8f": "Dhaka cloth", "klZdgf": "Pashmina",
    "ufd]{06": "Garments", "un}+rf": "Carpets", "/f8L kfvL": "Woollen rugs (radi pakhi)", "h'6sf ;fdfg": "Jute goods", "k|zf]lwt 5fnf": "Processed leather",
    "sRrf 5fnf": "Raw hides", "lr/]sf] sf7": "Sawn timber", "KnfO{p8": "Plywood", "kmlg{r/": "Furniture", "sfuh": "Paper", "/f]lhg": "Rosin",
    "No'a cfon": "Lubricating oil", "/+u (Paints)": "Paints", "Tablet": "Medicines: tablets", "Capsule": "Medicines: capsules", "Ointment": "Medicines: ointments",
    "Dry Syrup": "Medicines: dry syrup", "Liquid": "Medicines: liquids", ";fa'g": "Soap", "Knfli6ssf ;fdfg": "Plastic goods", "kf]lnlyg kfOk": "Polythene pipe",
    "O{+6f": "Bricks", "l;d]06": "Cement", "s+qmL6": "Concrete", "x\\o'd kfO{k": "Hume pipe", "kmnfdsf] 58 tyf klQ tyf ;fdfgx?": "Iron rods, strips and sections",
    "l:6nhGo pTkfbg": "Steel products", "lh=cfO{ tf/": "Galvanised iron wire", "lh=cfO{=kfO{k": "Galvanised iron pipe", "3/]n' wft'sf ;fdfg": "Household metal utensils",
    "cfNd'lgod pTkfbg": "Aluminium products", "lah'nLsf tf/ / s]a'n": "Electrical wires and cables", "6fG;kmd{{/": "Transformers", '6fo/ tyf 6\\o"j': "Tyres and tubes",
    "5fnfsf] h'Qf": "Leather shoes", "sk8fsf] h'Qf": "Cloth shoes", "rKkn": "Slippers", "ljh'nL": "Electricity (hydropower)",
}
ACTIVITY_AVERAGE = "cf};t Ifdtf pkof]u"
PROVINCES = ["Koshi", "Madhesh", "Bagmati", "Gandaki", "Lumbini", "Karnali", "Sudurpashchim"]


def read_activity_tables():
    wb, path = open_workbook("economic_activities_tables", "Economic-Activities-Study-Tables*.xls*", title="Economic Activities Study tables")
    if not wb:
        return
    # The fiscal year is in the name NRB gave the file, in Bikram Sambat: 2082-83 is 2025/26.
    start = None
    try:
        manifest = json.loads((ROOT / "workbook_manifest.json").read_text(encoding="utf-8"))
        url = next((m.get("source_url") or "" for m in manifest if m.get("dataset") == "economic_activities_tables"), "")
        hit = re.search(r"(20[6-9]\d)\D{1,3}(\d{2})(?!\d)", url.translate(str.maketrans("०१२३४५६७८९", "0123456789")))
        start = int(hit.group(1)) - 57 if hit else None
    except (OSError, ValueError):
        pass
    if not start:
        warnings.append(f"{path.name}: the fiscal year of the tables could not be read from the file's address; capacity utilisation was skipped.")
        wb.close()
        return
    this, last = fy_label(start), fy_label(start - 1)
    sheets = {re.sub(r"[^a-z0-9]", "", ws.title.lower()): ws for ws in wb.worksheets}
    note = (f"NRB Economic Activities Study, annual report {this}, Table 7. Production of the surveyed industries as a share of their installed capacity. "
            "The study covers a sample of major industries, so it is an indication and not a census.")

    def pair(before, now):
        out = []
        for fy, v in ((last, number(before)), (this, number(now))):
            if v is not None and 0 < v <= 150:
                out.append({"date": annual_date(fy), "period": fy, "fiscal_year": fy, "value": round(v, 2)})
        return out

    unknown = []
    for n_, r in enumerate(sheet_rows(sheets["table7a"]) if "table7a" in sheets else []):
        name = clean(cell(r, 2))
        if name == ACTIVITY_AVERAGE:
            add_series("eas_capacity__average", "Industrial capacity utilisation: average of the surveyed industries", "Percent", "Annual", pair(cell(r, 6), cell(r, 7)), path.name,
                       note, category="Real sector", group="Industrial capacity utilisation", nature="rate", order=0)
            add_series("eas_capacity__weighted_average", "Industrial capacity utilisation: weighted average of the surveyed industries", "Percent", "Annual",
                       pair(cell(r, 9), cell(r, 10)), path.name, note + " Weighted by NRB's industry weights.", category="Real sector",
                       group="Industrial capacity utilisation", nature="rate", order=1)
        elif name in ACTIVITY_PRODUCTS:
            english = ACTIVITY_PRODUCTS[name]
            add_series("eas_capacity__" + slug(english), f"Capacity utilisation: {lower_first(english)}", "Percent", "Annual", pair(cell(r, 6), cell(r, 7)), path.name, note,
                       category="Real sector", group="Industrial capacity utilisation", nature="rate", order=10 + n_)
        elif name and number(cell(r, 7)) is not None and number(cell(r, 5)) and name not in ("cGo",):
            unknown.append(name)
    if unknown:
        warnings.append(f"{path.name}: {len(unknown)} product name(s) in the capacity table are not in the builder's list and were left out.")
    if "table7a" not in sheets:
        warnings.append(f"{path.name}: the capacity utilisation table (Table 7a) was not found.")
    for r in sheet_rows(sheets["table7b"]) if "table7b" in sheets else []:
        if clean(cell(r, 2)) == ACTIVITY_AVERAGE:
            for i, province in enumerate(PROVINCES):
                add_series("eas_capacity_province__" + slug(province), f"Industrial capacity utilisation: {province} province", "Percent", "Annual",
                           pair(cell(r, 6 + 4 * i), cell(r, 7 + 4 * i)), path.name, note.replace("Table 7.", "Table 7(b).") + " Average of the industries surveyed in the province.",
                           category="Real sector", group="Industrial capacity utilisation by province", nature="rate", order=i)
    wb.close()



def main():
    RAW.mkdir(parents=True, exist_ok=True)
    read_quarterly_gdp()
    read_annual_national_accounts()
    read_annual_cpi()
    read_monthly_prices()
    read_monetary()
    read_banking_statistics()
    read_monthly_statistics_pages()
    read_gbo()
    read_bop()
    read_bulletin()
    read_cme()
    read_activity_tables()
    catalog = [{"id": k, "indicator": v["label"], "frequency": v["frequency"], "unit": v["unit"], "category": v["category"],
                "group": v["group"], "nature": v["nature"], "order": v["order"], "observations": len(v["observations"]),
                "start": v["observations"][0]["date"], "end": v["observations"][-1]["date"], "source": v["source"],
                "note": v["note"]} for k, v in series.items()]
    payload = {"title": "Nepal Macroeconomic Database", "version": 2,
               "generated_utc": datetime.now(timezone.utc).isoformat(),
               "sources": [{"name": "Nepal Rastra Bank", "url": "https://www.nrb.org.np/database-on-nepalese-economy/",
                            "workbooks": used_workbooks}],
               "series": series, "catalog": catalog, "warnings": warnings, "methodology": METHODOLOGY,
               "provisional_from": provisional_from}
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
