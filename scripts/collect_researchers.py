"""Economists of Nepal ranked on Google Scholar citations, corrected for self-citation, journal and number of authors.  PILOT.

Who is counted
- found automatically: an author with at least `min_works` economics works written at an institution in Nepal
  (OpenAlex), whose recent works are mainly from an institution in Nepal and for whom economics is a large part of
  the work (`min_share`);
- added by hand in data/research/researchers.json: anyone the administrator confirms, including researchers of
  Nepali origin working abroad. Origin is never guessed from a name.

Only Google Scholar's citation counts enter the ranking, so a researcher is ranked once their Scholar profile page has
been added. Google Scholar is not read automatically: it refused most of this update's requests, and it gives no bulk
access. A person opens the profile in their own browser, shows all its papers, saves the page as HTML and uploads the
file to data/research/scholar_saved/. This script reads the figures from the saved file (nothing is asked of Google
Scholar), keeps them in data/research/scholar_pages.json and removes the file. The page says whose profile it is: it
is matched to a researcher by the profile's id if that is known (the register, or the researcher's own ORCID record)
and otherwise by name. (Setting "scholar_requests": true in the register's rules makes the script ask Google Scholar
itself for one profile page a researcher, slowly and only where its robots.txt allows; it is off.)

The measures, for each paper on the profile page
  citations            as Google Scholar counts them
  self-cited share     citations that come from the researcher's own other papers / all citations of the paper.
                       Google Scholar does not say who cites a paper, so the share is measured in OpenAlex (the
                       researcher's own works that list the paper among their references) and applied to Scholar's
                       count. A paper not found in OpenAlex takes the researcher's overall share.
  corrected citations  citations x (1 - self-cited share)
  journal weight       by the ABDC list: A*, A, B, C; NRB Economic Review and the Economic Journal of Nepal count as
                       the top domestic journals (weight "nepal_top"); every other journal, working paper or book
                       takes one and the same weight ("other"). The weights are in the register.
  authors              the number of authors of the paper
  score                corrected citations x journal weight / authors
and for the researcher: citations, h-index and i10-index (Scholar's own), citations per paper, corrected citations,
corrected citations per paper, and the score added up over the papers. Every paper's line is kept in the output,
so each figure can be checked.

Usage:  python scripts/collect_researchers.py            (OPENALEX_API_KEY in the environment)
        python scripts/collect_researchers.py --trial    (a few people only, and says what each source answered)
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

REGISTER = Path("data/research/researchers.json")
OUT = Path("data/research/researchers_pilot.json")
OPENALEX = "https://api.openalex.org"
SCHOLAR = "https://scholar.google.com"
AGENT = "NepalEconomicObservatory/1.0 (citation measures of economists in Nepal; +https://rohanbyanjankar.github.io/macro-dashboard/)"
BUDGET = 18 * 60                     # seconds a run may take; the rest is done on the next run
STARTED = time.time()
AGAIN_DAYS = 30                      # a researcher's works, and a Scholar profile, are asked about again after this long
SCHOLAR_PAUSE = 25                   # seconds between two profile pages
SCHOLAR_MOST = 40                    # profile pages in one run
VERSION = 3                          # raised when the rules below change, so that everyone is worked out again
ECON_FIELD = "20"                    # OpenAlex: Economics, Econometrics and Finance
SKIP_TYPES = {"paratext", "erratum", "retraction", "peer-review", "dataset", "supplementary-materials", "editorial", "letter", "grant", "standard"}
SAVED = Path("data/research/scholar_saved")
PAGES = Path("data/research/scholar_pages.json")
ORCID = "https://pub.orcid.org/v3.0"
ORCID_AGAIN_DAYS = 90
DEFAULT_RULES = {"min_works": 3, "min_share": 0.4, "scholar_requests": False,
                 "nepal_top_journals": ["NRB Economic Review", "Economic Journal of Nepal"],
                 "weights": {"A*": 2.0, "A": 1.5, "B": 1.25, "C": 1.0, "nepal_top": 1.0, "other": 0.75}}

out_of_time = lambda: time.time() - STARTED > BUDGET   # noqa: E731
short = lambda oid: str(oid or "").rsplit("/", 1)[-1]  # noqa: E731
title_key = lambda t: re.sub(r"[^a-z0-9]+", "", html.unescape(str(t or "")).lower())[:70]   # noqa: E731


# --------------------------------------------------------------------------- robots.txt, read the way RFC 9309 says
class Robots:
    """The longest matching rule decides and Allow wins a tie; * and $ are understood (Python's own reader does neither)."""

    def __init__(self, text: str, agent: str = "*"):
        groups, names, rules, seen_rule = [], [], [], False
        for raw in text.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            field, value = (p.strip() for p in line.split(":", 1))
            field = field.lower()
            if field == "user-agent":
                if seen_rule:
                    groups.append((names, rules))
                    names, rules, seen_rule = [], [], False
                names.append(value.lower())
            elif field in ("allow", "disallow"):
                seen_rule = True
                if value:
                    rules.append((field == "allow", value))
        if names:
            groups.append((names, rules))
        token = agent.split("/", 1)[0].lower()
        own = [r for n, rs in groups if any(x != "*" and x in token for x in n) for r in rs]
        self.rules = own or [r for n, rs in groups if "*" in n for r in rs]

    @staticmethod
    def _pattern(value: str):
        end = value.endswith("$")
        body = ".*".join(re.escape(part) for part in value.rstrip("$").split("*"))
        return re.compile(body + ("$" if end else ""))

    def allowed(self, path: str) -> bool:
        best = (-1, True)
        for allow, value in self.rules:
            if self._pattern(value).match(path):
                size = len(value)
                if size > best[0] or (size == best[0] and allow):
                    best = (size, allow)
        return best[1]


# --------------------------------------------------------------------------- OpenAlex
class OpenAlex:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = AGENT
        self.key = os.environ.get("OPENALEX_API_KEY", "").strip()
        self.calls, self.stopped, self.found, self.last_error = 0, "", None, ""

    def get(self, path: str, params: dict):
        if self.stopped:
            return None
        params = dict(params)
        if self.key:
            params["api_key"] = self.key
        for attempt in (1, 2, 3):
            try:
                r = self.session.get(OPENALEX + path, params=params, timeout=(15, 90))
            except requests.RequestException as exc:
                if attempt == 3:
                    self.stopped = type(exc).__name__
                    return None
                time.sleep(4 * attempt)
                continue
            self.calls += 1
            time.sleep(0.12)
            if r.status_code == 200:
                return r.json()
            if r.status_code == 429 and attempt < 3 and "daily" not in r.text[:400].lower():
                time.sleep(int(r.headers.get("Retry-After") or 5))
                continue
            if r.status_code in (400, 404):
                return {"error": r.status_code, "message": r.text[:200]}
            self.stopped = f"answer {r.status_code}" + (" (today's allowance is used up)" if r.status_code == 429 else "")
            return None
        return None

    def pages(self, path: str, params: dict, most: int = 400):
        """Every result of a list, page by page."""
        cursor, n = "*", 0
        while cursor and n < most and not out_of_time():
            data = self.get(path, {**params, "per_page": 100, "cursor": cursor})
            if not data or "results" not in data:
                self.last_error = (data or {}).get("message", self.stopped)
                return
            n += 1
            self.found = (data.get("meta") or {}).get("count")
            yield from data["results"]
            cursor = (data.get("meta") or {}).get("next_cursor")
            if not data["results"]:
                return


def nepal_authorships(work):
    """(author id, name, orcid, Nepali institution) for each author of a work who wrote it at an institution in Nepal."""
    for a in work.get("authorships") or []:
        here = [i.get("display_name") for i in a.get("institutions") or [] if i.get("country_code") == "NP" and i.get("display_name")]
        if here or "NP" in (a.get("countries") or []):
            person = a.get("author") or {}
            if person.get("id"):
                yield short(person["id"]), person.get("display_name") or "", short(person.get("orcid")), (here[0] if here else "")


def economists_in_nepal(oa: OpenAlex, trial: bool):
    """{author id: {n name, orcid, works: count, at: Counter of institutions}} from economics works written at institutions in Nepal."""
    people, note = {}, ""
    for field in (f"primary_topic.field.id:{ECON_FIELD}", f"primary_topic.field.id:fields/{ECON_FIELD}", f"topics.field.id:{ECON_FIELD}"):
        oa.found, oa.last_error, seen = None, "", 0
        for w in oa.pages("/works", {"filter": f"authorships.institutions.country_code:NP,{field}", "select": "id,authorships,publication_year"},
                          most=3 if trial else 400):
            seen += 1
            for aid, name, orcid, place in nepal_authorships(w):
                p = people.setdefault(aid, {"n": name, "orcid": orcid, "works": 0, "at": Counter()})
                p["works"] += 1
                p["orcid"] = p["orcid"] or orcid
                if place:
                    p["at"][place] += 1
        if seen:
            note = f"{oa.found:,} economics works written at institutions in Nepal ({seen:,} read), {len(people):,} authors among them"
            break
        note = f"the filter {field!r} was not accepted ({oa.last_error})"
        if oa.stopped:
            break
    return people, note


def works_of(oa: OpenAlex, aid: str):
    works = []
    for w in oa.pages("/works", {"filter": f"authorships.author.id:{aid}",
                                 "select": "id,doi,display_name,publication_year,cited_by_count,referenced_works,authorships,primary_location,primary_topic,type"},
                      most=8):
        if (w.get("type") or "") not in SKIP_TYPES:
            works.append(w)
    return works


# --------------------------------------------------------------------------- the measures
def h_index(counts) -> int:
    ordered = sorted((c for c in counts if c > 0), reverse=True)
    return sum(1 for rank, c in enumerate(ordered, 1) if c >= rank)


journal_key = lambda name: re.sub(r"[^a-z0-9]+", "", str(name or "").lower().replace("&", "and"))   # noqa: E731


def journal_of(work):
    source = ((work.get("primary_location") or {}).get("source")) or {}
    codes = [c for c in ([source.get("issn_l")] + list(source.get("issn") or [])) if c]
    return source.get("display_name") or "", codes


def is_economics(work, ratings) -> bool:
    field = short(((work.get("primary_topic") or {}).get("field") or {}).get("id"))
    name, codes = journal_of(work)
    if field == ECON_FIELD or re.search(r"econom", name, re.I):
        return True
    return any(re.match(r"38|3502", str(ratings[c][2])) for c in codes if c in ratings)


class Journals:
    """The weight of a journal: its ABDC rating, or one of the top domestic journals, or the common weight of every other outlet."""

    def __init__(self, ratings: dict, rules: dict):
        self.ratings, self.weights = ratings, rules["weights"]
        self.by_title = {}
        for rating, title, _field in ratings.values():
            self.by_title.setdefault(journal_key(title), rating)
        self.top = [journal_key(n) for n in rules.get("nepal_top_journals") or []]

    def rate(self, name: str, codes=()) -> str:
        """'A*', 'A', 'B', 'C', 'nepal_top' or 'other'."""
        key = journal_key(name)
        rating = next((self.ratings[c][0] for c in codes if c in self.ratings), "") or self.by_title.get(key, "")
        if any(t and t in key for t in self.top):                # whichever is higher: its ABDC rating or the top domestic weight
            return rating if rating and self.weights[rating] > self.weights["nepal_top"] else "nepal_top"
        return rating or "other"

    def weight(self, rating: str) -> float:
        return self.weights[rating]


def measure(aid: str, works: list, journals: Journals, ratings: dict) -> dict:
    """What OpenAlex knows of one researcher: who they are, and for each work its citations, self-citations, authors and journal."""
    ids = {w["id"] for w in works}
    own = Counter()                                              # how often each of the researcher's works is cited by their other works
    for w in works:
        for ref in set(w.get("referenced_works") or []):
            if ref in ids and ref != w["id"]:
                own[ref] += 1
    rows = []
    for w in works:
        cited = int(w.get("cited_by_count") or 0)
        name, codes = journal_of(w)
        rows.append({"k": title_key(w.get("display_name")), "c": cited, "self": min(own[w["id"]], cited), "n": max(1, len(w.get("authorships") or [])),
                     "j": name, "r": journals.rate(name, codes), "econ": is_economics(w, ratings), "y": w.get("publication_year") or 0})
    total, mine = sum(r["c"] for r in rows), sum(r["self"] for r in rows)
    latest = max((r["y"] for r in rows), default=0)
    places, countries = Counter(), Counter()                     # where the researcher is now: named most often in the last three years of their works
    for w in works:
        year = w.get("publication_year") or 0
        for a in w.get("authorships") or []:
            if short((a.get("author") or {}).get("id")) != aid or year < latest - 2:
                continue
            here = [(i.get("display_name"), i.get("country_code") or "") for i in a.get("institutions") or [] if i.get("display_name")]
            for inst in here:
                places[inst] += 1
            for country in {c for _, c in here}:
                countries[country] += 1
    country = countries.most_common(1)[0][0] if countries else ""
    place = next((p for p, _ in places.most_common() if p[1] == country), ("", ""))
    years = [r["y"] for r in rows if r["y"]]
    flags = []
    if len(rows) >= 250 or (years and max(years) - min(years) > 45):
        flags.append("may be several people of the same name")
    return {"rows": rows, "works": len(rows), "econ": sum(1 for r in rows if r["econ"]), "first": min(years, default=0), "latest": latest,
            "at": place[0], "country": country, "np": 1 if country == "NP" else 0,
            "self_share": round(mine / total, 4) if total else 0.0, "oa": {"c": total, "self": mine}, "flags": flags}


def rank_on_scholar(profile: dict, rows: list | None, share: float | None, journals: Journals) -> dict:
    """The researcher's figures on Google Scholar's counts, with a line for every paper on the profile page."""
    by_title = {r["k"]: r for r in rows or [] if r["k"]}
    lines, matched = [], 0
    for p in profile["papers"]:
        row = by_title.get(title_key(p["t"]))
        if row:
            matched += 1
            part = (row["self"] / row["c"]) if row["c"] else (share or 0.0)
            authors, rating, journal, basis = row["n"], row["r"], row["j"], "paper"
        else:
            part, authors, journal = (share or 0.0), max(1, p["n"]), p["v"]
            rating, basis = journals.rate(p["v"]), ("researcher" if share is not None else "none")
        weight = journals.weight(rating)
        net = p["c"] * (1 - part)
        lines.append({"t": p["t"], "y": p["y"], "j": journal, "c": p["c"], "s": round(part, 4), "sb": basis, "cc": round(net, 2), "n": authors,
                      "nm": 1 if (not row and p["more"]) else 0, "r": rating, "w": weight, "x": round(net * weight / authors, 3), "oa": 1 if row else 0})
    papers, listed = len(lines), sum(x["c"] for x in lines)
    rest = max(0, profile["c"] - listed)                         # citations of papers the page does not list
    corrected = sum(x["cc"] for x in lines) + rest * (1 - (share or 0.0))
    return {"c": profile["c"], "h": profile["h"], "i10": profile["i10"], "c5": profile["c5"], "papers": papers, "more": 1 if profile.get("more") else 0,
            "avg": round(profile["c"] / papers, 2) if papers else 0, "cc": round(corrected, 1), "cavg": round(corrected / papers, 2) if papers else 0,
            "ch": h_index(round(x["cc"]) for x in lines), "self": round(1 - corrected / profile["c"], 4) if profile["c"] else 0.0,
            "score": round(sum(x["x"] for x in lines), 2), "matched": matched, "corrected": 1 if share is not None else 0,
            "name": profile["name"], "place": profile["place"], "read": profile["read"], "lines": lines}


# --------------------------------------------------------------------------- Google Scholar profile pages
def scholar_profile(page: str) -> dict | None:
    name = re.search(r'id="gsc_prf_in"[^>]*>(.*?)</div>', page, re.S)
    stats = [int(x) for x in re.findall(r'class="gsc_rsb_std"[^>]*>(\d+)<', page)]
    if not name or len(stats) < 6:
        return None
    clean = lambda s: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()   # noqa: E731
    papers = []
    for row in re.split(r'<tr[^>]*class="gsc_a_tr"', page)[1:]:
        title = re.search(r'class="gsc_a_at"[^>]*>(.*?)</a>', row, re.S)
        grey = re.findall(r'<div class="gs_gray">(.*?)</div>', row, re.S)
        cited = re.search(r'class="gsc_a_ac[^"]*"[^>]*>(\d*)', row)
        year = re.search(r'class="gsc_a_h[^"]*"[^>]*>(\d{4})', row)
        if not title:
            continue
        authors = clean(grey[0]) if grey else ""
        venue = clean(re.sub(r'<span class="gs_oph">.*?</span>', "", grey[1], flags=re.S)) if len(grey) > 1 else ""
        papers.append({"t": clean(title.group(1)), "c": int(cited.group(1) or 0) if cited else 0, "y": int(year.group(1)) if year else 0,
                       "n": len([a for a in authors.split(",") if a.strip() and a.strip() != "..."]), "more": authors.endswith("..."),
                       "v": re.sub(r"[\s,(]*\d.*$", "", venue).strip()})          # the journal's name: what stands before the volume and pages
    place = re.search(r'class="gsc_prf_il"[^>]*>(.*?)</div>', page, re.S)
    more = re.search(r'<button[^>]*id="gsc_bpf_more"[^>]*>', page)
    return {"name": clean(name.group(1)), "place": clean(place.group(1)) if place else "",
            "c": stats[0], "c5": stats[1], "h": stats[2], "h5": stats[3], "i10": stats[4], "papers": papers,
            "more": bool(more and "disabled" not in more.group(0)), "read": date.today().isoformat()}


class Scholar:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": AGENT, "Accept-Language": "en"})
        self.rules, self.refused, self.read = None, "", 0

    def profile(self, sid: str):
        """(profile, note). One page a researcher; nothing is asked after a refusal."""
        if self.refused:
            return None, self.refused
        try:
            if self.rules is None:
                r = self.session.get(SCHOLAR + "/robots.txt", timeout=(10, 20))
                if r.status_code != 200 or "user-agent" not in r.text.lower():
                    self.refused = f"robots.txt could not be read (answer {r.status_code})"
                    return None, self.refused
                self.rules = Robots(r.text, AGENT)
                time.sleep(3)
            path = f"/citations?user={sid}&hl=en&pagesize=100"
            if not self.rules.allowed(path):
                self.refused = "robots.txt asks robots not to read profile pages"
                return None, self.refused
            if self.read:
                time.sleep(SCHOLAR_PAUSE)
            r = self.session.get(SCHOLAR + path, timeout=(10, 30))
            self.read += 1
        except requests.RequestException as exc:
            self.refused = type(exc).__name__
            return None, self.refused
        if r.status_code == 404:
            return None, "no profile with this id"
        text = r.text
        if r.status_code != 200 or "gs_captcha" in text or "unusual traffic" in text.lower() or "/sorry/" in r.url:
            self.refused = f"Google Scholar did not give the page (answer {r.status_code}" + (", asks to prove a person is reading" if r.status_code == 200 else "") + ")"
            return None, self.refused
        found = scholar_profile(text)
        if not found:
            return None, f"the page was given ({len(text):,} characters) but the figures were not found on it"
        return found, "ok"


def name_tokens(name: str) -> set:
    return {t for t in re.sub(r"[^a-z ]+", " ", html.unescape(str(name or "")).lower().replace(".", " ")).split() if len(t) > 1 and t not in ("dr", "prof", "phd", "mr", "ms", "mrs")}


def same_person(a: str, b: str) -> bool:
    """Two spellings of one name: the same words, or all the words of the shorter within the longer (at least two)."""
    x, y = name_tokens(a), name_tokens(b)
    small, large = (x, y) if len(x) <= len(y) else (y, x)
    return len(small) >= 2 and small <= large


def saved_pages(today: str) -> dict:
    """Profile pages a person saved from their own browser: read, kept as figures in scholar_pages.json, and the files removed."""
    store = json.loads(PAGES.read_text(encoding="utf-8")) if PAGES.exists() else {}
    pages, added = dict(store.get("pages") or {}), 0
    for path in sorted(SAVED.rglob("*")) if SAVED.exists() else []:
        if not path.is_file() or path.name == "README.md":
            continue
        if path.suffix.lower() in (".html", ".htm"):
            text = path.read_text(encoding="utf-8", errors="replace")
            profile = scholar_profile(text)
            sid = re.search(r"citations\?(?:[^\s\"'<>]*?(?:&amp;|&))?user=([\w-]{8,20})", text)
            if profile and sid:
                profile.update({"read": today, "by": "a page saved by hand", "file": path.name[:80]})
                pages[sid.group(1)] = profile
                added += 1
                print(f"Saved page: {profile['name']} ({profile['place'][:50]}): citations {profile['c']}, {len(profile['papers'])} papers" + (", and more not shown on the page" if profile["more"] else ""), flush=True)
            else:
                print(f"Saved page: {path.name[:60]} is not a Google Scholar profile page, or its figures were not found", flush=True)
        path.unlink()                                            # only the figures are kept, not the page
    if added or not PAGES.exists():
        PAGES.write_text(json.dumps({"note": "Figures read from Google Scholar profile pages that a person saved from their own browser and uploaded to data/research/scholar_saved/. "
                                             "Key: the profile's id. read: the day the file was added.", "pages": dict(sorted(pages.items()))}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return pages


def scholar_on_orcid(session, orcid: str):
    """The id of the Google Scholar profile a researcher links from their own ORCID record ('' if none; None if ORCID did not answer)."""
    try:
        r = session.get(f"{ORCID}/{orcid}/researcher-urls", headers={"Accept": "application/json", "User-Agent": AGENT}, timeout=(10, 25))
        time.sleep(0.4)
        if r.status_code != 200:
            return None
        for link in (r.json() or {}).get("researcher-url") or []:
            m = re.search(r"scholar\.google\.[a-z.]+/citations\?(?:[^\s\"']*&)?user=([\w-]{8,20})", ((link.get("url") or {}).get("value") or ""))
            if m:
                return m.group(1)
        return ""
    except (requests.RequestException, ValueError):
        return None


# --------------------------------------------------------------------------- the run
def journal_ratings():
    """{issn: (rating, title, field of research)} from the ABDC list, as the Journal articles page uses it."""
    try:
        sys.path.insert(0, str(Path(__file__).parent))
        from build_articles import abdc_ratings, abdc_workbook
        from check_releases import make_session

        book = abdc_workbook(make_session())
        return abdc_ratings(book)[0] if book else {}
    except Exception as exc:                                    # noqa: BLE001
        print(f"ABDC list: not available ({str(exc)[:140]}); no journal takes an ABDC weight in this run", flush=True)
        return {}


def main():
    trial = "--trial" in sys.argv
    register = json.loads(REGISTER.read_text(encoding="utf-8"))
    given = register.get("rules") or {}
    rules = {**DEFAULT_RULES, **given, "weights": {**DEFAULT_RULES["weights"], **(given.get("weights") or {})}}
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    kept = {p["id"]: p for p in old.get("people") or []}
    redo = old.get("v") != VERSION or old.get("rules") != rules  # the rules or weights changed: everything is worked out again
    if old.get("v") != VERSION:
        for p in kept.values():
            p.pop("asked", None)
            if not (p.get("gs_raw") or {}).get("papers"):
                p.pop("gs", None)                                # figures of an earlier version, without the papers behind them
    left_out = {short(x) for x in register.get("leave_out") or []}
    today = date.today()
    stale = lambda p, field, days=AGAIN_DAYS: not p.get(field) or (today - date.fromisoformat(p[field])).days >= days   # noqa: E731

    oa = OpenAlex()
    print("OpenAlex: " + ("asking with the key" if oa.key else "no key is set (OPENALEX_API_KEY): only a few questions can be asked"), flush=True)
    ratings = journal_ratings()
    journals = Journals(ratings, rules)

    # 1. who: economists at institutions in Nepal, and the register
    found, note = economists_in_nepal(oa, trial)
    print("OpenAlex: " + (note or f"the list of works could not be read ({oa.stopped})"), flush=True)
    by_orcid = {p["orcid"]: aid for aid, p in found.items() if p["orcid"]}
    named = {}
    for person in register.get("people") or []:
        aid = short(person.get("openalex")) or by_orcid.get(short(person.get("orcid")), "")
        if not aid and person.get("orcid"):
            data = oa.get("/authors", {"filter": f"orcid:{short(person['orcid'])}", "select": "id,display_name", "per_page": 5})
            hits = (data or {}).get("results") or []
            aid = short(hits[0]["id"]) if hits else ""
        if not aid:                                              # still read their Scholar profile: the citations need nothing else
            aid = "R-" + (short(person.get("orcid")) or person.get("scholar") or re.sub(r"\W+", "", person.get("name", "")))
            print(f"Register: {person.get('name')!r} was not found in OpenAlex" + (f" ({oa.stopped})" if oa.stopped else " (give an ORCID or an OpenAlex author id)"), flush=True)
        named[aid] = person
        for other in [k for k, p in kept.items() if k != aid and k.startswith("R-") and p.get("scholar") and p.get("scholar") == person.get("scholar")]:
            kept.setdefault(aid, {}).update({k: v for k, v in kept.pop(other).items() if k in ("gs", "gs_raw", "scholar")})   # now found in OpenAlex
    candidates = [aid for aid, p in found.items() if p["works"] >= rules["min_works"] and aid not in left_out]
    people = {k: v for k, v in kept.items() if k not in left_out}
    for aid in list(named) + candidates:                         # a line for everyone, before their works are read
        person = named.get(aid, {})
        entry = people.setdefault(aid, {"id": aid})
        entry["n"] = person.get("name") or entry.get("n") or (found.get(aid) or {}).get("n") or ""
        entry["orcid"] = short(person.get("orcid")) or entry.get("orcid") or (found.get(aid) or {}).get("orcid") or ""
        entry["confirmed"] = 1 if aid in named else 0
        entry["basis"] = person.get("basis") or entry.get("basis") or "institution"
        if person.get("scholar"):
            entry["scholar"], entry["scholar_from"] = person["scholar"], "register"
        if aid in named:
            entry["listed"] = 1
            entry["at"] = person.get("at") or entry.get("at") or ""
    print(f"Candidates: {len(candidates):,} authors with {rules['min_works']} or more such works; {len(named)} in the register", flush=True)

    # 2. the Scholar profile a researcher links from their own ORCID record
    session, looked, linked = requests.Session(), 0, 0
    for entry in sorted(people.values(), key=lambda p: -p.get("listed", 0)):
        if out_of_time() or (trial and looked >= 8):
            break
        if entry.get("scholar_from") == "register" or not entry.get("orcid") or not stale(entry, "orcid_asked", ORCID_AGAIN_DAYS) or not (entry.get("listed") or "oa" not in entry):
            continue
        sid = scholar_on_orcid(session, entry["orcid"])
        if sid is None:
            print("ORCID: did not answer; the rest is asked on a later run", flush=True)
            break
        looked += 1
        entry["orcid_asked"] = today.isoformat()
        if sid:
            linked += 1
            entry["scholar"], entry["scholar_from"] = sid, "orcid"
    print(f"ORCID: {looked} records looked at, {linked} link a Google Scholar profile; "
          f"{sum(1 for p in people.values() if p.get('scholar'))} profiles known in all", flush=True)

    # 3. Google Scholar figures: from the profile pages people saved and uploaded. Nothing is asked of Google Scholar unless the register says so.
    pages, fresh, unmatched = saved_pages(today.isoformat()), set(), []
    owner = {p["scholar"]: p for p in people.values() if p.get("scholar")}
    for sid, page in pages.items():
        entry = owner.get(sid)
        if not entry:                                            # whose page is it? by name, among the researchers held
            same = [p for p in people.values() if not p.get("scholar") and same_person(p.get("n", ""), page["name"])]
            same = [p for p in same if p.get("listed")] or same
            if len(same) != 1:
                unmatched.append({"scholar": sid, "name": page["name"], "place": page["place"], "c": page["c"], "why": "no researcher of this name is held" if not same else "more than one researcher has this name"})
                continue
            entry = same[0]
            entry["scholar"], entry["scholar_from"] = sid, "saved page"
        if (entry.get("gs_raw") or {}).get("read", "") < page["read"] or not (entry.get("gs_raw") or {}).get("papers"):
            entry["gs_raw"] = page
            fresh.add(entry["id"])
        entry["name_differs"] = 0 if same_person(entry.get("n", ""), page["name"]) else 1
    print(f"Saved pages: {len(pages)} held, {len(fresh)} new or newer, {len(unmatched)} not matched to a researcher", flush=True)
    scholar, done = Scholar(), 0
    if rules.get("scholar_requests"):
        for entry in sorted((p for p in people.values() if p.get("scholar") and (p.get("listed") or p.get("confirmed"))), key=lambda p: (-p.get("confirmed", 0), (p.get("gs_raw") or {}).get("read", ""))):
            raw = entry.get("gs_raw")
            if raw and raw.get("papers") is not None and not stale(raw, "read"):
                continue
            if scholar.refused or done >= (3 if trial else SCHOLAR_MOST) or out_of_time():
                break
            profile, said = scholar.profile(entry["scholar"])
            if not profile:
                print(f"Google Scholar: {entry['n']}: {said}", flush=True)
                continue
            done += 1
            entry["gs_raw"] = profile
            fresh.add(entry["id"])
        print(f"Google Scholar: {done} profile pages read" + (f"; then: {scholar.refused}" if scholar.refused else ""), flush=True)

    # 4. each researcher's works in OpenAlex: who they are, and what the corrections need
    order = sorted((a for a in list(named) + candidates if not a.startswith("R-")),
                   key=lambda a: (0 if a in fresh or (redo and people[a].get("gs_raw")) else 1, -(found.get(a) or {}).get("works", 0)))
    order = list(dict.fromkeys(order))
    if trial:
        order = order[:len(named) + 6]
    asked = 0
    for aid in order:
        if out_of_time() or oa.stopped:
            break
        entry = people[aid]
        again = aid in fresh or stale(entry, "asked") or (entry.get("gs_raw") and (redo or not entry.get("gs")))
        if not again:
            continue
        works = works_of(oa, aid)
        if oa.stopped or not works:
            continue
        asked += 1
        m = measure(aid, works, journals, ratings)
        entry.update({"at": (named.get(aid) or {}).get("at") or m["at"], "country": m["country"], "np": m["np"], "works": m["works"], "econ": m["econ"],
                      "first": m["first"], "latest": m["latest"], "self_share": m["self_share"], "oa": m["oa"], "flags": m["flags"], "asked": today.isoformat()})
        share = m["econ"] / m["works"] if m["works"] else 0
        entry["listed"] = 1 if aid in named or (m["np"] and share >= rules["min_share"] and m["econ"] >= rules["min_works"] and not m["flags"]) else 0
        if (entry.get("gs_raw") or {}).get("papers") is not None:
            entry["gs"] = rank_on_scholar(entry["gs_raw"], m["rows"], m["self_share"], journals)
    for aid, entry in people.items():                            # in the register but not in OpenAlex: Scholar's figures with no correction for self-citation
        if aid.startswith("R-") and (entry.get("gs_raw") or {}).get("papers") is not None:
            entry["gs"] = rank_on_scholar(entry["gs_raw"], None, None, journals)
    print(f"OpenAlex: works of {asked} researchers read in {oa.calls} questions" + (f"; stopped: {oa.stopped}" if oa.stopped else ""), flush=True)

    ranked = sorted((p for p in people.values() if p.get("listed") and p.get("gs")), key=lambda p: -p["gs"]["score"])
    everyone = sorted(people.values(), key=lambda p: (0 if p.get("listed") and p.get("gs") else 1 if p.get("listed") else 2, -((p.get("gs") or {}).get("score") or 0), p.get("n", "")))
    OUT.write_text(json.dumps({
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "v": VERSION,
        "status": "pilot: not checked person by person and not shown to visitors",
        "rules": rules,
        "abdc": bool(ratings),
        "note": "n name, at institution, listed 1 if the person meets the rules or was entered by the administrator, scholar the id of their Google Scholar profile and scholar_from where it was found "
                "(register, or the researcher's own ORCID record). gs: the ranking figures on Google Scholar's counts: c citations, h, i10, papers on the profile page (more 1 if the profile has more "
                "than the page lists), avg citations per paper, self the share taken out as self-citation, cc corrected citations, cavg corrected citations per paper, ch h-index on corrected citations, "
                "score the sum over papers of corrected citations x journal weight / authors, lines one line a paper (t title, y year, j journal, c citations, s self-cited share and sb whether it was "
                "measured on the paper, taken from the researcher's overall share or not available, cc corrected, n authors, nm 1 if Scholar shows only some of the authors, r journal rating, w weight, x the paper's score). "
                "oa: OpenAlex's own count of citations and self-citations, used only to measure the self-cited share. gs_raw: what the profile page said.",
        "counts": {"people": len(people), "listed": sum(1 for p in people.values() if p.get("listed")), "ranked": len(ranked),
                   "profiles_known": sum(1 for p in people.values() if p.get("scholar") and p.get("listed")), "pages": len(pages), "scholar_refused": scholar.refused},
        "unmatched": unmatched,
        "people": everyone,
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"OK {OUT}: {len(people)} researchers held, {sum(1 for p in people.values() if p.get('listed'))} meet the rules, {len(ranked)} ranked on Google Scholar figures", flush=True)
    if trial:
        for p in ranked[:12]:
            g = p["gs"]
            print(f"  {p['n'][:28]:28} {p.get('at', '')[:26]:26} Scholar c {g['c']:5} papers {g['papers']:3} avg {g['avg']:6.1f} | self {g['self']:.0%} corrected {g['cc']:7.1f} | score {g['score']:7.1f}", flush=True)
            for x in g["lines"][:3]:
                print(f"      {x['c']:4} x (1 - {x['s']:.2f}) x {x['w']} / {x['n']} = {x['x']:7.2f}  [{x['r']}] {x['j'][:30]:30} {x['t'][:50]}", flush=True)


if __name__ == "__main__":
    main()
