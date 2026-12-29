# NRB macroeconomic data

Raw public Excel workbooks and cell-preserving CSV extracts are downloaded from Nepal Rastra Bank by the GitHub Actions workflow in `.github/workflows/nrb-ingest.yml` (`scripts/download_nrb_workbooks.py`).

`scripts/build_macro_database.py` turns them into `macro_database.json` (every series with its observations) and `macro_catalog.json` (names, units, categories and coverage only). `scripts/check_macro_database.py` verifies the result before it is published.

Coverage: quarterly and annual national accounts, monthly and annual consumer prices, wholesale prices, salary and wage rates, monetary aggregates and the monetary, central bank and other-depository-corporation surveys, banking and financial statistics (interest rates, ratios, access), government budgetary operations, and the balance of payments (BPM6).
