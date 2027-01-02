#!/usr/bin/env python3
"""What Nepal's think tanks publish: their reports, papers and briefs for the Publications library, and the
articles on their own pages for the Blogs page.

Each institute in data/research/thinktanks.json says where its work is listed:

  "feeds":   feeds the institute publishes, each marked "pub" (a list of publications: reports, working papers,
             policy briefs) or "post" (articles, commentaries, columns). An entry of a "post" feed whose address or
             category says it is a publication is moved to the publications, and the other way round.
  "listing": a reader written for a site that has no feed (NDRI's publication pages).
  "library": the address of a library that answers a search (ICIMOD's HimalDoc), asked for work on Nepal.

Publications are kept in data/research/thinktank_publications.json and added to at every run: a feed shows only
an institute's latest work, so the store is the record. scripts/build_library.py puts them in the Publications
library beside those of the World Bank and the IMF. Articles are returned to scripts/collect_research.py, which
lists them on the Blogs page. Titles, links and dates only; robots.txt is honoured.
"""
from __future__ import annotations

import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode, urlparse

from collect_news import parse_feed

ROOT = Path("data/research")
STORE = ROOT / "thinktank_publications.json"
SEED = ROOT / "thinktank_seed.json"      # publications added by hand, for a site that does not let the collector in
BACK_PAGES = 8                   # pages of a feed read the first time, to bring in earlier work
UNREACHABLE = re.compile(r"Timeout|ConnectionError|SSLError")
LEFT_OUT = re.compile(r"call for (?:applications?|proposals?|papers?|expression)|vacanc|job opening|we are hiring|\bintern(?:ship)?s?\b|fellowship program|\btender\b|"
                      r"request for proposal|terms of reference|expression of interest|casino|betting|promo[- ]?code|poker|sportsbook|jackpot", re.I)
# What an institute posts about its own diary is not an article: who sat on a panel, a workshop held, a notice, a call for quotations.
NOT_ARTICLE = re.compile(r"^(?:panel+ists?|participation|participated|participates|speaker|moderator|discussant|resource person|presentation (?:at|on)|book launch|notice|"
                         r"announcement|invitation|press (?:release|statement|note))\b|call for|\bquotations?\b|\bnotice\b|vacanc|सूचना", re.I)
EVENT = re.compile(r"\b(?:workshops?|seminars?|webinars?|conferences?|meetings?|consultations?|roundtables?|symposi(?:um|a)|trainings?|orientation|agm|dissemination|"
                   r"launch(?:ed|es)?|programme held|program held|interaction program(?:me)?)\b", re.I)
REFLECTIVE = re.compile(r"^(?:reflections?|lessons?|takeaways?|outcomes?|what|why|how|beyond|after|ahead of|towards?|road to|expectations?|implications?|analysis|review|rethinking|"
                        r"reimagining|making sense)\b|\?\s*$|ministerial conference|\bcop\s?\d+|\bmc\s?\d+\b", re.I)


def is_article(title: str) -> bool:
    return not NOT_ARTICLE.search(title) and not (EVENT.search(title) and not REFLECTIVE.search(title))


PUB_PATH = re.compile(r"/(?:publications?|portfolio|reports?|policy-briefs?|working-papers?|study-reports?|policy-compendiums?|nefsearch|nefports?|books?)/", re.I)
PUB_CATEGORY = re.compile(r"\b(?:reports?|policy briefs?|working papers?|discussion papers?|publications?|policy compendiums?|e-?books?|books?(?! (?:discussions?|reviews?|launch|talks?))|research papers?|occasional papers?|proceedings|nefsearch|nefport)\b", re.I)
POST_CATEGORY = re.compile(r"published articles?|op-?eds?|opinion|\bblogs?\b|commentar|columns?|neftake|nefview|explainer|book (?:discussions?|reviews?)|events?", re.I)


def clean(text) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", str(text or "")))).strip()


def host(url: str) -> str:
    h = urlparse(url).netloc.split(":")[0].lower()
    return h[4:] if h.startswith("www.") else h


