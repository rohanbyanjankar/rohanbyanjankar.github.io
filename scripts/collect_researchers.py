"""Researchers in economics at institutions in Nepal, with three citation measures.  PILOT: not shown on the site.

Who is counted
- found automatically: an author with at least `min_works` economics works written at an institution in Nepal
  (OpenAlex), whose latest work is still from an institution in Nepal and for whom economics is a large part of the
  work (`min_share`);
- added by hand in data/research/researchers.json: anyone the administrator confirms, including researchers of
  Nepali origin working abroad. Origin is never guessed from a name: it is entered by the administrator or by the
  researcher.

The three measures
1. Raw: citations, h-index and i10-index as Google Scholar shows them on the researcher's own profile page. Read only
   for researchers whose profile id is in the register, one page each, slowly, and only while Google Scholar's
   robots.txt allows profile pages. If Scholar refuses once, it is left alone for the rest of the run.
2. Self-citation corrected: a paper's citations less the share that comes from the researcher's own other papers.
   Google Scholar does not say who cites a paper, so that share is measured in OpenAlex and applied to Scholar's count.
3. Prestige and authors: each paper's corrected citations x the journal's weight / the number of authors, added up.
   The weights are in the register ("weights") and use the ABDC journal list.

Where there is no Scholar profile id, the same three measures are worked out from OpenAlex's own citation counts and
marked as such.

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
VERSION = 2                          # raised when the rules below change, so that everyone is worked out again
ECON_FIELD = "20"                    # OpenAlex: Economics, Econometrics and Finance
SKIP_TYPES = {"paratext", "erratum", "retraction", "peer-review", "dataset", "supplementary-materials", "editorial", "letter", "grant", "standard"}
DEFAULT_RULES = {"min_works": 3, "min_share": 0.4,
                 "weights": {"A*": 2.0, "A": 1.5, "B": 1.25, "C": 1.0, "unranked": 0.75}}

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


def weight_of(work, ratings, weights):
    _, codes = journal_of(work)
    rating = next((ratings[c][0] for c in codes if c in ratings), "")
    return weights.get(rating, weights["unranked"]), rating


def measure(aid: str, works: list, ratings: dict, rules: dict) -> dict:
    """Everything worked out from one researcher's works in OpenAlex."""
    weights = rules["weights"]
    ids = {w["id"] for w in works}
    own = Counter()                                              # how often each of the researcher's works is cited by their other works
    for w in works:
        for ref in set(w.get("referenced_works") or []):
            if ref in ids and ref != w["id"]:
                own[ref] += 1
    rows, rated = [], Counter()
    for w in works:
        cited = int(w.get("cited_by_count") or 0)
        mine = min(own[w["id"]], cited)
        authors = max(1, len(w.get("authorships") or []))
        weight, rating = weight_of(w, ratings, weights)
        rated[rating or "unranked"] += 1
        rows.append({"k": title_key(w.get("display_name")), "c": cited, "self": mine, "n": authors, "w": weight, "econ": is_economics(w, ratings),
                     "y": w.get("publication_year") or 0})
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
    recent_np = country == "NP"
    years = [r["y"] for r in rows if r["y"]]
    flags = []
    if len(rows) >= 250 or (years and max(years) - min(years) > 45):
        flags.append("may be several people of the same name")
    return {
        "rows": rows,
        "works": len(rows), "econ": sum(1 for r in rows if r["econ"]), "first": min(years, default=0), "latest": latest,
        "at": place[0], "country": place[1], "np": 1 if recent_np else 0,
        "self_share": round(mine / total, 4) if total else 0.0,
        "oa": {"c": total, "h": h_index(r["c"] for r in rows), "i10": sum(1 for r in rows if r["c"] >= 10),
               "cc": total - mine, "ch": h_index(r["c"] - r["self"] for r in rows),
               "wc": round(sum((r["c"] - r["self"]) * r["w"] / r["n"] for r in rows), 2),
               "pp": round(sum(r["w"] / r["n"] for r in rows), 2)},
        "rated": dict(rated), "flags": flags,
    }


