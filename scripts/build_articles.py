#!/usr/bin/env python3
"""Journal articles on Nepal in ranked business and economics journals, for the dashboard's "Journal articles" page.

What is listed: journal articles that name Nepal in the title ("Nepal", "Nepal's", "Nepalese", "Nepali" or "Kathmandu"), published in a journal that is on the Journal Quality
List of the Australian Business Deans Council (ABDC), whoever the publisher is (Elsevier, Wiley, Taylor & Francis,
Oxford University Press, the American Economic Association, University of Chicago Press, MIT Press and others).

Where the facts come from:
- the articles, their authors and journals: Crossref, the register of DOIs (https://api.crossref.org), no key needed;
- the authors' institutions, whether an article is open access, a free copy if one exists, and citations: OpenAlex
  (https://api.openalex.org). It is asked only about articles not asked about before. Set OPENALEX_API_KEY to use a key;
- the rating of each journal: the ABDC's own Excel file, downloaded from abdc.edu.au on each run and matched by ISSN.
  The file is not kept in the repository; only the rating of the journals that carry these articles is written out.

    python scripts/build_articles.py            # newly registered articles are added
    ARTICLES_FULL=1 python scripts/build_articles.py
"""
from __future__ import annotations

import csv
import html
import io
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from check_releases import get, make_session  # noqa: E402

OUT = Path("data/articles/articles.json")
SUMMARY = Path("data/articles/summary.json")
ABDC_PAGE = "https://abdc.edu.au/abdc-journal-quality-list/"
ABDC_KEEP = Path(os.environ.get("ABDC_CACHE", ".cache/abdc")) / "list.xlsx"      # outside the repository's tracked files
CROSSREF = "https://api.crossref.org/works"
OPENALEX = "https://api.openalex.org/works"
AGENT = {"User-Agent": "NepalMacroDashboard/1.0 (https://rohanbyanjankar.github.io/macro-dashboard/)"}
PAUSE = 0.7
BUDGET = 20 * 60
STARTED = time.time()
ISSN = re.compile(r"\b(\d{4})-?(\d{3}[\dXx])\b")
PUBLISHERS = [(r"elsevier", "Elsevier"), (r"wiley", "Wiley"), (r"informa|taylor|routledge", "Taylor & Francis"), (r"oxford", "Oxford University Press"),
              (r"american economic association", "American Economic Association"), (r"university of chicago", "University of Chicago Press"),
              (r"mit press", "MIT Press"), (r"harvard", "Harvard"), (r"springer|nature|palgrave|biomed central", "Springer Nature"), (r"\bsage\b", "SAGE"),
              (r"emerald", "Emerald"), (r"cambridge", "Cambridge University Press"), (r"world scientific", "World Scientific"), (r"inderscience", "Inderscience"),
              (r"informs|operations research and the management", "INFORMS"), (r"annual reviews", "Annual Reviews"), (r"mdpi", "MDPI"), (r"de gruyter", "De Gruyter"),
              (r"edward elgar", "Edward Elgar"), (r"academy of management", "Academy of Management"), (r"american accounting", "American Accounting Association")]


def out_of_time():
    return time.time() - STARTED > BUDGET


def issn_of(text) -> list:
    return [f"{a}-{b.upper()}" for a, b in ISSN.findall(str(text or ""))]


# --------------------------------------------------------------------------- the ABDC list
def abdc_workbook(session) -> bytes | None:
    """The ABDC's Excel file: downloaded afresh, or the copy kept from an earlier run if the site cannot be reached."""
    try:
        page = get(session, ABDC_PAGE).text
        links = re.findall(r"""href\s*=\s*["']([^"']+\.xlsx)["']""", page, re.I)
        links = [u for u in links if re.search(r"JQL|journal", u, re.I)] or links
        if not links:
            raise RuntimeError("no Excel file is linked from the ABDC page")
        r = session.get(links[0], timeout=(15, 120))
        r.raise_for_status()
        if not r.content.startswith(b"PK"):
            raise RuntimeError("the ABDC file is not an Excel workbook")
        ABDC_KEEP.parent.mkdir(parents=True, exist_ok=True)
        ABDC_KEEP.write_bytes(r.content)
        print(f"ABDC list: downloaded {links[0].rsplit('/', 1)[-1]} ({len(r.content):,} bytes)", flush=True)
        return r.content
    except Exception as exc:                                    # noqa: BLE001
        print(f"ABDC list: not downloaded ({str(exc)[:120]})", flush=True)
        if ABDC_KEEP.exists():
            print("ABDC list: using the copy kept from an earlier run")
            return ABDC_KEEP.read_bytes()
        return None