def read_feed(web, tank: dict, feed: dict, first: bool) -> tuple[list[dict], list[dict], str]:
    """(publications, articles, note) from one feed; several pages the first time."""
    pubs, posts, pages, note = [], [], 0, ""
    for page in range(1, (feed.get("pages", BACK_PAGES) if first else 1) + 1):      # "pages" in the list: how far back the first reading goes
        url = feed["u"] if page == 1 else f"{feed['u']}{'&' if '?' in feed['u'] else '?'}paged={page}"
        body, answer = web.get(url)
        entries = parse_feed(body) if body else None
        if not entries:
            note = note or (answer if body is None else "not a feed" if entries is None else "an empty feed")
            break
        pages += 1
        before = len(pubs) + len(posts)
        for e in entries:
            link, title = e["link"].replace("http://", "https://", 1), e["title"][:260]
            if not link.startswith("https://") or host(link) != host(tank["url"]) and not host(link).endswith("." + host(tank["url"])) or len(title) < 6 or LEFT_OUT.search(title):
                continue
            path, cats = urlparse(link).path, " | ".join(e["categories"])
            kind = feed["as"]
            if feed.get("fixed"):                                   # the list says what this feed holds, whatever its addresses look like
                pass
            elif kind == "post" and (PUB_PATH.search(path) or PUB_CATEGORY.search(cats)) and not POST_CATEGORY.search(cats):
                kind = "pub"
            elif kind == "pub" and POST_CATEGORY.search(cats) and not PUB_CATEGORY.search(cats):
                kind = "post"
            item = {"t": title, "u": link.split("?utm_")[0]}
            if e["when"]:
                item["d"] = e["when"].strftime("%Y-%m-%d")
            if kind == "pub":
                label = feed.get("c") or next((c for c in e["categories"] if PUB_CATEGORY.search(c)), "") or "Publication"
                pubs.append({**item, "c": label})
            else:
                posts.append(item)
        if len(pubs) + len(posts) == before or len(entries) < 5:
            break
    return pubs, posts, note or f"{pages} page{'s' if pages != 1 else ''}"


NDRI_KINDS = [("research-reports", "Research report"), ("policy-brief", "Policy brief"), ("special-report", "Special report"), ("annual-report", "Annual report"),
              ("books", "Book"), ("workshop-reports", "Workshop report"), ("factsheet", "Factsheet")]


def read_ndri(web, tank: dict, first: bool) -> tuple[list[dict], str]:
    """NDRI's publication pages: each lists titles that open a page of details, with the file beside them (its name carries the day it was posted)."""
    base, pubs, notes = tank["url"].rstrip("/"), [], []
    for slug, label in NDRI_KINDS:
        got = 0
        for page_no in range(1, (12 if first else 2) + 1):
            body, answer = web.get(f"{base}/publication/{slug}?page={page_no}")
            if body is None:
                notes.append(f"{slug}: {answer}")
                if UNREACHABLE.search(answer) or answer.startswith(("left alone", "HTTP 403", "HTTP 429")):
                    return pubs, "; ".join(notes)
                break
            page = body.decode("utf-8", "replace")
            links = list(re.finditer(r"""href\s*=\s*["'](https?://[^"']*?/publication/details/[^"'#?\s]+)["'][^>]*>(.*?)</a>""", page, re.S | re.I))
            titles: dict[str, str] = {}
            for m in links:
                text = clean(m.group(2))
                if len(text) > len(titles.get(m.group(1), "")):
                    titles[m.group(1)] = text
            fresh = 0
            for url, title in titles.items():
                at = page.find(url)
                later = min((x.start() for x in links if x.start() > at and x.group(1) != url), default=len(page))
                file = re.search(r"""https?://[^"'\s]*?/storage/publication/\d+-(\d{4}-\d{2}-\d{2})-\d+\.pdf""", page[at:later])
                if len(title) < 6:
                    title = url.rsplit("/", 1)[-1].replace("-", " ").capitalize()
                item = {"t": title[:260], "u": url.replace("http://", "https://", 1), "c": label}
                if file:
                    item["d"], item["f"] = file.group(1), file.group(0).replace("http://", "https://", 1)
                if not LEFT_OUT.search(title) and all(p["u"] != item["u"] for p in pubs):
                    pubs.append(item)
                    fresh += 1
            got += fresh
            if not fresh or f"page={page_no + 1}" not in page:
                break
        notes.append(f"{slug}: {got}")
    return pubs, "; ".join(notes)


SAWTEE_KINDS = [("trade-insight", "Trade Insight"), ("policy-brief", "Policy brief"), ("working-paper", "Working paper"), ("discussion-paper", "Discussion paper"),
                ("briefing-paper", "Briefing paper"), ("issue-paper", "Issue paper"), ("research-brief", "Research brief"), ("books", "Book"), ("others", "Other publication"),
                ("other-nepali-publications", "Publication in Nepali"), ("nepali-briefing-paper", "Briefing paper in Nepali"), ("nepali-policy-brief", "Policy brief in Nepali"),
                ("byapar-ra-bikash", "Byapar ra Bikash"), ("swachha-pratispardha", "Swachha Pratispardha")]