def with_scholar(m: dict, gs: dict, weights: dict) -> dict:
    """Measures 2 and 3 on Google Scholar's citation counts: the self-citation share, authors and journal come from OpenAlex where the paper is found there."""
    if m is None:                                                # the researcher's works have not been read from OpenAlex yet
        return {"c": gs["c"], "h": gs["h"], "i10": gs["i10"], "c5": gs["c5"], "h5": gs["h5"], "cc": None, "ch": None, "wc": None, "pp": None,
                "listed": len(gs["papers"]), "matched": 0, "read": gs["read"]}
    by_title = {r["k"]: r for r in m["rows"] if r["k"]}
    share, net, weighted, points, matched = m["self_share"], [], 0.0, 0.0, 0
    for p in gs["papers"]:
        row = by_title.get(title_key(p["t"]))
        if row:
            matched += 1
            part = (row["self"] / row["c"]) if row["c"] else share
            authors, weight = row["n"], row["w"]
        else:
            part, authors, weight = share, max(1, p["n"]), weights["unranked"]
        n = p["c"] * (1 - part)
        net.append(n)
        weighted += n * weight / authors
        points += weight / authors
    listed = sum(p["c"] for p in gs["papers"])
    rest = max(0, gs["c"] - listed) * (1 - share)                # citations of papers beyond those the profile page lists
    return {"c": gs["c"], "h": gs["h"], "i10": gs["i10"], "c5": gs["c5"], "h5": gs["h5"],
            "cc": round(sum(net) + rest), "ch": h_index(round(x) for x in net), "wc": round(weighted, 2), "pp": round(points, 2),
            "listed": len(gs["papers"]), "matched": matched, "read": gs["read"]}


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
        papers.append({"t": clean(title.group(1)), "c": int(cited.group(1) or 0) if cited else 0, "y": int(year.group(1)) if year else 0,
                       "n": len([a for a in authors.split(",") if a.strip() and a.strip() != "..."]), "more": authors.endswith("...")})
    place = re.search(r'class="gsc_prf_il"[^>]*>(.*?)</div>', page, re.S)
    return {"name": clean(name.group(1)), "place": clean(place.group(1)) if place else "",
            "c": stats[0], "c5": stats[1], "h": stats[2], "h5": stats[3], "i10": stats[4], "papers": papers, "read": date.today().isoformat()}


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
        print(f"ABDC list: not available ({str(exc)[:140]}); every journal counts as unranked in this run", flush=True)
        return {}


