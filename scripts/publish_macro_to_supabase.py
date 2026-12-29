#!/usr/bin/env python3
"""Publish data/nrb/macro_database.json to Supabase (macro_series, macro_observations, macro_sources,
macro_dataset_metadata).

Series and observations are upserted, so names, descriptions and review flags that an administrator
edited in the dashboard are never overwritten (only the columns listed in SERIES_COLUMNS are sent).

With MACRO_PRUNE_STALE=true the script also keeps the database in step with the build:
  * observations whose date is no longer produced for a series are deleted (for example when NRB
    revises a table and a month disappears, or when the builder changes how a period is dated);
  * series that the builder no longer produces are hidden from the public dashboard (is_active=false)
    and flagged for review. Their rows are kept, and an administrator can restore them.
Pruning problems are reported as warnings and do not fail the publish.
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import requests

BASE = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
PRUNE = os.environ.get("MACRO_PRUNE_STALE", "").strip().lower() in {"1", "true", "yes"}
DATA_PATH = Path("data/nrb/macro_database.json")
BATCH_SIZE = 1000
PAGE_SIZE = 1000
RETIRED_NOTE = "No longer produced by the data pipeline; hidden automatically."

session = requests.Session()
session.headers.update({"apikey": KEY, "Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})


def request(method, table, payload=None, params=None, prefer="return=minimal"):
    url = f"{BASE}/rest/v1/{table}"
    for attempt in range(5):
        response = session.request(method, url, json=payload, params=params, headers={"Prefer": prefer}, timeout=120)
        if response.status_code in (429, 500, 502, 503, 504) and attempt < 4:
            time.sleep(2 ** attempt)
            continue
        if not response.ok:
            raise RuntimeError(f"{method} {table} failed with HTTP {response.status_code}: {response.text[:300]}")
        return response


def upsert(table, rows, conflict):
    for start in range(0, len(rows), BATCH_SIZE):
        batch = rows[start:start + BATCH_SIZE]
        request("POST", table, payload=batch, params={"on_conflict": conflict},
                prefer="resolution=merge-duplicates,return=minimal")
        print(f"{table}: {min(start + len(batch), len(rows)):,}/{len(rows):,}")


def fetch_all(table, select, order):
    """Read a whole table in pages (PostgREST caps the rows returned by one request)."""
    rows, offset = [], 0
    while True:
        page = request("GET", table, params={"select": select, "order": order, "limit": PAGE_SIZE, "offset": offset},
                       prefer="count=none").json()
        rows.extend(page)
        if len(page) < PAGE_SIZE:
            return rows
        offset += PAGE_SIZE


def quote(value: str) -> str:
    return '"' + value.replace('"', '\\"') + '"'


def prune(series_rows, observation_rows):
    built = {row["id"] for row in series_rows}
    wanted = {(row["series_id"], row["observation_date"]) for row in observation_rows}

    existing = fetch_all("macro_observations", "series_id,observation_date", "series_id.asc,observation_date.asc")
    stale = {}
    for row in existing:
        key = (row["series_id"], str(row["observation_date"])[:10])
        if row["series_id"] in built and key not in wanted:
            stale.setdefault(row["series_id"], []).append(key[1])
    removed = 0
    for series_id, dates in stale.items():
        for start in range(0, len(dates), 100):
            chunk = dates[start:start + 100]
            request("DELETE", "macro_observations",
                    params={"series_id": f"eq.{series_id}", "observation_date": f"in.({','.join(chunk)})"})
            removed += len(chunk)
    print(f"Pruned {removed:,} observations that the build no longer produces ({len(stale)} series).")

    known = fetch_all("macro_series", "id,is_active,review_note", "id.asc")
    # A series this script hid earlier is shown again once the builder produces it again.
    revived = [row["id"] for row in known if row["id"] in built and row.get("is_active") is False
               and row.get("review_note") == RETIRED_NOTE]
    for start in range(0, len(revived), 50):
        chunk = revived[start:start + 50]
        request("PATCH", "macro_series", payload={"is_active": True, "review_status": "approved", "review_note": None},
                params={"id": f"in.({','.join(quote(i) for i in chunk)})"})
    if revived:
        print(f"Restored {len(revived)} series that the build produces again.")
    retired = [row["id"] for row in known if row["id"] not in built and row.get("is_active") is not False]
    for start in range(0, len(retired), 50):
        chunk = retired[start:start + 50]
        request("PATCH", "macro_series", payload={"is_active": False, "review_status": "needs_review", "review_note": RETIRED_NOTE},
                params={"id": f"in.({','.join(quote(i) for i in chunk)})"})
    print(f"Hid {len(retired)} series that the build no longer produces.")
    for series_id in retired[:40]:
        print("  hidden:", series_id)


def main():
    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    series_rows, observation_rows = [], []
    for sid, item in data["series"].items():
        obs = item.get("observations", [])
        series_rows.append({
            "id": sid,
            "indicator": item.get("label", sid),
            "frequency": item.get("frequency"),
            "unit": item.get("unit"),
            "source": item.get("source"),
            "note": item.get("note"),
            "observation_count": len(obs),
            "start_date": obs[0].get("date") if obs else None,
            "end_date": obs[-1].get("date") if obs else None,
        })
        for o in obs:
            observation_rows.append({
                "series_id": sid,
                "observation_date": o["date"],
                "period": o.get("period"),
                "fiscal_year": o.get("fiscal_year"),
                "value": o["value"],
            })

    upsert("macro_series", series_rows, "id")
    upsert("macro_observations", observation_rows, "series_id,observation_date")

    request("DELETE", "macro_sources", params={"id": "not.is.null"})
    sources = [{"name": s.get("name", "Nepal Rastra Bank"), "url": s.get("url"), "workbooks": s.get("workbooks", [])}
               for s in data.get("sources", [])]
    if sources:
        request("POST", "macro_sources", payload=sources)

    metadata = [{"id": 1, "title": data.get("title", "Nepal Macroeconomic Database"), "version": data.get("version", 1),
                 "generated_utc": data.get("generated_utc"), "methodology": data.get("methodology", {}),
                 "warnings": data.get("warnings", [])}]
    upsert("macro_dataset_metadata", metadata, "id")
    print(f"Published {len(series_rows):,} series and {len(observation_rows):,} observations.")

    if PRUNE:
        try:
            prune(series_rows, observation_rows)
        except Exception as exc:                          # noqa: BLE001 - pruning must not fail the publish
            print(f"::warning::Supabase pruning did not complete: {exc}")
    else:
        print("MACRO_PRUNE_STALE is not set: stale observations and retired series were left as they are.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:                              # noqa: BLE001
        print(f"::error::Publishing to Supabase failed: {exc}")
        sys.exit(1)