def abdc_ratings(workbook: bytes):
    """({issn: (rating, journal title, field)}, year of the list). The newest sheet is used; columns are found by their headings."""
    import openpyxl

    wb = openpyxl.load_workbook(io.BytesIO(workbook), read_only=True, data_only=True)
    dated = sorted(((int(m.group(0)), ws) for ws in wb.worksheets for m in [re.search(r"20[12]\d", ws.title)] if m), key=lambda x: -x[0])
    year, ws = dated[0] if dated else (None, wb.worksheets[0])
    rows = ws.iter_rows(values_only=True)
    head = None
    for n, row in enumerate(rows):
        cells = [str(c or "").strip() for c in row]
        if any(re.search(r"issn", c, re.I) for c in cells) and any(re.search(r"rating|rank", c, re.I) for c in cells):
            head = cells
            break
        if n > 25:
            break
    if not head:
        raise RuntimeError(f"no heading row with ISSN and rating in sheet {ws.title!r}")
    col = lambda pattern: [k for k, c in enumerate(head) if re.search(pattern, c, re.I)]   # noqa: E731
    titles, issns, ratings, fields = col(r"title|journal name"), col(r"issn"), col(r"rating|rank"), col(r"\bfor\b|field of research")
    if year:
        ratings = [k for k in ratings if str(year) in head[k]] or ratings
    found = {}
    for row in rows:
        cells = list(row) + [None] * (len(head) - len(row))
        rating = str(cells[ratings[0]] or "").strip().upper().replace(" ", "")
        if rating not in ("A*", "A", "B", "C"):
            continue
        title = str(cells[titles[0]] or "").strip() if titles else ""
        field = str(cells[fields[0]] or "").strip() if fields else ""
        for k in issns:
            for code in issn_of(cells[k]):
                found[code] = (rating, title, field)
    print(f"ABDC list: sheet {ws.title!r}, {len({v[1] for v in found.values()})} journals with {len(found)} ISSNs", flush=True)
    return found, year or 0


# --------------------------------------------------------------------------- Crossref
def clean(text) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", str(text or "")))).strip()


def tidy_place(text) -> str:
    """An institution as written in the article, without the e-mail address some publishers attach to it."""
    text = re.sub(r"[.;,]?\s*(Electronic address|E-?mail)\s*:.*$", "", clean(text), flags=re.I)
    text = re.sub(r"\S+@\S+", "", text)
    return re.sub(r"\s+", " ", text).strip(" .;,")[:140]


# Crossref's title search matches whole words: "Nepal" alone does not find "Nepal's", "Nepalese" or "Nepali". Several
# words in one query are alternatives, so every form is asked for at once; ABOUT_NEPAL then keeps the titles that
# really name the country or its capital.
TITLE_WORDS = "Nepal Nepal's Nepal\u2019s Nepals Nepalese Nepali Kathmandu"
ABOUT_NEPAL = re.compile(r"\b(Nepal|Kathmandu)", re.I)


# --------------------------------------------------------------------------- SCImago quartiles
# SCImago Journal Rank (scimagojr.com, built on Scopus data) publishes one table of all journals with the best quartile
# of each. It is asked for once a run. If the site does not give it to this server, the copy kept from an earlier run is
# used, then a copy placed by hand at data/articles/scimagojr.csv (the "Download data" file of the site's Journal
# Rankings page), then the quartiles already held for the journals in the list.
SJR_URL = "https://www.scimagojr.com/journalrank.php?out=xls"
SJR_KEEP = ABDC_KEEP.parent / "scimagojr.csv"
SJR_GIVEN = OUT.parent / "scimagojr.csv"
SJR_HELD = OUT.parent / "sjr.json"
journal_key = lambda title: re.sub(r"\W+", "", str(title or "")).lower()   # noqa: E731


