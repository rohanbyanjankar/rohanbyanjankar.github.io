#!/usr/bin/env python3
"""Latest titles for the Observatory's "Think tanks" and "Commentary" pages: what the institutes published, and
blog posts and opinion pieces on Nepal's economy.

What is kept: the title, its link and its date, from the feed each site publishes for readers (RSS or Atom).
Nothing else is copied: no text, no summary, no picture. Every title on the page opens the piece at its publisher.

The institutes come from data/research/thinktanks.json; the blogs and the news outlets whose opinion pages are
read come from data/research/outlets.json. Both lists are kept by hand. For each institute the script also notes
the title of its home page, so that an address can be checked against the name it is listed under.

Commentary is titles only, each with the link to its source: no author names are collected or shown. A piece
from a news outlet counts when it sits in the outlet's opinion feed, or when its address or its category marks
it as opinion, a column or a blog, and when it is about the economy.

It is as polite as the news collector it borrows from (scripts/collect_news.py): robots.txt is honoured, a site
that refuses is left alone until the next run, and the feed found for a site is remembered.

Output: data/research/latest.json (institutes) and data/research/commentary.json (blog posts and opinion pieces,
kept for a year and added to at each run)

Usage:  python scripts/collect_research.py
"""
from __future__ import annotations

import html
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

sys.path.insert(0, str(Path(__file__).parent))
from collect_news import Web, announced_feeds, is_economic, parse_feed, written_in  # noqa: E402
import collect_thinktanks  # noqa: E402

ROOT = Path("data/research")
OUT = ROOT / "latest.json"
COMMENTARY = ROOT / "commentary.json"
KEPT_DAYS, KEPT_MOST = 365, 2000   # how long an opinion title stays (a blog post: three years), and how many at most
KEEP = 12                       # titles kept for each site
# Not publications: vacancies and calls, and the gambling spam that turns up in the feed of a site that was broken into.
LEFT_OUT = re.compile(r"call for (?:applications?|proposals?|papers?|expression)|vacanc|job opening|we are hiring|\bintern(?:ship)?s?\b|fellowship program|\btender\b|"
                      r"request for proposal|terms of reference|expression of interest|casino|betting|promo[- ]?code|poker|sportsbook|jackpot", re.I)
UNREACHABLE = re.compile(r"Timeout|ConnectionError|SSLError")    # the site does not answer: it is not asked again in this run
# What marks a piece as opinion in a general feed: a part of its address, or one of its categories.
OPINION_PATH = re.compile(r"/(?:opinions?|columns?|op-?eds?|blogs?|bichar|vichar|bichar-blog|views?|commentary|perspectives?|viewpoints?)(?:/|$)", re.I)
OPINION_CATEGORY = re.compile(r"opinion|column|op-?ed|\bblog|commentary|perspective|viewpoint|विचार|बिचार|ब्लग|दृष्टिकोण|स्तम्भ", re.I)
NOT_OPINION = re.compile(r"editorial|सम्पादकीय|letters? to|interview|अन्तर्वार्ता", re.I)
GUESSES = ("feed/", "rss.xml", "feed.xml", "atom.xml", "index.xml", "rss/", "feeds/posts/default?alt=rss")


def sources() -> list[dict]:
    found = []
    for item in json.loads((ROOT / "thinktanks.json").read_text(encoding="utf-8"))["items"]:
        if item.get("titles") is False:                           # listed, but its feed is not shown (set by hand in the list)
            continue
        found.append({"key": "tt:" + item["key"], "name": item.get("short") or item["name"], "home": item["url"],
                      "also": [item["publications"]] if item.get("publications") else []})
    return found


def base_domain(url: str) -> str:
    host = urlparse(url).netloc.split(":")[0].lower()
    return host[4:] if host.startswith("www.") else host


def same_site(link: str, homes: list[str]) -> bool:
    host = base_domain(link)
    return any(host == d or host.endswith("." + d) or d.endswith("." + host) for d in (base_domain(h) for h in homes))


def page_title(body: bytes | None) -> str:
    if not body:
        return ""
    hit = re.search(rb"<title[^>]*>(.*?)</title>", body[:200_000], re.I | re.S)
    if not hit:
        return ""
    return re.sub(r"\s+", " ", html.unescape(hit.group(1).decode("utf-8", "replace"))).strip()[:160]


