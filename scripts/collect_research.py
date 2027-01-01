#!/usr/bin/env python3
"""Latest titles from the think tanks and blogs listed on the Observatory's "Think tanks" and "Commentary" pages.

What is kept: the title, its link and its date, from the feed each site publishes for readers (RSS or Atom).
Nothing else is copied: no text, no summary, no picture. Every title on the page opens the piece at its publisher.

The sites come from data/research/thinktanks.json and data/research/writers.json, which are kept by hand. For
each one the script also notes the title of its home page, so that an address can be checked against the name
it is listed under.

It is as polite as the news collector it borrows from (scripts/collect_news.py): robots.txt is honoured, a site
that refuses is left alone until the next run, and the feed found for a site is remembered.

Output: data/research/latest.json

Usage:  python scripts/collect_research.py
"""
from __future__ import annotations

import html
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

sys.path.insert(0, str(Path(__file__).parent))
from collect_news import Web, announced_feeds, parse_feed  # noqa: E402

ROOT = Path("data/research")
OUT = ROOT / "latest.json"
KEEP = 12                       # titles kept for each site
# Not publications: vacancies and calls, and the gambling spam that turns up in the feed of a site that was broken into.
LEFT_OUT = re.compile(r"call for (?:applications?|proposals?|papers?|expression)|vacanc|job opening|we are hiring|\bintern(?:ship)?s?\b|fellowship program|\btender\b|"
                      r"request for proposal|terms of reference|expression of interest|casino|betting|promo[- ]?code|poker|sportsbook|jackpot", re.I)
GUESSES = ("feed/", "rss.xml", "feed.xml", "atom.xml", "index.xml", "rss/", "feeds/posts/default?alt=rss")


def sources() -> list[dict]:
    found = []
    for item in json.loads((ROOT / "thinktanks.json").read_text(encoding="utf-8"))["items"]:
        if item.get("titles") is False:                           # listed, but its feed is not shown (set by hand in the list)
            continue
        found.append({"key": "tt:" + item["key"], "name": item.get("short") or item["name"], "home": item["url"],
                      "also": [item["publications"]] if item.get("publications") else []})
    for group in json.loads((ROOT / "writers.json").read_text(encoding="utf-8"))["groups"]:
        for person in group["people"]:
            if person.get("feed") and person.get("url"):
                found.append({"key": "blog:" + re.sub(r"[^a-z0-9]+", "-", person["name"].lower()).strip("-"), "name": person["name"], "home": person["url"], "also": []})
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
    if not (state.get("feed") and state.get("page_title")):        # the home page is read until its title and a feed are known
        home_body, home_note = web.get(source["home"])
        tried.append(f"{source['home']} -> {home_note}")
        if home_body:
            state["page_title"] = page_title(home_body)
    candidates = ([state["feed"]] if state.get("feed") else []) + [u for u in announced_feeds(home_body or b"", source["home"])[:3]]
    guesses = GUESSES[::-1] if "blogspot." in source["home"] else GUESSES   # Blogger keeps its feed at feeds/posts/default
    candidates += [urljoin(source["home"], g) for g in guesses]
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
        if note.startswith("left alone") or len(seen) >= 5:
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
        item = {"t": title, "u": link}
        if e["when"]:
            item["d"] = e["when"].strftime("%Y-%m-%d")
        items.append(item)
    items.sort(key=lambda x: x.get("d", ""), reverse=True)
    state.update({"feed": used, "status": "ok", "last_ok": now, "items": items[:KEEP]})
    state.pop("note", None)
    print(f"  {source['name']}: {len(items)} titles in {used}; home page says: {state.get('page_title', '')!r}")
    return state


def main() -> int:
    old = {}
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text(encoding="utf-8")).get("sources", {})
        except (ValueError, OSError):
            old = {}
    web, result = Web(), {}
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