def sjr_table(session):
    """(text of SCImago's journal table, where it came from) or (None, "")."""
    try:
        r = session.get(SJR_URL, headers=AGENT, timeout=(15, 180))
        r.raise_for_status()
        text = r.content.decode("utf-8-sig", "replace")
        if "SJR Best Quartile" not in text[:4000]:
            raise RuntimeError("the answer is not the journal table")
        SJR_KEEP.parent.mkdir(parents=True, exist_ok=True)
        SJR_KEEP.write_text(text, encoding="utf-8")
        print(f"SCImago list: downloaded ({len(r.content):,} bytes)", flush=True)
        return text, "scimagojr.com"
    except Exception as exc:                                    # noqa: BLE001
        print(f"SCImago list: not downloaded ({str(exc)[:120]})", flush=True)
    for path, how in ((SJR_GIVEN, "the copy placed in data/articles"), (SJR_KEEP, "the copy kept from an earlier run")):
        if path.exists():
            print(f"SCImago list: using {how}")
            return path.read_text(encoding="utf-8-sig", errors="replace"), how
    return None, ""


def sjr_quartiles(text):
    """({issn: quartile}, {journal title key: quartile}, year of the ranking) from SCImago's semicolon-separated table."""
    rows = csv.reader(io.StringIO(text), delimiter=";")
    head = [h.strip() for h in next(rows)]
    col = {h.lower(): n for n, h in enumerate(head)}
    if "issn" not in col or "sjr best quartile" not in col:
        raise RuntimeError(f"columns not recognised: {head[:8]}")
    years = [int(y) for y in re.findall(r"\((\d{4})\)", ";".join(head))]
    by_issn, by_title = {}, {}
    for r in rows:
        if len(r) <= max(col["issn"], col["sjr best quartile"]):
            continue
        quartile = r[col["sjr best quartile"]].strip().upper()
        if quartile not in {"Q1", "Q2", "Q3", "Q4"} or ("type" in col and r[col["type"]].strip().lower() != "journal"):
            continue
        for code in re.split(r"[,\s]+", r[col["issn"]]):
            code = re.sub(r"[^0-9Xx]", "", code).upper()
            if 6 <= len(code) <= 8:
                code = code.zfill(8)
                by_issn[f"{code[:4]}-{code[4:]}"] = quartile
        if "title" in col:
            by_title.setdefault(journal_key(r[col["title"]]), quartile)
    return by_issn, by_title, (max(years) if years else 0)