def read(web: Web, source: dict, remembered: dict) -> dict:
    state = {k: remembered.get(k) for k in ("feed", "page_title", "last_ok", "items") if remembered.get(k)}
    homes = [source["home"]] + source["also"]
    tried, entries, used = [], None, None
    home_body = None
    if not (state.get("feed") and state.get("page_title")) and not source.get("feed_first"):        # the home page is read until its title and a feed are known
        home_body, home_note = web.get(source["home"])
        tried.append(f"{source['home']} -> {home_note}")
        if home_body:
            state["page_title"] = page_title(home_body)
    candidates = ([state["feed"]] if state.get("feed") else []) + [u for u in announced_feeds(home_body or b"", source["home"])[:3]]
    guesses = GUESSES[::-1] if "blogspot." in source["home"] else GUESSES   # Blogger keeps its feed at feeds/posts/default
    candidates += [urljoin(source["home"], g) for g in guesses]
    if source.get("feed_first"):                                    # a blog: its feed is asked for before anything else
        blogger, plain = urljoin(source["home"], "feeds/posts/default?alt=rss"), urljoin(source["home"], "feed/")
        first = [blogger, plain] if "blogspot." in source["home"] else [plain, blogger]      # Blogger also serves blogs on their own domain
        candidates = ([state["feed"]] if state.get("feed") else []) + first + [urljoin(source["home"], "rss.xml")]
        if source.get("feed"):                                      # the feed address is given in the list: nothing else is asked for
            candidates = [source["feed"]]
    seen = set()
    for url in candidates:
        if url in seen or not same_site(url, homes):
            continue
        seen.add(url)
        body, note = web.get(url)
        parsed = parse_feed(body) if body else None
        tried.append(f"{url} -> {note if body is None else ('feed, ' + str(len(parsed)) + ' entries' if parsed is not None else 'not a feed')}")
        if parsed:
            entries, used = parsed, url
            break
        if note.startswith("left alone") or len(seen) >= 5 or UNREACHABLE.search(note):
            break
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if entries is None:
        state["status"] = "no feed read"
        state["note"] = "; ".join(tried)[-500:]
        print(f"  {source['name']}: no feed read. " + " | ".join(tried))
        return state
    items = []
    for e in entries:
        link, title = e["link"], e["title"][:240]
        if not link.startswith(("https://", "http://")) or not same_site(link, homes) or len(title) < 6 or LEFT_OUT.search(title):
            continue
        if source.get("skip") and any(c.lower() in source["skip"] for c in e["categories"]):      # labels of posts that are not about the economy
            continue
        if source.get("only") and not any(word in c.lower() for c in e["categories"] for word in source["only"]):   # only posts under these labels
            continue
        item = {"t": title, "u": link}
        if e["when"]:
            item["d"] = e["when"].strftime("%Y-%m-%d")
        items.append(item)
    items.sort(key=lambda x: x.get("d", ""), reverse=True)
    if source.get("only"):
        print(f"    labels in {source['name']}'s feed: {sorted({c for e in entries for c in e['categories']})[:40]}")
    state.update({"feed": used, "status": "ok", "last_ok": now, "items": items[:source.get("keep", KEEP)]})
    state.pop("note", None)
    print(f"  {source['name']}: {len(items)} titles in {used}; home page says: {state.get('page_title', '')!r}")
    return state


def commentary_sources() -> list[dict]:
    listed = json.loads((ROOT / "outlets.json").read_text(encoding="utf-8"))
    return listed["blogs"] + listed["outlets"]


def read_blog(web: Web, source: dict, remembered: dict) -> tuple[list[dict], dict]:
    state = read(web, {"key": source["key"], "name": source["name"], "home": source["home"], "also": [], "feed_first": True, "keep": source.get("keep", 40),
                       "feed": source.get("feed"), "skip": [c.lower() for c in source.get("skip_labels", [])], "only": [c.lower() for c in source.get("only_labels", [])]},
                 {k: remembered.get(k) for k in ("feed", "last_ok") if remembered.get(k)})
    items = state.pop("items", []) if state.get("status") == "ok" else []
    state.pop("page_title", None)
    return items, state


