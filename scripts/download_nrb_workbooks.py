#!/usr/bin/env python3
"""Download the NRB workbooks behind the macroeconomic database and keep cell-preserving CSV extracts.

The current file for each dataset is looked up on NRB's "Database on Nepalese Economy" pages, so a
workbook that NRB re-uploads under a new month folder is picked up without editing this script. If a
page cannot be read, the last known address is used; if a download fails, the copy already in
data/nrb/raw is kept so that the database can still be rebuilt.

Usage:
    python scripts/download_nrb_workbooks.py            # discover, download, extract
    python scripts/download_nrb_workbooks.py --offline  # only rebuild extracts from data/nrb/raw
"""
from __future__ import annotations

import csv
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

from openpyxl import load_workbook

ROOT = Path("data/nrb")
RAW = ROOT / "raw"
EXTRACTED = ROOT / "extracted"
BASE = "https://www.nrb.org.np"
DATABASE = BASE + "/database-on-nepalese-economy/"
PAGES = {
    "real": [DATABASE + "real-sector/", BASE + "/?p=79307"],
    "fiscal": [DATABASE + "fiscal-sector/", BASE + "/?p=79303"],
    "financial": [DATABASE + "financial-sector/"],
    "external": [DATABASE + "external-sector/"],
    "banking": [BASE + "/category/monthly-statistics/?department=bfr", BASE + "/category/monthly-statistics/"],
    "bulletin": [BASE + "/category/economic-bulletin/quarterly-economic-bulletin/"],
}
# dataset -> (page, file-name pattern, last known address)
DATASETS = {
    "monthly_statistics": ("banking", r".+\.xlsx$", None),
    "annual_national_accounts": ("real", r"^National-Accounts(-\d+)?\.xlsx$",
                                 BASE + "/contents/uploads/2026/09/National-Accounts.xlsx"),
    "annual_cpi": ("real", r"^Consumer-Price-Index(-\d+)?\.xlsx$",
                   BASE + "/contents/uploads/2026/09/Consumer-Price-Index-1.xlsx"),
    "monthly_prices": ("real", r"^Price-Monthly(-\d+)?\.xlsx$",
                       BASE + "/contents/uploads/2026/09/Price-Monthly-1.xlsx"),
    "quarterly_gdp_new": ("real", r"^Quarterly-GDP-\d{4}.*\.xlsx$",
                          BASE + "/contents/uploads/2025/08/Quarterly-GDP-2081-82Q2.xlsx"),
    "monetary_survey": ("financial", r"^Monetary-survey.*\.xlsx$",
                        BASE + "/contents/uploads/2026/09/Monetary-survey-DDD.xlsx"),
    "government_budgetary_operation": ("fiscal", r"^Government-budgetary-operation(-\d+)?\.xlsx$",
                                       BASE + "/contents/uploads/2026/09/Government-budgetary-operation.xlsx"),
    "balance_of_payments_bpm6": ("external", r"^Balance-of-Payments-BPM6.*\.xlsx$",
                                 BASE + "/contents/uploads/2026/09/Balance-of-Payments-BPM6.xlsx"),
    # The same accounts in the earlier presentation, monthly from 2000/01: the history behind the BPM6 series.
    "balance_of_payments_bpm5": ("external", r"^Balance-of-Payments-BPM5.*\.xlsx$",
                                 BASE + "/contents/uploads/2026/09/Balance-of-Payments-BPM5.xlsx"),
    # Daily series of the financial sector: banking-system liquidity with the interbank rate, and the stock market.
    "daily_liquidity_interbank": ("financial", r"^Liquidity-and-interbank-rate.*\.xlsx$",
                                  BASE + "/contents/uploads/2026/09/Liquidity-and-interbank-rate-DDD.xlsx"),
    "daily_nepse": ("financial", r"^NEPSE-index-and-market-capitalization.*\.xlsx$",
                    BASE + "/contents/uploads/2026/09/NEPSE-index-and-market-capitalization-DDD.xlsx"),
}
OPTIONAL = {"monthly_statistics", "quarterly_economic_bulletin", "current_macroeconomic_situation", "economic_activities_tables",
            "balance_of_payments_bpm5", "quarterly_gdp_nso", "daily_liquidity_interbank", "daily_nepse"}