def apply_quartiles(session, items, ratings, old):
    """Set q (SCImago best quartile) on every article; returns the year of the ranking."""
    held = json.loads(SJR_HELD.read_text(encoding="utf-8")) if SJR_HELD.exists() else {}
    year, journals = held.get("year") or old.get("sjr_year", 0), dict(held.get("journals") or {})
    text, how = sjr_table(session)
    if text:
        try:
            by_issn, by_title, listed = sjr_quartiles(text)
            issns = {}
            for code, (_, title, _f) in ratings.items():        # a journal's other ISSNs, through the ABDC list
                issns.setdefault(journal_key(title), []).append(code.upper())
            journals = {}
            for item in items:
                codes = ([item["is"]] if item.get("is") else []) + issns.get(journal_key(item["j"]), [])
                quartile = next((by_issn[c] for c in codes if c in by_issn), None) or by_title.get(journal_key(item["j"]))
                if quartile:
                    journals[item["j"]] = quartile
            year = listed or year
            SJR_HELD.write_text(json.dumps({"year": year, "source": "SCImago Journal Rank, scimagojr.com (Scopus data)", "read_from": how,
                                            "journals": dict(sorted(journals.items()))}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            print(f"SCImago list: {len(by_issn):,} ISSNs with a quartile, ranking of {year}", flush=True)
        except Exception as exc:                                # noqa: BLE001
            print(f"SCImago list: could not be read ({str(exc)[:160]}); the quartiles already held are kept")
    for item in items:
        if item["j"] in journals:
            item["q"] = journals[item["j"]]
        else:
            item.pop("q", None)
    with_q = sum(1 for i in items if i.get("q"))
    print(f"SCImago quartiles: {with_q} of {len(items)} articles, in {len(journals)} journals" + ("" if journals else " (none: the list has not been read yet)"), flush=True)
    return year if journals else 0


def quartiles_from(path: Path):
    """Offline: read a copy of SCImago's table and keep only the quartiles of the journals in the list (sjr.json).

    For when scimagojr.com does not give the table to GitHub's servers: `python scripts/build_articles.py --quartiles-from
    scimagojr.csv`. Only the quartiles of the listed journals are stored, not SCImago's table; the next run puts them on
    the articles.
    """
    items = json.loads(OUT.read_text(encoding="utf-8"))["items"]
    by_issn, by_title, year = sjr_quartiles(path.read_text(encoding="utf-8-sig", errors="replace"))
    journals, missing = {}, set()
    for item in items:
        quartile = by_issn.get(item.get("is", "")) or by_title.get(journal_key(item["j"]))
        if quartile:
            journals[item["j"]] = quartile
        else:
            missing.add(item["j"])
    SJR_HELD.write_text(json.dumps({"year": year, "source": "SCImago Journal Rank, scimagojr.com (Scopus data)", "read_from": "a copy of the table downloaded by hand",
                                    "journals": dict(sorted(journals.items()))}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"SCImago ranking of {year}: a quartile for {len(journals)} of {len(journals) + len(missing)} journals in the list; written to {SJR_HELD}")
    if missing:
        print("No quartile found for: " + "; ".join(sorted(missing)[:40]) + (" …" if len(missing) > 40 else ""))


def record(w, ratings):
    title = clean(" ".join(w.get("title") or []))
    sub = clean(" ".join(w.get("subtitle") or []))
    if sub and sub.lower() not in title.lower():
        title = f"{title}: {sub}"
    if not w.get("DOI") or not ABOUT_NEPAL.search(title):
        return None
    matched = next((i.upper() for i in (w.get("ISSN") or []) if i.upper() in ratings), None)
    rated = ratings.get(matched)
    if not rated:
        return None
    parts = ((w.get("issued") or {}).get("date-parts") or [[None]])[0]
    if not parts or not parts[0]:
        return None
    people, places = [], []
    for a in w.get("author") or []:
        name = clean(f"{a.get('given', '')} {a.get('family', '')}") or clean(a.get("name"))
        if name:
            people.append(name)
        for aff in a.get("affiliation") or []:
            place = tidy_place(aff.get("name"))
            if place and place not in places:
                places.append(place)
    publisher = clean(w.get("publisher"))
    item = {"t": title[:400], "au": people[:15], "j": clean(" ".join(w.get("container-title") or [])) or rated[1], "pb": next((n for p, n in PUBLISHERS if re.search(p, publisher, re.I)), publisher),
            "y": int(parts[0]), "d": f"{parts[0]:04d}-{(parts[1] if len(parts) > 1 else 1):02d}-{(parts[2] if len(parts) > 2 else 1):02d}",
            "doi": w["DOI"].lower(), "r": rated[0], "is": matched}
    registered = str((w.get("created") or {}).get("date-time") or "")[:10]
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", registered):
        item["cr"] = registered                                 # the day the DOI was registered: what "New" is counted from
    if len(people) > 15:
        item["more"] = len(people) - 15
    if places:
        item["in"] = places[:10]
    if rated[2]:
        item["f"] = rated[2]
    if any("creativecommons.org" in str(l.get("URL", "")) for l in w.get("license") or []):
        item["oa"] = 1
    return item


def crossref(session, filters: str):
    """Journal articles that name Nepal in the title (see TITLE_WORDS) and pass the filters, read to the end."""
    works, cursor = [], "*"
    for _ in range(60):
        time.sleep(PAUSE)
        r = session.get(CROSSREF, params={"query.title": TITLE_WORDS, "filter": "type:journal-article," + filters, "rows": 200, "cursor": cursor,
                                          "select": "DOI,title,subtitle,author,container-title,issued,created,ISSN,publisher,license"}, headers=AGENT, timeout=(15, 120))
        r.raise_for_status()
        message = r.json().get("message", {})
        got = message.get("items", [])
        works += got
        cursor = message.get("next-cursor")
        if len(got) < 200 or not cursor:
            break
    return works


def collect(session, ratings, since):
    items, failed = {}, 0
    if since:
        try:
            for w in crossref(session, f"from-index-date:{since}"):
                item = record(w, ratings)
                if item:
                    items[item["doi"]] = item
        except Exception as exc:                                # noqa: BLE001
            print(f"Crossref: not read ({str(exc)[:120]})")
            return {}, True
        print(f"Crossref: {len(items)} articles in rated journals among those registered or changed since {since}", flush=True)
        return items, False
    codes = sorted(ratings)
    batches = [codes[n:n + 40] for n in range(0, len(codes), 40)]
    for n, batch in enumerate(batches):
        if out_of_time():
            print("Crossref: the time allowed for one run ran out")
            return items, True
        try:
            for w in crossref(session, ",".join("issn:" + c for c in batch)):
                item = record(w, ratings)
                if item:
                    items[item["doi"]] = item
        except Exception as exc:                                # noqa: BLE001
            failed += 1
            print(f"  ISSN group {n + 1}: not read ({str(exc)[:100]})", flush=True)
        if n % 20 == 19:
            print(f"  {n + 1} of {len(batches)} groups of journals read, {len(items)} articles so far", flush=True)
    print(f"Crossref: {len(items)} articles naming Nepal in the title in rated journals; {failed} of {len(batches)} groups failed", flush=True)
    return items, failed > len(batches) / 4


# --------------------------------------------------------------------------- OpenAlex
def enrich(session, items):
    """Institutions, open access and citations for the articles not yet asked about (and again for the newest, whose status changes)."""
    recent = (date.today() - timedelta(days=400)).isoformat()
    todo = [i for i in items if not i.get("x")] + [i for i in items if i.get("x") and i["d"] >= recent and date.today().weekday() == 6]
    key, done = os.environ.get("OPENALEX_API_KEY", "").strip(), 0
    for n in range(0, len(todo), 40):
        if out_of_time():
            break
        batch = {i["doi"]: i for i in todo[n:n + 40]}
        params = {"filter": "doi:" + "|".join(batch), "per_page": 100, "select": "doi,authorships,open_access,best_oa_location,cited_by_count"}
        if key:
            params["api_key"] = key
        try:
            time.sleep(0.4)
            r = session.get(OPENALEX, params=params, headers=AGENT, timeout=(15, 90))
            if r.status_code in (401, 403, 429):
                print(f"OpenAlex: stopped for today (answer {r.status_code}); the rest is asked on a later run", flush=True)
                break
            r.raise_for_status()
            results = r.json().get("results", [])
        except Exception as exc:                                # noqa: BLE001
            print(f"OpenAlex: stopped ({str(exc)[:100]})", flush=True)
            break
        for w in results:
            item = batch.get(str(w.get("doi", "")).lower().replace("https://doi.org/", ""))
            if not item:
                continue
            places, nepal, people = [], False, []
            for a in w.get("authorships") or []:
                name = clean((a.get("author") or {}).get("display_name"))
                if name:
                    people.append(name)
                listed = a.get("institutions") or []
                for inst in listed:
                    place = clean(inst.get("display_name"))
                    if place and place not in places:
                        places.append(place)
                    nepal = nepal or inst.get("country_code") == "NP"
                if not listed:
                    for raw in a.get("raw_affiliation_strings") or []:
                        place = tidy_place(raw)
                        if place and place not in places:
                            places.append(place)
                        nepal = nepal or bool(re.search(r"\bNepal\b|Kathmandu|Tribhuvan|Pokhara|Lalitpur", place))
                nepal = nepal or "NP" in (a.get("countries") or [])
            if places:
                item["in"] = places[:10]
            if people and not item.get("au"):
                item["au"] = people[:15]
            item.pop("np", None), item.pop("fu", None)
            if nepal:
                item["np"] = 1
            access = w.get("open_access") or {}
            if access.get("is_oa"):
                item["oa"] = 1
                best = w.get("best_oa_location") or {}
                free = best.get("pdf_url") or best.get("landing_page_url") or access.get("oa_url")
                if free and item["doi"] not in free.lower():
                    item["fu"] = free
            elif "is_oa" in access:
                item.pop("oa", None)
            if w.get("cited_by_count"):
                item["c"] = int(w["cited_by_count"])
        for item in batch.values():
            item["x"] = 1
        done += len(batch)
    print(f"OpenAlex: {done} of {len(todo)} articles asked about; {sum(1 for i in items if i.get('in'))} of {len(items)} now have the authors' institutions", flush=True)


def main():
    if "--quartiles-from" in sys.argv:
        quartiles_from(Path(sys.argv[sys.argv.index("--quartiles-from") + 1]))
        return
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"items": []}
    previous = {i["doi"]: i for i in old.get("items", [])}
    full = bool(os.environ.get("ARTICLES_FULL")) or not previous or datetime.now(timezone.utc).weekday() == 5
    session = make_session()
    workbook = abdc_workbook(session)
    ratings, year = ({}, old.get("abdc_year", 0))
    if workbook:
        try:
            ratings, year = abdc_ratings(workbook)
        except Exception as exc:                                # noqa: BLE001
            print(f"ABDC list: could not be read ({str(exc)[:160]})")
    if not ratings:
        if not previous:
            print("Nothing was built: the ABDC list could not be read and no earlier file exists.")
            return
        print("The ratings of the journals already listed are kept; no new journals can be recognised on this run.")
        full = False
    since = None if full else (date.today() - timedelta(days=21)).isoformat()
    fresh, bad = collect(session, ratings, since) if ratings else ({}, True)
    merged = dict(previous) if (bad or since) else {}
    for doi, item in fresh.items():
        before = previous.get(doi, {})
        for k in ("x", "in", "np", "oa", "fu", "c"):            # what OpenAlex said earlier is kept until it is asked again
            if k in before and (k not in item or k in ("in", "oa")):
                item[k] = before[k]
        if "cr" not in item and before.get("cr"):
            item["cr"] = before["cr"]
        merged[doi] = item
    if ratings:                                                 # a journal's rating can change from one list to the next, or the journal can leave the list
        known = {}
        for code, (rating, title, _) in ratings.items():
            known[re.sub(r"\W+", "", title).lower()] = rating
        for item in merged.values():
            now = known.get(re.sub(r"\W+", "", item["j"]).lower())
            if now:
                item["r"] = now
    items = sorted(merged.values(), key=lambda i: (i["d"], i["t"]), reverse=True)
    sjr_year = apply_quartiles(session, items, ratings, old)
    enrich(session, items)
    for item in items:
        if item.get("in"):
            item["in"] = list(dict.fromkeys(p for p in (tidy_place(x) for x in item["in"]) if p))
    count = lambda key: {k: sum(1 for i in items if i.get(key) == k) for k in sorted({i.get(key) for i in items if i.get(key)})}   # noqa: E731
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    payload = {"generated_utc": stamp, "abdc_year": year, "sjr_year": sjr_year, "full": full,
               "note": "t title, au authors (more: how many beyond the first 15), in institutions of the authors, np an author is at an institution in Nepal, j journal, pb publisher, "
                       "y year, d date of the issue, cr day the DOI was registered, doi, r ABDC rating of the journal, is ISSN of the journal, q best quartile of the journal in SCImago Journal Rank, f field of research code, oa open access, fu a free copy elsewhere, c citations (OpenAlex), x asked of OpenAlex",
               "items": items}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    newest = (date.today() - timedelta(days=35)).isoformat()
    window = (date.today() - timedelta(days=120)).isoformat()   # the home page counts the new ones from this, without the full list
    new_by_day = {}
    for i in items:
        if i.get("cr", "") >= window:
            new_by_day[i["cr"]] = new_by_day.get(i["cr"], 0) + 1
    SUMMARY.write_text(json.dumps({"generated_utc": stamp, "new_by_day": dict(sorted(new_by_day.items())), "abdc_year": year, "sjr_year": sjr_year, "total": len(items), "by_rating": count("r"), "by_quartile": count("q"), "open_access": sum(1 for i in items if i.get("oa")),
                                   "journals": len({i["j"] for i in items}), "recent": [i for i in items if i["d"] >= newest][:40]}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Articles: {len(items)} in {len({i['j'] for i in items})} journals ({'full' if full else 'update'}); by rating {count('r')}; "
          f"{sum(1 for i in items if i.get('oa'))} open access; {OUT.stat().st_size:,} bytes")
    top = sorted(count("pb").items(), key=lambda x: -x[1])[:12]
    print("Publishers: " + ", ".join(f"{k} {v}" for k, v in top))


if __name__ == "__main__":
    main()