def read_outlet(web: Web, source: dict, remembered: dict) -> tuple[list[dict], dict]:
    """Opinion pieces on the economy from one news outlet: its opinion feed if it has one, else its general feed."""
    state = {k: remembered.get(k) for k in ("feed", "feed_is", "last_ok") if remembered.get(k)}
    plan = [(u, "opinion") for u in source.get("opinion_feeds", [])] + [(u, "general") for u in source.get("general_feeds", [])]
    if state.get("feed") and not any(u == state["feed"] for u, _ in plan):      # an address taken off the list by hand is forgotten
        state.pop("feed"); state.pop("feed_is", None)
    if state.get("feed"):
        plan = [(state["feed"], state.get("feed_is", "general"))] + [p for p in plan if p[0] != state["feed"]]
    tried, found = [], []
    for url, sort in plan:
        body, note = web.get(url)
        parsed = parse_feed(body) if body else None
        tried.append(f"{url} -> {note if body is None else ('feed, ' + str(len(parsed)) + ' entries' if parsed is not None else 'not a feed')}")
        if parsed:
            if url in source.get("trusted", []):
                sort = "opinion"
            marked = sum(1 for e in parsed if OPINION_PATH.search(urlparse(e["link"]).path) or OPINION_CATEGORY.search(" | ".join(e["categories"])))
            if sort == "opinion" and marked * 2 < len(parsed) and url not in source.get("trusted", []):
                # Nothing in the feed says that it is the opinion section: it is read as a general feed, and a few of its
                # titles go to the log so that a person can decide whether to list the address under "trusted".
                sort = "general"
                print(f"    unmarked: {url} | " + " || ".join(f"{e['title'][:60]} [{urlparse(e['link']).path[:40]}] {e['categories'][:3]}" for e in parsed[:4]))
            kept = []
            for e in parsed:
                link, title = e["link"], e["title"][:240]
                if not link.startswith(("https://", "http://")) or not same_site(link, [source["home"]]) or len(title) < 8 or LEFT_OUT.search(title):
                    continue
                path, cats = urlparse(link).path, " | ".join(e["categories"])
                if NOT_OPINION.search(path) or NOT_OPINION.search(cats):
                    continue
                if sort == "general" and not (OPINION_PATH.search(path) or OPINION_CATEGORY.search(cats)):
                    continue
                if not is_economic(e):
                    continue
                item = {"t": title, "u": link}
                if e["when"]:
                    item["d"] = e["when"].strftime("%Y-%m-%d")
                kept.append(item)
            tried[-1] += f", {marked} marked as opinion, {len(kept)} kept"
            if sort == "general" and not marked:
                seen = sorted({c for e in parsed for c in e["categories"]})[:12]
                print(f"    no mark in {url}: categories {seen}; first paths {[urlparse(e['link']).path[:30] for e in parsed[:3]]}")
            if sort == "opinion" or kept or not found:
                found.append((url, sort, kept, len(parsed)))
            if sort == "opinion" or url == state.get("feed"):        # an opinion feed that answers, or the feed used last time, is the one to use
                break
        if UNREACHABLE.search(note) or note.startswith("left alone"):
            break
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"  {source['name']}: " + " | ".join(tried))
    if not found:
        state["status"] = "no feed read"
        state["note"] = "; ".join(tried)[-400:]
        return [], state
    url, sort, kept, _ = max(found, key=lambda f: (f[1] == "opinion", len(f[2])))
    state.update({"feed": url, "feed_is": sort, "status": "ok", "last_ok": now})
    state.pop("note", None)
    return kept, state