# Datasets whose archive links to a post that serves the workbook, rather than to the file itself.
# They are saved under a fixed name so that each new issue replaces the previous one in the repository.
POSTS = {"quarterly_economic_bulletin": (r"/red/economic-bulletin[^\"'/]*/?$", "Quarterly-Economic-Bulletin")}
DATASETS["quarterly_economic_bulletin"] = ("bulletin", None, None)
# The monthly "Current Macroeconomic and Financial Situation" tables. NRB files them by Nepali fiscal
# year and by the number of months covered, so the newest issue is looked up in two steps.
CME_PAGE = BASE + "/category/current-macroeconomic-situation/?department=red"
CME_MONTHS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
POSTS["current_macroeconomic_situation"] = (r"/red/current-macroeconomic[^\"'?]*tables[^\"'?]*/?$", "Current-Macroeconomic-Situation-Tables")
DATASETS["current_macroeconomic_situation"] = ("cme", None, None)
XLSX_MAGIC, XLS_MAGIC = b"PK", b"\xd0\xcf\x11\xe0"


def pick_link(html: str, pattern: str, page_url: str = BASE):
    """First link on the page, in document order, whose file name matches the pattern."""
    for href in re.findall(r"""href\s*=\s*["']([^"']+\.xlsx)(?:\?[^"']*)?["']""", html, flags=re.I):
        if "/contents/uploads/" not in href:
            continue
        if re.match(pattern, href.rsplit("/", 1)[-1], flags=re.I):
            return urljoin(page_url, href)
    return None


def pick_post(html: str, pattern: str, page_url: str = BASE):
    """First link on the page, in document order, whose address matches the pattern (newest issue first)."""
    for href in re.findall(r"""href\s*=\s*["']([^"']+)["']""", html, flags=re.I):
        if re.search(pattern, href.split("?")[0], flags=re.I):
            return urljoin(page_url, href)
    return None


def nepali_fiscal_years(today=None):
    """The current and the previous Nepali fiscal year as NRB writes them, e.g. ['2083-84', '2082-83']."""
    today = today or datetime.now(timezone.utc)
    start = today.year + (57 if (today.month, today.day) >= (7, 16) else 56)
    return [f"{y}-{str(y + 1)[-2:]}" for y in (start, start - 1)]


def cme_rank(subcategory: str) -> int:
    """How many months an issue covers, from its subcategory name (annual issues rank last)."""
    for n, word in enumerate(CME_MONTHS, start=1):
        if re.fullmatch(rf"{word}-months?", subcategory):
            return n
    return 13 if "annual" in subcategory else 0


def discover_cme(session):
    """(address of the newest tables workbook, where it was found) or None."""
    for fy in nepali_fiscal_years():
        try:
            response = session.get(f"{CME_PAGE}&fy={fy}", timeout=(20, 90))
            response.raise_for_status()
        except Exception as exc:                          # noqa: BLE001
            print(f"WARNING: could not read the NRB current macroeconomic situation page for {fy}: {exc}")
            continue
        subs = sorted({m for m in re.findall(r"subcategory=([a-z-]+)", response.text) if cme_rank(m)}, key=cme_rank, reverse=True)
        for sub in subs:
            try:
                page = session.get(f"{CME_PAGE}&fy={fy}&subcategory={sub}", timeout=(20, 90))
                page.raise_for_status()
            except Exception as exc:                      # noqa: BLE001
                print(f"WARNING: could not read the {sub} page of {fy}: {exc}")
                continue
            url = pick_post(page.text, POSTS["current_macroeconomic_situation"][0], page.url)
            if url:
                return url, f"listed on NRB page ({sub.replace('-', ' ')} of {fy})"
    return None


# The consolidated tables of NRB's Economic Activities Study (industrial capacity utilisation, production and the
# provincial figures). The posts are found through the site's own index of posts, which names the attached file.
ACTIVITY_POSTS = BASE + "/api/wp/v2/red?categories=163&per_page=60&_fields=date,title,acf"
DATASETS["economic_activities_tables"] = ("activities", None, None)
POSTS["economic_activities_tables"] = (r"$^", "Economic-Activities-Study-Tables")


def discover_activity_tables(session):
    """(address of the newest annual tables workbook of the Economic Activities Study, where it was found) or None."""
    try:
        response = session.get(ACTIVITY_POSTS, timeout=(20, 90))
        response.raise_for_status()
        posts = response.json()
    except Exception as exc:                              # noqa: BLE001
        print(f"WARNING: could not read NRB's list of economic activities study reports: {exc}")
        return None
    for post in sorted(posts, key=lambda p: p.get("date", ""), reverse=True):
        title = post.get("title", {}).get("rendered", "")
        doc = (post.get("acf") or {}).get("document_file") or {}
        url = doc.get("url") if isinstance(doc, dict) else None
        tables = "तालिका" in title or "table" in title.lower()
        half = "अर्ध" in title or "half" in title.lower()
        if url and tables and not half and re.search(r"\.xlsx?$", url, re.I):
            return url, f"NRB post of {post.get('date', '')[:10]}"
    return None