SAWTEE_ARTICLES = ["opinion-in-lead", "commentary", "blog"]


def page_data(body: bytes):
    """What a page built in the browser carries for its own drawing: the data in the page's first element (or in its data script)."""
    text = body.decode("utf-8", "replace")
    m = re.search(r"""data-page=(["'])(.*?)\1""", text, re.S)
    if m:
        try:
            return json.loads(html.unescape(m.group(2)))
        except ValueError:
            return None
    m = re.search(r"""<script[^>]*id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>""", text, re.S)
    if m:
        try:
            return json.loads(m.group(1))
        except ValueError:
            return None
    return None


def every_record(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from every_record(v)
    elif isinstance(node, list):
        for v in node:
            yield from every_record(v)


def read_sawtee(web, tank: dict, first: bool, trial: bool) -> tuple[list[dict], list[dict], str]:
    """SAWTEE's pages are drawn in the browser from data sent with the page; that data lists each publication with its file.
    A page also carries blocks that every page shows (the institute's latest activities, say), so a record is kept only where it
    belongs: under the category whose number most of that page's own records carry."""
    base, pubs, posts, notes, shown = tank["url"].rstrip("/"), [], [], [], 0
    found, stopped = [], False                                   # (slug, label, record) for every titled record of every page read
    for slug, label in SAWTEE_KINDS + [(a, None) for a in SAWTEE_ARTICLES]:
        seen_here = set()
        for page_no in range(1, (30 if first else 2) + 1):
            body, answer = web.get(f"{base}/category/{'publications/' if label else ''}{slug}{'?page=' + str(page_no) if page_no > 1 else ''}")
            if body is None:
                notes.append(f"{slug}: {answer}")
                stopped = bool(UNREACHABLE.search(answer) or answer.startswith(("left alone", "HTTP 403", "HTTP 429")))
                break
            data = page_data(body)
            if data is None:
                notes.append(f"{slug}: no data in the page ({body[:80]!r})")
                stopped = True
                break
            fresh = 0
            for record in every_record(data):
                title = record.get("title")
                if not isinstance(title, str) or len(clean(title)) < 6:
                    continue
                mark = (record.get("slug") if isinstance(record.get("slug"), str) else "", title, str(record.get("file") or ""))      # not its number: records of different kinds share numbers
                if mark in seen_here:
                    continue
                seen_here.add(mark)
                fresh += 1
                found.append((slug, label, record))
            if not fresh:
                break
        if stopped:
            break
    # Which category number is each page's own? The one most of its records carry and that is seldom seen on the other pages.
    per_slug, everywhere = {}, {}
    for slug, _, record in found:
        number = record.get("category_id")
        if number is not None:
            per_slug.setdefault(slug, {}).setdefault(number, 0)
            per_slug[slug][number] += 1
            everywhere[number] = everywhere.get(number, 0) + 1
    own_number = {}
    for slug, numbers in per_slug.items():                       # a block shown on every page gives each page the same count; a page's own number is commoner here than anywhere else
        lead = {n: c - max((other.get(n, 0) for name, other in per_slug.items() if name != slug), default=0) for n, c in numbers.items()}
        best = max(lead, key=lambda n: lead[n])
        own_number[slug] = best if lead[best] > 0 else None
    shown_on = {}                                                # where no page's own number can be told: a record several pages show is nobody's
    for slug, _, record in found:
        shown_on.setdefault((record.get("slug") if isinstance(record.get("slug"), str) else "", record["title"]), set()).add(slug)
    kept_marks, counts = set(), {}
    for slug, label, record in found:
        title = record["title"]
        flat = json.dumps(record, ensure_ascii=False)
        file = re.search(r'"((?:https?:)?[^"]*?\.pdf)"', flat)
        own = record.get("slug") if isinstance(record.get("slug"), str) else None
        if label and not file or not label and not (own and any(k in record for k in ("content", "excerpt", "published_at", "created_at"))):
            continue
        mark = file.group(1) if label else (own, title)
        if not label and own_number.get(slug) is not None:           # articles only: a publication is known by its file and is listed once, by that file
            if record.get("category_id") != own_number[slug]:
                continue                                         # shown on this page, but it belongs elsewhere (or nowhere that is read)
        elif not label and len(shown_on.get((own or "", title), ())) > 1:
            continue
        if (bool(label), mark) in kept_marks:
            continue
        kept_marks.add((bool(label), mark))
        if trial and shown < 6:
            shown += 1
            print(f"    SAWTEE {slug}: keys {sorted(record)[:30]} | title {title[:60]!r} | file {file.group(1)[:80] if file else None} | slug {own}")
        sub = record.get("subtitle") if isinstance(record.get("subtitle"), str) else ""
        sub = clean(sub)
        if not sub or sub.lower() in clean(title).lower():
            full = clean(title)
        elif re.match(r"(?:Trade Insight\s+)?Vol\b|.*\b(?:Series|Policy brief|Working paper|No\.)\s*\d", sub, re.I):      # a volume or a series number
            full = f"{clean(title)} ({sub})"
        else:
            full = clean(title) + (f" {sub}" if clean(title).endswith((":", "?", "!")) else f": {sub}")
        when = next((str(record[k])[:10] for k in ("published_at", "publish_date", "date", "created_at") if re.match(r"\d{4}-\d{2}-\d{2}", str(record.get(k) or ""))), "")
        item = {"t": full[:260]}
        if label:
            path = file.group(1).replace("\\/", "/")
            link = path if path.startswith("http") else base + "/" + path.lstrip("/") if "/" in path else f"{base}/publications/{path}"
            item.update({"u": link.replace(" ", "%20"), "f": link.replace(" ", "%20"), "c": label})
        else:
            item["u"] = f"{base}/category/{slug}/{own}"
        if when:
            item["d"] = when
        target = pubs if label else posts
        if not LEFT_OUT.search(full) and (label or is_article(full)) and all(x["u"] != item["u"] for x in target):
            target.append(item)
            counts[slug] = counts.get(slug, 0) + 1
    notes += [f"{slug}: {n}" for slug, n in counts.items()]
    if stopped:
        return pubs, posts, "; ".join(notes)
    # The day a publication carries is the day it was put on the site. Where many share one day the site was being filled
    # with its older work, and that day says nothing about when each was published: those are left without a date.
    days: dict[str, int] = {}
    for p in pubs:
        days[p.get("d", "")] = days.get(p.get("d", ""), 0) + 1
    for p in pubs:
        if p.get("d") and days[p["d"]] >= 5:
            del p["d"]
    return pubs, posts, "; ".join(notes)


def read_library(web, tank: dict) -> tuple[list[dict], str]:
    """A library that answers a search with records in JSON (ICIMOD's HimalDoc): its records with Nepal in the title."""
    url = tank["library"].rstrip("/") + "/api/records?" + urlencode({"q": "Nepal", "sort": "newest", "size": 100})
    body, answer = web.get(url)
    if body is None:
        return [], f"{url} -> {answer}"
    try:
        hits = json.loads(body.decode("utf-8", "replace"))["hits"]["hits"]
    except (ValueError, KeyError, TypeError):
        return [], f"{url} -> not a list of records ({body[:60]!r})"
    pubs = []
    for h in hits:
        meta = h.get("metadata") or {}
        title = clean(meta.get("title"))
        if "nepal" not in title.lower():
            continue
        link = (h.get("links") or {}).get("self_html") or f"{tank['library'].rstrip('/')}/records/{h.get('id')}"
        kind = ((meta.get("resource_type") or {}).get("title") or {})
        item = {"t": title[:260], "u": link, "c": clean(kind.get("en") if isinstance(kind, dict) else kind) or "Publication"}
        when = str(meta.get("publication_date") or "")
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", when):
            item["d"] = when
        elif re.fullmatch(r"\d{4}(-\d{2})?", when):
            item["d"] = (when + "-01-01")[:10] if len(when) == 4 else when + "-01"
        pubs.append(item)
    return pubs, f"{len(hits)} records read, {len(pubs)} with Nepal in the title"


def collect(web) -> list[tuple[dict, list[dict]]]:
    """Reads every institute, saves the publications, and returns the articles as (source for the Blogs page, articles)."""
    tanks = json.loads((ROOT / "thinktanks.json").read_text(encoding="utf-8"))["items"]
    old = {"items": [], "state": {}}
    if STORE.exists():
        try:
            old = {**old, **json.loads(STORE.read_text(encoding="utf-8"))}
        except (ValueError, OSError):
            pass
    known = {i["u"]: i for i in old["items"]}
    if SEED.exists():
        try:
            for i in json.loads(SEED.read_text(encoding="utf-8"))["items"]:
                known.setdefault(i["u"], i)
        except (ValueError, OSError, KeyError):
            print("  The list added by hand could not be read.")
    state, articles = dict(old["state"]), []
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for tank in tanks:
        if tank.get("titles") is False and not tank.get("feeds"):
            continue
        short, pubs, posts, down, order = tank.get("short") or tank["name"], [], [], False, []
        try:
            for feed in tank.get("feeds", []):
                if down:
                    break
                depth = feed.get("pages", BACK_PAGES)
                first = not state.get(feed["u"], {}).get("last_ok") or state[feed["u"]].get("back", 0) < depth      # never read, or not yet as far back as asked
                got_pubs, got_posts, note = read_feed(web, tank, feed, first)
                print(f"  {short}: {feed['u']} [{feed['as']}] -> {len(got_pubs)} publications, {len(got_posts)} articles ({note})")
                if got_pubs or got_posts:
                    state[feed["u"]] = {"last_ok": now, "back": depth if first else state[feed["u"]].get("back", depth)}
                down = bool(UNREACHABLE.search(note)) or note.startswith("left alone")
                pubs += got_pubs
                posts += got_posts
                order += [("pub", p) for p in got_pubs] + [("post", p) for p in got_posts]
            if tank.get("listing") == "ndri":
                got, note = read_ndri(web, tank, not state.get("listing:" + tank["key"], {}).get("last_ok"))
                print(f"  {short}: publication pages -> {len(got)} publications ({note})")
                if got:
                    state["listing:" + tank["key"]] = {"last_ok": now}
                pubs += got
                order += [("pub", p) for p in got]
            if tank.get("listing") == "sawtee":
                trial = bool(tank.get("trial"))
                got, got_posts, note = read_sawtee(web, tank, trial or not state.get("listing:" + tank["key"], {}).get("last_ok"), trial)
                print(f"  {short}: its pages -> {len(got)} publications, {len(got_posts)} articles ({note}){' [trial: shown, not kept]' if trial else ''}")
                if trial:
                    for sample in (got[:12] + got_posts[:6]):
                        print(f"    SAWTEE sample: {sample}")
                else:
                    if got or got_posts:
                        state["listing:" + tank["key"]] = {"last_ok": now}
                    pubs += got
                    posts += got_posts
                    order += [("pub", p) for p in got] + [("post", p) for p in got_posts]
            if tank.get("library"):
                got, note = read_library(web, tank)
                print(f"  {short}: {tank['library']} -> {len(got)} publications ({note})")
                pubs += got
                order += [("pub", p) for p in got]
        except Exception as exc:                                   # one institute never stops the rest
            print(f"  {short}: {type(exc).__name__}: {exc}")
        # The first feed that lists a piece says what it is: the feeds are read in the order of the list.
        claimed: dict[str, str] = {}
        for kind, piece in order:
            claimed.setdefault(piece["u"], kind)
        seen = set()
        for p in pubs:
            if p["u"] in seen or claimed.get(p["u"]) != "pub":
                continue
            seen.add(p["u"])
            held = known.get(p["u"], {})
            known[p["u"]] = {**held, **p, "a": tank["key"], **({"d": held["d"]} if held.get("d") and not p.get("d") else {})}
        for url, kind in claimed.items():                          # an article once taken for a publication leaves the publications
            if kind == "post":
                known.pop(url, None)
        posts = [p for n, p in enumerate(posts) if claimed.get(p["u"]) == "post" and all(q["u"] != p["u"] for q in posts[:n])]
        if posts:
            posts = [p for p in posts if is_article(p["t"])]
            articles.append(({"key": "tt:" + tank["key"], "name": short, "home": tank["url"], "lang": "en", "kind": "blog", "org": True}, posts))
    names = {t["key"]: {"short": t.get("short") or t["name"], "name": t["name"], "url": t["url"]} for t in tanks}
    items = sorted((i for i in known.values() if i.get("a") in names), key=lambda i: (i.get("d", ""), i["t"]), reverse=True)
    payload = {"note": "Publications of Nepal's think tanks, read from their own sites: t title, u page, d day published or posted, c kind, f file, a institute (see institutes).",
               "institutes": {k: v for k, v in names.items() if any(i["a"] == k for i in items)}, "items": items, "state": state}
    if json.dumps(payload["items"], ensure_ascii=False, sort_keys=True) != json.dumps(old["items"], ensure_ascii=False, sort_keys=True) or not STORE.exists() \
            or {k: v.get("back") for k, v in state.items()} != {k: v.get("back") for k, v in old["state"].items()}:
        payload["built_utc"] = now
        STORE.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"OK {STORE}: {len(items)} publications of {len(payload['institutes'])} institutes; {len(items) - len(old['items'])} more than before.")
    else:
        print(f"Think-tank publications: nothing new, {len(items)} held.")
    return articles
