import json
import os
import time
from pathlib import Path

import requests

BASE = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
DATA_PATH = Path("data/nrb/macro_database.json")
BATCH_SIZE = 1000

session = requests.Session()
session.headers.update({
    "apikey": KEY,
    "Authorization": f"Bearer {KEY}",
    "Content-Type": "application/json",
    "Prefer": "resolution=merge-duplicates,return=minimal",
})

def request(method, table, payload=None, params=None):
    url = f"{BASE}/rest/v1/{table}"
    for attempt in range(5):
        response = session.request(method, url, json=payload, params=params, timeout=120)
        if response.status_code in (429, 500, 502, 503, 504) and attempt < 4:
            time.sleep(2 ** attempt)
            continue
        response.raise_for_status()
        return response

def upsert(table, rows, conflict):
    for start in range(0, len(rows), BATCH_SIZE):
        batch = rows[start:start + BATCH_SIZE]
        request("POST", table, payload=batch, params={"on_conflict": conflict})
        print(f"{table}: {min(start + len(batch), len(rows)):,}/{len(rows):,}")

def main():
    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    series_rows = []
    observation_rows = []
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
    sources = [{
        "name": s.get("name", "Nepal Rastra Bank"),
        "url": s.get("url"),
        "workbooks": s.get("workbooks", []),
    } for s in data.get("sources", [])]
    if sources:
        request("POST", "macro_sources", payload=sources)

    metadata = [{
        "id": 1,
        "title": data.get("title", "Nepal Macroeconomic Database"),
        "version": data.get("version", 1),
        "generated_utc": data.get("generated_utc"),
        "methodology": data.get("methodology", {}),
        "warnings": data.get("warnings", []),
    }]
    upsert("macro_dataset_metadata", metadata, "id")
    print(f"Published {len(series_rows):,} series and {len(observation_rows):,} observations.")

if __name__ == "__main__":
    main()