# The National Statistics Office publishes the quarterly national accounts workbook on its own site, usually months
# before NRB's database page carries it. The newest issue is found through the publications index of this repository
# (data/library/library.json, which lists NSO's pages every day) and saved under a fixed name.
NSO_SITE = "https://nsonepal.gov.np"
NSO_QUARTERLY = re.compile(r"त्रैमासिक.*(राष्ट्रिय लेखा|कुल गार्हस्थ्य उत्पादन|GDP)|Quarterly[ _-]*GDP|Quarterly National Accounts", re.I)
DATASETS["quarterly_gdp_nso"] = ("nso", None, None)
POSTS["quarterly_gdp_nso"] = (r"$^", "Quarterly-GDP-NSO")


def discover_nso_quarterly_gdp(session):
    """(address of the newest quarterly GDP workbook on the NSO site, where it was found) or None."""
    try:
        items = json.loads(Path("data/library/library.json").read_text(encoding="utf-8"))["items"]
    except Exception as exc:                              # noqa: BLE001
        print(f"WARNING: the publications index could not be read to find NSO's quarterly GDP: {exc}")
        return None
    pages = [i for i in items if i.get("a") == "NSO" and i.get("u", "").startswith(NSO_SITE + "/content/")
             and NSO_QUARTERLY.search(i.get("t", "")) and "प्रादेशिक" not in i.get("t", "")]
    for item in sorted(pages, key=lambda i: i.get("d") or "", reverse=True)[:4]:
        try:
            response = session.get(item["u"], timeout=(20, 90))
            response.raise_for_status()
        except Exception as exc:                          # noqa: BLE001
            print(f"WARNING: could not read the NSO page {item['u']}: {exc}")
            continue
        links = [urljoin(response.url, h.replace("&amp;", "&")) for h in re.findall(r"""href\s*=\s*["']([^"']+\.xlsx?)(?:\?[^"']*)?["']""", response.text, flags=re.I)]
        print(f"NSO page of {item.get('d')}: {item['u']} lists {len(links)} workbook(s): {', '.join(x.rsplit('/', 1)[-1] for x in links) or 'none'}")
        named = [x for x in links if re.search(r"gdp|quarter|national", x.rsplit("/", 1)[-1], re.I)]
        if named or links:
            return (named or links)[0], f"NSO page of {item.get('d')} ({item['u']})"
    return None


def make_session():
    import requests
    from requests.adapters import HTTPAdapter
    from urllib3.util.retry import Retry

    session = requests.Session()
    session.headers.update({"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"})
    # Retries: NRB occasionally closes automated connections.
    retry = Retry(total=5, connect=5, read=3, backoff_factor=2, status_forcelist=[429, 500, 502, 503, 504],
                  allowed_methods=["GET"])
    session.mount("https://", HTTPAdapter(max_retries=retry))
    session.mount("http://", HTTPAdapter(max_retries=retry))
    return session


def discover(session):
    """dataset -> (url, how it was found)."""
    pages = {}
    for name, urls in PAGES.items():
        for url in urls:
            try:
                response = session.get(url, timeout=(20, 90))
                response.raise_for_status()
                pages[name] = (response.text, response.url)
                break
            except Exception as exc:                      # noqa: BLE001 - any failure falls back below
                print(f"WARNING: could not read {url}: {exc}")
    found = {}
    for dataset, (page, pattern, fallback) in DATASETS.items():
        if dataset == "current_macroeconomic_situation":
            hit = discover_cme(session)
            if hit:
                found[dataset] = hit
            else:
                print("WARNING: the current macroeconomic situation tables were not found on the NRB site.")
            continue
        if dataset == "quarterly_gdp_nso":
            hit = discover_nso_quarterly_gdp(session)
            if hit:
                found[dataset] = hit
            else:
                print("WARNING: no quarterly GDP workbook was found on the NSO site.")
            continue
        if dataset == "economic_activities_tables":
            hit = discover_activity_tables(session)
            if hit:
                found[dataset] = hit
            else:
                print("WARNING: the economic activities study tables were not found on the NRB site.")
            continue
        html, page_url = pages.get(page, ("", BASE))
        if dataset in POSTS:
            url = pick_post(html, POSTS[dataset][0], page_url) if html else None
        else:
            url = pick_link(html, pattern, page_url) if html else None
        if url:
            found[dataset] = (url, "listed on NRB page")
        elif fallback:
            found[dataset] = (fallback, "last known address")
            print(f"WARNING: {dataset} not found on the NRB {page} page; using the last known address.")
        else:
            print(f"WARNING: {dataset} not found on the NRB {page} page and no fallback address exists.")
    return found


