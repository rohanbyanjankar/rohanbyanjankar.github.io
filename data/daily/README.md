# Daily data

Written by `scripts/collect_daily.py`, which `.github/workflows/daily-data.yml` runs twice a day (about 10 am and 5 pm Nepal time). Do not edit these files by hand.

| File | Content | Source |
|---|---|---|
| `kalimati_prices.json` | Wholesale price of each commodity by day: minimum, maximum, average, in rupees | kalimatimarket.gov.np (price feed and the "price" page) |
| `kalimati_arrivals.json` | Quantity arrived by commodity and day, and the daily total | kalimatimarket.gov.np ("daily arrivals" page) |
| `nrb_indicators.json` | Deposits, lending, credit to deposit ratio and interbank rate by day | "Indicators" box on nrb.org.np |
| `nrb_rates.json` | Interbank, Treasury bill, deposit, lending, base and policy rates | NRB's rate pages |
| `nrb_forex.json` | Buying and selling rates of twelve currencies by day | NRB's foreign exchange feed |
| `fcgo.json`, `fcgo_raw/` | Daily receipts and payments | dailybudgetary.fcgo.gov.np |
| `summary.json` | The latest figures and the result of the last run for each source; read by the dashboard's home page | built from the files above |

Notes

- The market's site asks for few requests. The collector pauses 2.5 seconds between requests and asks only for days it does not have. To fetch a longer history, start the workflow by hand with a larger "backfill days".
- NRB shows only the two latest days of deposits and lending, so that history grows one day at a time from the first run.
- FCGO's server has not answered from outside Nepal. To collect it, register a self-hosted runner on a computer in Nepal and set the repository variable `NEPAL_RUNNER` to `yes`; the workflow's second job then reads FCGO from that computer. Each day's full answer is kept in `fcgo_raw/`.
