#!/usr/bin/env python3
"""Page files: the observations each page of the dashboard shows when it opens, one file per page.

Reads data/nrb/macro_database.json and config/page-series.json and writes data/nrb/pages/<page>.json. The home page
and the six sector pages read their file from the site instead of asking the database once per indicator (40 to 90
requests a page). Each file carries the database's generated_utc; the page uses a file only while that stamp matches
the catalog and the live database, and otherwise reads from the database as before.

Run after build_macro_database.py. Columns per indicator: d dates, p periods, f fiscal years, v values.
"""
from __future__ import annotations

import json
from pathlib import Path

DATA = Path("data/nrb/macro_database.json")
PAGES = Path("config/page-series.json")
OUT = Path("data/nrb/pages")


def main() -> None:
    data = json.loads(DATA.read_text(encoding="utf-8"))
    pages = json.loads(PAGES.read_text(encoding="utf-8"))["pages"]
    series = data["series"]
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.json"):
        if old.stem not in pages:
            old.unlink()
    for page, ids in pages.items():
        packed, missing = {}, []
        for key in ids:
            rows = (series.get(key) or {}).get("observations") or []
            if not rows:
                missing.append(key)
                continue
            packed[key] = {"d": [r["date"] for r in rows], "p": [r.get("period") or "" for r in rows],
                           "f": [r.get("fiscal_year") or "" for r in rows], "v": [r["value"] for r in rows]}
        text = json.dumps({"generated_utc": data["generated_utc"], "page": page, "series": packed},
                          ensure_ascii=False, separators=(",", ":"))
        (OUT / f"{page}.json").write_text(text, encoding="utf-8")
        print(f"{page}: {len(packed)} indicators, {sum(len(x['d']) for x in packed.values()):,} observations, {len(text) / 1024:.0f} KB"
              + (f"; not in the database: {', '.join(missing)}" if missing else ""))


if __name__ == "__main__":
    main()