NSO_PORTAL = "https://data.nsonepal.gov.np"
NSO_DATASETS = ["quarterly_natioanl_accounts"]          # spelled as on the portal


def fetch_nso(session):
    """Best effort: the CSV tables of National Statistics Office datasets (a CKAN portal) into data/nso/raw."""
    out = Path("data/nso/raw")
    out.mkdir(parents=True, exist_ok=True)
    manifest = []
    for dataset in NSO_DATASETS:
        try:
            # The portal often does not answer from outside Nepal: one short attempt, then carry on without it.
            import requests
            response = requests.get(f"{NSO_PORTAL}/api/3/action/package_show?id={dataset}", timeout=(12, 40), headers=session.headers)
            response.raise_for_status()
            package = response.json()["result"]
        except Exception as exc:                          # noqa: BLE001
            print(f"WARNING: NSO dataset {dataset} could not be read: {exc}")
            continue
        entry = {"dataset": dataset, "title": package.get("title"), "metadata_modified": package.get("metadata_modified"), "resources": []}
        for resource in package.get("resources", []):
            if (resource.get("format") or "").lower() != "csv" or not resource.get("url"):
                continue
            name = re.sub(r"[^A-Za-z0-9._-]+", "_", (resource.get("name") or resource["url"].rsplit("/", 1)[-1])).strip("_")
            name = name if name.lower().endswith(".csv") else name + ".csv"
            try:
                data = session.get(resource["url"], timeout=(20, 120))
                data.raise_for_status()
                (out / f"{dataset}__{name}").write_bytes(data.content)
                entry["resources"].append({"name": resource.get("name"), "file": f"{dataset}__{name}", "url": resource["url"], "bytes": len(data.content),
                                           "sha256": hashlib.sha256(data.content).hexdigest(), "last_modified": resource.get("last_modified")})
                print(f"OK NSO {dataset}: {name} ({len(data.content):,} bytes)")
            except Exception as exc:                      # noqa: BLE001
                print(f"WARNING: NSO resource {name} could not be downloaded: {exc}")
        manifest.append(entry)
    if manifest:
        Path("data/nso/manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")


def sheets_of(path: Path):
    """Yield (title, rows) for every worksheet of an .xlsx or legacy .xls workbook."""
    if path.suffix.lower() == ".xls":
        import xlrd
        book = xlrd.open_workbook(str(path))
        for sheet in book.sheets():
            def rows(sheet=sheet):
                for r in range(sheet.nrows):
                    out = []
                    for c in range(sheet.ncols):
                        cell = sheet.cell(r, c)
                        if cell.ctype == xlrd.XL_CELL_EMPTY or cell.value == "":
                            out.append(None)
                        elif cell.ctype == xlrd.XL_CELL_DATE:
                            try:
                                out.append(xlrd.xldate_as_datetime(cell.value, book.datemode))
                            except Exception:           # noqa: BLE001
                                out.append(cell.value)
                        else:
                            out.append(cell.value)
                    yield out
            yield sheet.name, rows()
        return
    wb = load_workbook(path, read_only=True, data_only=True)
    for ws in wb.worksheets:
        yield ws.title, ws.iter_rows(values_only=True)
    wb.close()