def main():
    trial = "--trial" in sys.argv
    register = json.loads(REGISTER.read_text(encoding="utf-8"))
    rules = {**DEFAULT_RULES, **(register.get("rules") or {})}
    rules["weights"] = {**DEFAULT_RULES["weights"], **((register.get("rules") or {}).get("weights") or {})}
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    kept = {p["id"]: p for p in old.get("people") or []}
    if old.get("v") != VERSION:                                  # the rules changed: everyone is worked out again (Scholar figures already read are kept)
        for p in kept.values():
            p.pop("asked", None)
    left_out = {short(x) for x in register.get("leave_out") or []}
    today = date.today()
    stale = lambda p, field: not p.get(field) or (today - date.fromisoformat(p[field])).days >= AGAIN_DAYS   # noqa: E731

    oa = OpenAlex()
    print("OpenAlex: " + ("asking with the key" if oa.key else "no key is set (OPENALEX_API_KEY): only a few questions can be asked"), flush=True)
    ratings = journal_ratings()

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
        if not aid:                                              # still read their Scholar profile: the raw figures need nothing else
            aid = "R-" + (short(person.get("orcid")) or person.get("scholar") or re.sub(r"\W+", "", person.get("name", "")))
            print(f"Register: {person.get('name')!r} was not found in OpenAlex" + (f" ({oa.stopped})" if oa.stopped else " (give an ORCID or an OpenAlex author id)"), flush=True)
        named[aid] = person
        for other in [k for k, p in kept.items() if k != aid and k.startswith("R-") and p.get("scholar") and p.get("scholar") == person.get("scholar")]:
            kept.setdefault(aid, {}).update({k: v for k, v in kept.pop(other).items() if k in ("gs", "gs_raw", "scholar")})   # now found in OpenAlex
    candidates = [aid for aid, p in found.items() if p["works"] >= rules["min_works"] and aid not in left_out]
    order = list(named) + sorted((a for a in candidates if a not in named), key=lambda a: -found[a]["works"])
    if trial:
        order = order[:len(named) + 6]
    print(f"Candidates: {len(candidates):,} authors with {rules['min_works']} or more such works; {len(named)} in the register", flush=True)

    # 2. each researcher's works and the measures from them
    people, asked = dict(kept), 0
    for aid in order:
        if out_of_time() or oa.stopped:
            break
        have = people.get(aid)
        if aid.startswith("R-"):
            continue
        if have and not stale(have, "asked") and aid not in named:
            continue
        works = works_of(oa, aid)
        if oa.stopped or not works:
            continue
        asked += 1
        m = measure(aid, works, ratings, rules)
        person = named.get(aid, {})
        entry = {"id": aid, "n": person.get("name") or (found.get(aid) or {}).get("n") or "", "orcid": short(person.get("orcid")) or (found.get(aid) or {}).get("orcid") or "",
                 "at": person.get("at") or m["at"], "country": m["country"], "np": m["np"], "basis": person.get("basis") or "institution",
                 "works": m["works"], "econ": m["econ"], "first": m["first"], "latest": m["latest"], "self_share": m["self_share"],
                 "oa": m["oa"], "rated": m["rated"], "flags": m["flags"], "asked": today.isoformat(), "confirmed": 1 if aid in named else 0,
                 "scholar": person.get("scholar") or (have or {}).get("scholar") or "", "gs": (have or {}).get("gs"), "gs_raw": (have or {}).get("gs_raw"),
                 "_rows": m["rows"]}
        share = m["econ"] / m["works"] if m["works"] else 0
        entry["listed"] = 1 if aid in named or (m["np"] and share >= rules["min_share"] and m["econ"] >= rules["min_works"] and not m["flags"]) else 0
        people[aid] = entry
    print(f"OpenAlex: works of {asked} researchers read in {oa.calls} questions" + (f"; stopped: {oa.stopped}" if oa.stopped else ""), flush=True)

    # 3. Google Scholar, for those whose profile id is in the register. What a profile page said is kept (gs_raw), so the
    #    measures can be worked out again when the weights change without asking Scholar again.
    scholar, done = Scholar(), 0
    for aid, person in named.items():
        if not person.get("scholar"):
            continue
        entry = people.get(aid)
        if not entry or "oa" not in entry:                       # OpenAlex has not answered for this person: the raw figures only
            entry = people[aid] = {**(entry or {}), "id": aid, "n": person.get("name", ""), "orcid": short(person.get("orcid")), "at": person.get("at", ""),
                                   "basis": person.get("basis") or "institution", "confirmed": 1, "listed": 1, "scholar": person["scholar"]}
        raw = entry.get("gs_raw")
        if (not raw or stale(raw, "read") or trial) and not scholar.refused and done < SCHOLAR_MOST and not out_of_time():
            profile, said = scholar.profile(person["scholar"])
            if profile:
                done += 1
                raw = entry["gs_raw"] = profile
                if trial:
                    print(f"Google Scholar: {profile['name']} ({profile['place'][:60]}): citations {profile['c']}, h {profile['h']}, i10 {profile['i10']}; "
                          f"{len(profile['papers'])} papers on the page", flush=True)
            else:
                print(f"Google Scholar: {entry['n']}: {said}", flush=True)
        if raw:
            entry["gs"] = with_scholar({"rows": entry["_rows"], "self_share": entry["self_share"]} if "_rows" in entry else None, raw, rules["weights"])
        elif entry.get("gs") and "_rows" not in entry:
            pass                                                 # figures read by an earlier version, before the page itself was kept
    print(f"Google Scholar: {done} profile pages read" + (f"; then: {scholar.refused}" if scholar.refused else ""), flush=True)

    for entry in people.values():
        entry.pop("_rows", None)
    score = lambda p: ((p.get("gs") or {}).get("wc") if (p.get("gs") or {}).get("wc") is not None else (p.get("oa") or {}).get("wc")) or 0   # noqa: E731
    listed = sorted((p for p in people.values() if p.get("listed")), key=lambda p: -score(p))
    OUT.write_text(json.dumps({
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "v": VERSION,
        "status": "pilot: not checked person by person and not shown on the site",
        "rules": rules,
        "note": "n name, at institution, np the latest work is from an institution in Nepal, basis why the person is counted, works and econ how many works and how many in economics, "
                "self_share the share of citations that come from the researcher's own papers, oa measures on OpenAlex's counts, gs measures on Google Scholar's counts "
                "(c citations, h, i10, cc citations after self-citations are taken out, ch h-index on those, wc corrected citations x journal weight / authors, pp journal weight / authors), "
                "listed 1 if the person meets the rules, confirmed 1 if the administrator entered them, flags reasons to check the record by hand.",
        "counts": {"people": len(people), "listed": len(listed), "with_scholar": sum(1 for p in people.values() if p.get("gs"))},
        "people": sorted(people.values(), key=lambda p: (-p.get("listed", 0), -score(p))),
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"OK {OUT}: {len(people)} researchers held, {len(listed)} meet the rules, {sum(1 for p in people.values() if p.get('gs'))} with Google Scholar figures", flush=True)
    if trial:
        for p in [x for x in listed if "oa" in x][:12]:
            print(f"  {p['n'][:28]:28} {p['at'][:30]:30} works {p['works']:3} econ {p['econ']:3} | OpenAlex c {p['oa']['c']:5} h {p['oa']['h']:2} | corrected {p['oa']['cc']:5} "
                  f"(self {p['self_share']:.0%}) | weighted {p['oa']['wc']:8.1f} | {p['rated']}", flush=True)


if __name__ == "__main__":
    main()
