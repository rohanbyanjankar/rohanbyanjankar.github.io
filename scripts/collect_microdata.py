#!/usr/bin/env python3
"""The list of microdata on Nepal for the Observatory's "Microdata" page, read from the catalogues that hold it.

Survey and census microdata is described in public catalogues: the National Statistics Office's own, the World
Bank's Microdata Library, the catalogue of the International Household Survey Network, and those of FAO, the
ILO and UNHCR. They run the same catalogue software, which answers a search with a list in JSON. This script
asks each one for its studies on Nepal and writes one list: title, years, who produced it, how the data can be
had, and the link to the entry. A study that several catalogues list is kept once, with the other entries as
further links. Nothing but the catalogue's own description of each study is kept; no data is downloaded.

A catalogue that does not answer keeps what it gave last time. robots.txt is honoured as in the other collectors.

Output: data/research/microdata_catalog.json

Usage:  python scripts/collect_microdata.py
"""
from __future__ import annotations

import html
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).parent))
from collect_news import Web  # noqa: E402

OUT = Path("data/research/microdata_catalog.json")
PAGE = 100                      # studies asked for at a time (the catalogues give no more than this)
MOST = 6000                     # studies read from one catalogue at most
SEED = Path("data/research/microdata.json")      # the short list kept by hand: NSO's entries stand in until its catalogue answers

# In the order of preference when several list the same study: the holder in Nepal first.
CATALOGS = [
    {"key": "nso", "name": "National Statistics Office, Nepal: Microdata Catalog", "short": "NSO Nepal",
     "base": "https://microdata.nsonepal.gov.np/index.php", "ask": [{}], "all": True},
    {"key": "wb", "name": "World Bank Microdata Library", "short": "World Bank",
     "base": "https://microdata.worldbank.org/index.php", "ask": [{"country": "NPL"}, {"country": "Nepal"}]},
    {"key": "fao", "name": "FAO Food and Agriculture Microdata Catalogue", "short": "FAO",
     "base": "https://microdata.fao.org/index.php", "ask": [{"country": "NPL"}, {"country": "Nepal"}]},
    {"key": "unhcr", "name": "UNHCR Microdata Library", "short": "UNHCR",
     "base": "https://microdata.unhcr.org/index.php", "ask": [{"country": "NPL"}, {"country": "Nepal"}]},
    {"key": "ihsn", "name": "IHSN Survey Catalog", "short": "IHSN",
     "base": "https://catalog.ihsn.org/index.php", "ask": [{"country": "NPL"}, {"country": "Nepal"}]},
]
# How the catalogue software names the ways a study's data can be had.
ACCESS = {"open": "open", "direct": "direct", "public": "public", "licensed": "licensed", "data_enclave": "enclave", "enclave": "enclave",
          "remote": "remote", "data_na": "none", "na": "none"}


def clean(text) -> str:
    return re.sub(r"\s+", " ", html.unescape(str(text or ""))).strip()


def year(value) -> int | None:
    try:
        y = int(str(value)[:4])
    except (TypeError, ValueError):
        return None
    return y if 1900 <= y <= 2100 else None


def about_nepal(row: dict) -> bool:
    return "nepal" in clean(row.get("nation")).lower() or "nepal" in clean(row.get("title")).lower() or str(row.get("idno", "")).upper().startswith("NPL")


def read_catalog(web: Web, cat: dict) -> tuple[list[dict] | None, str]:
    """(studies, note). None when the catalogue did not answer with a list."""
    notes = []
    for ask in cat["ask"]:
        rows, page, found = [], 1, None
        while len(rows) < MOST:
            url = f"{cat['base']}/api/catalog/search?" + urlencode({**ask, "ps": PAGE, "page": page, "format": "json"})
            body, note = web.get(url)
            if body is None:
                notes.append(f"{url} -> {note}")
                break
            try:
                answer = json.loads(body.decode("utf-8", "replace"))
            except ValueError:
                notes.append(f"{url} -> not JSON ({body[:60]!r})")
                break
            result = answer.get("result") if isinstance(answer, dict) else None
            batch = (result or {}).get("rows") if isinstance(result, dict) else None
            if not isinstance(batch, list):
                notes.append(f"{url} -> no list of studies (keys {sorted(answer)[:8] if isinstance(answer, dict) else type(answer).__name__})")
                break
            if page == 1:
                found = (result or {}).get("found")
                print(f"    {cat['short']}: {found} found for {urlencode(ask) or 'all'}")
            rows += [r for r in batch if isinstance(r, dict)]
            if not batch or (found is not None and len(rows) >= int(found)) or (found is None and len(batch) < PAGE):
                break
            page += 1
        # A catalogue asked for one country answers with that country's studies, those of many countries included
        # (their list of countries is cut short, so Nepal's name may not show). Only an answer too large to be a
        # country's own is sifted by name.
        sifted = not cat.get("all") and not (ask.get("country") and found is not None and int(found) <= 1500)
        kept = [r for r in rows if not sifted or about_nepal(r)]
        if kept:
            notes.append(f"{urlencode(ask) or 'all'}: {len(rows)} read, {len(kept)} on Nepal")
            return [study(cat, r) for r in kept], "; ".join(notes)
        if rows:
            notes.append(f"{urlencode(ask) or 'all'}: {len(rows)} read, none on Nepal")
    return None, "; ".join(notes)[-500:]