def collect_commentary(web: Web, given: list[tuple[dict, list[dict]]] = ()) -> None:
    """Blog posts and opinion pieces. `given` brings the articles of the think tanks, already read: (source, articles)."""
    handed = {source["key"]: articles for source, articles in given}
    old = {"items": [], "state": {}}
    if COMMENTARY.exists():
        try:
            old = {**old, **json.loads(COMMENTARY.read_text(encoding="utf-8"))}
        except (ValueError, OSError):
            pass
    today = datetime.now(timezone.utc) + timedelta(hours=5, minutes=45)     # the day in Nepal
    stamp, cut = today.strftime("%Y-%m-%d"), (today - timedelta(days=KEPT_DAYS)).strftime("%Y-%m-%d")
    blog_cut = (today - timedelta(days=3 * 365)).strftime("%Y-%m-%d")      # a blog is written less often: its posts stay three years
    blogs = {s["key"] for s in commentary_sources() if s["kind"] == "blog"} | set(handed)
    fresh_only = {s["key"] for s in commentary_sources() if s.get("only_labels")}      # kept from the feed as it is now, by the labels
    known = {i["u"]: i for i in old["items"] if i["s"] not in fresh_only}
    state, listed = {}, commentary_sources() + [source for source, _ in given]
    for source in listed:
        try:
            if source["key"] in handed:
                items, state[source["key"]] = handed[source["key"]], {"status": "ok"}
            else:
                reader = read_blog if source["kind"] == "blog" else read_outlet
                items, state[source["key"]] = reader(web, source, old["state"].get(source["key"], {}))
        except Exception as exc:                                   # one site never stops the rest
            print(f"  {source['name']}: {type(exc).__name__}: {exc}")
            items, state[source["key"]] = [], {**old["state"].get(source["key"], {}), "status": "error"}
        if not items and source["key"] in fresh_only:              # its feed did not answer: what was held for it stays
            known.update({i["u"]: i for i in old["items"] if i["s"] == source["key"]})
        for i in items:
            link = i["u"].replace("http://", "https://", 1)
            if link in known:
                continue
            day = i.get("d") or stamp                               # a feed without dates: the day the title was first seen
            if day > (today + timedelta(days=2)).strftime("%Y-%m-%d"):
                day = stamp
            known[link] = {"t": i["t"], "u": link, "d": day, "s": source["key"], "l": written_in(i["t"])}
    # An institute whose site did not answer in this run brings no articles; the titles already held for it stay.
    configured = {"tt:" + t["key"] for t in json.loads((collect_thinktanks.ROOT / "thinktanks.json").read_text(encoding="utf-8"))["items"]}
    for held in old.get("sources") or []:
        if held["key"].startswith("tt:") and held["key"] not in handed and held["key"] in configured:
            listed.append({"key": held["key"], "name": held["name"], "home": held["url"], "kind": held["kind"], "lang": held.get("lang", ""), **({"org": 1} if held.get("org") else {})})
            blogs.add(held["key"])
            state[held["key"]] = {**old["state"].get(held["key"], {}), "status": "not read in this run"}
    keys = {s["key"] for s in listed}
    # An institute's diary is not an article (a panel, a workshop held, a notice), and one piece is listed once.
    handed_links = {i["u"].replace("http://", "https://", 1) for articles in handed.values() for i in articles}
    once = {}
    for link, i in sorted(known.items(), key=lambda kv: (kv[0] not in handed_links, kv[0])):
        if i["s"].startswith("tt:"):
            if not collect_thinktanks.is_article(i["t"]):
                continue
            same = (i["s"], re.sub(r"\W+", "", i["t"].lower()))
            if same in once:
                continue
            once[same] = link
        once.setdefault(("", link), link)
    known = {link: known[link] for link in set(once.values())}
    items = sorted((i for i in known.values() if i["d"] >= (blog_cut if i["s"] in blogs else cut) and i["s"] in keys), key=lambda i: (i["d"], i["u"]), reverse=True)[:KEPT_MOST]
    have = {i["s"] for i in items}
    shown = [{"key": s["key"], "name": s["name"], "url": s["home"], "kind": s["kind"], "lang": s["lang"], **({"org": 1} if s.get("org") else {})} for s in listed if s["key"] in have]
    payload = {"note": "Blog posts and opinion pieces on Nepal's economy: t title, u link to the source, d day published (or first seen), s source, l language of the title. No text and no author names are kept.",
               "sources": shown, "items": items, "state": state}
    fresh = json.dumps({k: payload[k] for k in ("sources", "items")}, ensure_ascii=False, sort_keys=True)
    if fresh == json.dumps({k: old.get(k) for k in ("sources", "items")}, ensure_ascii=False, sort_keys=True) and COMMENTARY.exists():
        print(f"Commentary: nothing new, {len(items)} titles from {len(shown)} sources.")
        return
    payload["built_utc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    COMMENTARY.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"OK {COMMENTARY}: {len(items)} titles from {len(shown)} of {len(listed)} sources.")


def main() -> int:
    web = Web()
    articles = []
    try:
        articles = collect_thinktanks.collect(web)                 # publications to their own file; the institutes' articles come back
    except Exception as exc:
        print(f"Think tanks: {type(exc).__name__}: {exc}")
    try:
        collect_commentary(web, articles)
    except Exception as exc:
        print(f"Commentary: {type(exc).__name__}: {exc}")
    old = {}
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text(encoding="utf-8")).get("sources", {})
        except (ValueError, OSError):
            old = {}
    result = {}
    for source in sources():
        try:
            result[source["key"]] = read(web, source, old.get(source["key"], {}))
        except Exception as exc:                                   # one site never stops the rest
            print(f"  {source['name']}: {type(exc).__name__}: {exc}")
            result[source["key"]] = {**old.get(source["key"], {}), "status": "error"}
    ok = sum(1 for s in result.values() if s.get("status") == "ok")
    payload = {"sources": result}
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    before = json.dumps({"sources": old}, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    strip = lambda s: re.sub(r'"last_ok":"[^"]*",?', "", s)       # a run that found nothing new leaves the file as it is
    if strip(text) == strip(before):
        print(f"Nothing new: {ok} of {len(result)} sites answered.")
        return 0
    payload["built_utc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    print(f"OK {OUT}: {ok} of {len(result)} sites answered.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