def extract(dataset: str, path: Path):
    """Write one CSV per worksheet and return the inventory entries."""
    entries = []
    for stale in EXTRACTED.glob(f"{dataset}__*.csv"):
        stale.unlink()          # sheets are renumbered when NRB adds or removes one
    for index, (title, sheet_rows) in enumerate(sheets_of(path), start=1):
        safe = re.sub(r"[^A-Za-z0-9_-]+", "_", title).strip("_")[:60] or f"sheet_{index}"
        out = EXTRACTED / f"{dataset}__{index:02d}__{safe}.csv"
        rows, width = [], 0
        for number, row in enumerate(sheet_rows, start=1):
            values = list(row)
            while values and values[-1] is None:
                values.pop()
            if not values:
                continue
            rows.append((number, [v.isoformat() if hasattr(v, "isoformat") else v for v in values]))
            width = max(width, len(values))
        with out.open("w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.writer(handle)
            writer.writerow(["excel_row"] + [f"col_{i}" for i in range(1, width + 1)])
            for number, values in rows:
                writer.writerow([number] + values)
        entries.append({"dataset": dataset, "source_file": path.name, "sheet": title, "sheet_index": index,
                        "max_row": rows[-1][0] if rows else 0, "max_column": width, "nonempty_rows": len(rows),
                        "extracted_csv": str(out),
                        "preview": [{"excel_row": n, "values": v[:15]} for n, v in rows[:12]]})
    return entries


def main():
    offline = "--offline" in sys.argv[1:]
    RAW.mkdir(parents=True, exist_ok=True)
    EXTRACTED.mkdir(parents=True, exist_ok=True)
    manifest_path = ROOT / "workbook_manifest.json"
    previous = {}
    if manifest_path.exists():
        try:
            previous = {item["dataset"]: item for item in json.loads(manifest_path.read_text(encoding="utf-8"))}
        except (ValueError, KeyError, TypeError):
            previous = {}

    manifest, inventory, failures = [], [], []
    if offline:
        targets = {d: (previous[d].get("source_url"), "offline") for d in DATASETS if d in previous}
        session = None
    else:
        session = make_session()
        targets = discover(session)

    if session is not None:
        fetch_nso(session)

    for dataset in DATASETS:
        url, how = targets.get(dataset, (None, None))
        old = previous.get(dataset, {})
        entry = None
        if url and not offline:
            filename = url.rsplit("/", 1)[-1].split("?")[0]
            try:
                response = session.get(url, timeout=(20, 300))
                response.raise_for_status()
                legacy = response.content.startswith(XLS_MAGIC)
                if not response.content.startswith(XLSX_MAGIC) and not (legacy and dataset in POSTS):
                    raise ValueError(f"not an Excel workbook (content-type {response.headers.get('content-type')})")
                if dataset in POSTS:
                    filename = POSTS[dataset][1] + (".xls" if legacy else ".xlsx")
                    for other in RAW.glob(POSTS[dataset][1] + ".xls*"):
                        if other.name != filename:
                            other.unlink()
                (RAW / filename).write_bytes(response.content)
                entry = {"dataset": dataset, "source_url": url, "served_from": response.url, "found": how, "filename": filename,
                         "bytes": len(response.content), "sha256": hashlib.sha256(response.content).hexdigest(),
                         "downloaded_utc": datetime.now(timezone.utc).isoformat(), "status": "downloaded"}
                print(f"OK {dataset}: {filename} ({len(response.content):,} bytes, {how})")
            except Exception as exc:                      # noqa: BLE001
                failures.append({"dataset": dataset, "url": url, "error": str(exc)})
                print(f"FAILED {dataset}: {exc}")
        if entry is None:
            kept = old.get("filename")
            if kept and (RAW / kept).exists():
                entry = dict(old) | {"status": "downloaded" if offline else "kept_previous"}
                if not offline:
                    print(f"WARNING: {dataset}: keeping the earlier copy {kept}.")
            else:
                entry = {"dataset": dataset, "source_url": url, "filename": None, "status": "missing"}
                if not any(f["dataset"] == dataset for f in failures):
                    failures.append({"dataset": dataset, "url": url, "error": "no address found and no earlier copy"})
        manifest.append(entry)
        if entry.get("filename"):
            try:
                inventory.extend(extract(dataset, RAW / entry["filename"]))
            except Exception as exc:                      # noqa: BLE001
                failures.append({"dataset": dataset, "url": url, "error": f"could not read workbook: {exc}"})
                print(f"FAILED {dataset}: could not read {entry['filename']}: {exc}")

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "sheet_inventory.json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "download_errors.json").write_text(json.dumps(failures, ensure_ascii=False, indent=2), encoding="utf-8")
    fields = ["dataset", "source_file", "sheet", "sheet_index", "max_row", "max_column", "nonempty_rows", "extracted_csv"]
    with (ROOT / "sheet_inventory.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for item in inventory:
            writer.writerow({k: item.get(k) for k in fields})

    missing = [m["dataset"] for m in manifest if m["status"] == "missing" and m["dataset"] not in OPTIONAL]
    for failure in failures:
        print(f"::warning::NRB download problem for {failure['dataset']}: {failure['error']}")
    if missing:
        raise SystemExit("No copy of these NRB workbooks is available: " + ", ".join(missing))


if __name__ == "__main__":
    main()