def study(cat: dict, row: dict) -> dict:
    number = row.get("id")
    link = clean(row.get("url")) or f"{cat['base']}/catalog/{number}"
    if link.startswith("http://"):
        link = "https://" + link[7:]
    access = ACCESS.get(clean(row.get("form_model") or row.get("data_access_type") or row.get("model")).lower(), "")
    item = {"t": clean(row.get("title"))[:260], "c": cat["key"], "u": link, "id": clean(row.get("idno"))[:80]}
    y0, y1 = year(row.get("year_start")), year(row.get("year_end"))
    if y0:
        item["y0"] = y0
    if y1 and y1 != y0:
        item["y1"] = y1
    producer = clean(row.get("authoring_entity"))[:200]
    if producer:
        item["p"] = producer
    if access:
        item["a"] = access
    if not cat.get("all") and clean(row.get("nation")).lower() != "nepal":
        item["g"] = 1                                               # a study of several countries, Nepal among them
    return item


def seed_nso() -> list[dict]:
    """NSO's studies from the list kept by hand, used while NSO's own catalogue has never been read."""
    try:
        listed = json.loads(SEED.read_text(encoding="utf-8"))["items"]
    except (OSError, ValueError, KeyError):
        return []
    found = []
    for m in listed:
        if m.get("producer") != "National Statistics Office" or "/catalog" not in m.get("url", ""):
            continue
        years = re.findall(r"(?:19|20)\d\d", m.get("years", ""))
        item = {"t": m["title"], "c": "nso", "u": m["url"], "id": "", "p": "National Statistics Office", "a": "none" if m.get("access", "").startswith("Not offered") else "licensed"}
        if years:
            item["y0"] = int(min(years))
        found.append(item)
    return found


def same_key(item: dict) -> str:
    """Two catalogue entries are the same study when the title and the first year agree (the reference numbers differ between catalogues)."""
    title = re.sub(r"[^a-z0-9]+", " ", item["t"].lower())
    title = re.sub(r"\b(nepal|the|of|and|survey|round|wave)\b", " ", title)
    return f"{' '.join(title.split())}|{item.get('y0', '')}"


def main() -> int:
    old = {"items": [], "state": {}}
    if OUT.exists():
        try:
            old = {**old, **json.loads(OUT.read_text(encoding="utf-8"))}
        except (ValueError, OSError):
            pass
    before = {}
    for i in old["items"]:
        for entry in [i] + [{**i, "c": a["c"], "u": a["u"]} for a in i.get("also", [])]:
            before.setdefault(entry["c"], []).append({k: v for k, v in entry.items() if k != "also"})
    web, state, read = Web(), {}, {}
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for cat in CATALOGS:
        try:
            studies, note = read_catalog(web, cat)
        except Exception as exc:                                   # one catalogue never stops the rest
            studies, note = None, f"{type(exc).__name__}: {exc}"
        if studies is None:
            read[cat["key"]] = before.get(cat["key"], []) or (seed_nso() if cat["key"] == "nso" else [])
            state[cat["key"]] = {**old["state"].get(cat["key"], {}), "status": "not read", "note": note}
            print(f"  {cat['short']}: not read; {len(read[cat['key']])} kept from before. {note}")
        else:
            read[cat["key"]] = studies
            state[cat["key"]] = {"status": "ok", "last_ok": now, "count": len(studies)}
            print(f"  {cat['short']}: {len(studies)} studies. {note}")
    merged: dict[str, dict] = {}
    for cat in CATALOGS:
        for item in read[cat["key"]]:
            if not item.get("t"):
                continue
            key = same_key(item)
            if key in merged:
                first = merged[key]
                if first["c"] != item["c"] and all(a["c"] != item["c"] for a in first.get("also", [])):
                    first.setdefault("also", []).append({"c": item["c"], "u": item["u"]})
                elif first["c"] == item["c"] and first["u"] != item["u"]:
                    merged[key + "|" + item["u"]] = item          # two entries of one catalogue with the same name: both stay
            else:
                merged[key] = dict(item)
    items = sorted(merged.values(), key=lambda i: (-(i.get("y1") or i.get("y0") or 0), i["t"].lower()))
    catalogs = [{"key": c["key"], "name": c["name"], "short": c["short"], "url": c["base"] + "/catalog",
                 "count": sum(1 for i in items if i["c"] == c["key"] or any(a["c"] == c["key"] for a in i.get("also", [])))} for c in CATALOGS]
    catalogs = [c for c in catalogs if c["count"]]
    payload = {"note": "Microdata on Nepal as the catalogues describe it: t title, y0 and y1 years, p producer, a how the data can be had (open, direct, public, licensed, enclave, remote, none), g 1 for a study of several countries, c the catalogue whose entry u opens, id its reference there, also other catalogues that list the study.",
               "catalogs": catalogs, "items": items, "state": state}
    same = json.dumps({k: payload[k] for k in ("catalogs", "items")}, ensure_ascii=False, sort_keys=True) == json.dumps({k: old.get(k) for k in ("catalogs", "items")}, ensure_ascii=False, sort_keys=True)
    if same and OUT.exists():
        print(f"Nothing new: {len(items)} studies from {len(catalogs)} catalogues.")
        return 0
    if not items:
        print("No catalogue answered; the list is left as it was.")
        return 0
    payload["built_utc"] = now
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"OK {OUT}: {len(items)} studies from {len(catalogs)} catalogues.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
