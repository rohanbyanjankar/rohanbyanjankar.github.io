#!/usr/bin/env python3
"""Consistency checks for data/nrb/macro_database.json. Exits non-zero when a hard check fails.

Run after scripts/build_macro_database.py:  python scripts/check_macro_database.py
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

DATA = Path("data/nrb/macro_database.json")
HEADLINES = [
    "gdp_growth_yoy__aggregate", "annual_real_gdp_growth_at_basic_prices", "annual_nominal_gdp",
    "monthly_cpi__overall_inflation", "monthly_cpi__overall_index", "monthly_wpi__overall_inflation",
    "monetary_M2", "monetary_M2_growth_yoy", "monetary_private_credit_growth_yoy", "monetary_bfi_deposits_growth_yoy",
    "dcs__broad_money_m2", "dcs__foreign_assets_net", "cbs__reserve_money", "cbs__foreign_assets",
    "bank_rate__weighted_average_lending_rate", "bank_rate__weighted_average_deposit_rate", "bank_rate__base_rate",
    "bank_ratio__non_performing_loans_to_total_loans", "bank_ratio__credit_to_deposit_ratio",
    "gbo__revenue", "gbo__total_expenditure", "gbo__deficit_surplus", "gbo__foreign_loans", "gbo__domestic_borrowing",
    "bop_current_account_net", "bop_goods_credit", "bop_goods_debit", "bop_o_w_workers_remittances_credit",
    "bop_services_net", "bop_changes_in_reserve_net_net",
]
# Series from the Quarterly Economic Bulletin. The bulletin is an optional download, so these are only
# required when the workbook is present.
CME_HEADLINES = ["cme_reserves__gross_usd", "cme_reserves__import_cover_goods_services", "cme_tourist_arrivals", "cme_migrants_new__total",
                 "cme_fcgo__total_revenue", "cme_fcgo__total_expenditure", "cme_treasury_position", "cme_cpi_mom__overall", "cme_epay__wallet_amount",
                 # annual annexes and the quarterly wage index
                 "cme_bop_annual__current_account_share_of_gdp", "cme_trade_annual__imports_share_of_gdp", "cme_reserves__gross_usd_annual", "cme_iip__net",
                 "cme_budget_annual__total_expenditure", "cme_budget_annual__revenue_share_of_gdp", "cme_money_annual__m2", "cme_money_annual__m2_share_of_gdp",
                 "cme_rates__weighted_average_lending_rate_annual", "cme_swri_province__bagmati", "cme_swri_industry__construction_change"]
BULLETIN_HEADLINES = [
    "qeb_fx__usd_average", "qeb_fx__usd_period_end", "qeb_reserves__total", "qeb_trade__imports_total", "qeb_trade__exports_india_annual",
    "qeb_rates__repo_rate", "qeb_rates__interbank_rate", "qeb_rates__tbill_91_day", "qeb_nepse__index_quarterly",
    "qeb_debt__total_quarterly", "qeb_debt__total_share_of_gdp_annual", "qeb_revenue__total_revenue_annual", "qeb_revenue__value_added_tax_annual",
    "qeb_bop5__remittances_annual", "qeb_cpi__vegetables", "qeb_credit__total_annual",
]
errors: list[str] = []
notes: list[str] = []


def by_date(item):
    return {o["date"]: o["value"] for o in item["observations"]}


def main():
    db = json.loads(DATA.read_text(encoding="utf-8"))
    series = db["series"]

    # 0. GDP by expenditure: the components must add up as the national accounts say they do.
    for prefix, basis in (("annual_gdp_expenditure_current__", "current prices"), ("annual_gdp_expenditure_constant__", "constant prices")):
        need = ["gdp", "final_consumption", "gross_capital_formation", "net_exports", "exports", "imports", "gdp_sum_of_components", "statistical_discrepancy"]
        if any(prefix + k not in series for k in need):
            notes.append(f"GDP by expenditure, {basis}: not in this build (the national accounts table was not read)")
            continue
        part = {k: by_date(series[prefix + k]) for k in need}
        worst = 0.0
        for d, gdp in part["gdp"].items():
            if any(d not in part[k] for k in need) or not gdp:
                continue
            total = part["final_consumption"][d] + part["gross_capital_formation"][d] + part["net_exports"][d]
            worst = max(worst, abs(total - part["gdp_sum_of_components"][d]) / abs(gdp), abs(part["gdp_sum_of_components"][d] + part["statistical_discrepancy"][d] - gdp) / abs(gdp),
                        abs(part["exports"][d] - part["imports"][d] - part["net_exports"][d]) / abs(gdp))
        if worst > 0.001:
            errors.append(f"GDP by expenditure, {basis}: consumption, capital formation and net exports do not add up to GDP (largest gap {worst:.2%} of GDP)")
        else:
            notes.append(f"GDP by expenditure, {basis}: {len(part['gdp'])} years, components add up to GDP")

    # 1. Structure: ids, dates, values, ordering.
    for sid, item in series.items():
        if not re.fullmatch(r"[A-Za-z0-9_]+", sid):
            errors.append(f"{sid}: id has characters other than letters, digits and underscore")
        obs = item["observations"]
        dates = [o["date"] for o in obs]
        if dates != sorted(dates) or len(set(dates)) != len(dates):
            errors.append(f"{sid}: observation dates are not strictly increasing")
        if any(not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) or not ("1960" <= d[:4] <= "2060") for d in dates):
            errors.append(f"{sid}: a date is malformed or outside 1960-2060")
        if any(not isinstance(o["value"], (int, float)) or not math.isfinite(o["value"]) for o in obs):
            errors.append(f"{sid}: a value is not a finite number")
        for field in ("label", "unit", "frequency", "category", "group", "nature"):
            if not item.get(field):
                errors.append(f"{sid}: missing {field}")
        if item.get("nature") not in {"flow", "stock", "rate", "index"}:
            errors.append(f"{sid}: unknown nature {item.get('nature')!r}")
    if len({v["label"] for v in series.values()}) != len(series):
        seen, dup = set(), set()
        for v in series.values():
            (dup if v["label"] in seen else seen).add(v["label"])
        errors.append("labels are not unique: " + "; ".join(sorted(dup))[:400])

    # 2. Headline series the dashboard depends on.
    for sid in HEADLINES:
        if sid not in series:
            errors.append(f"headline series missing: {sid}")
    if any(Path("data/nrb/raw").glob("Quarterly-Economic-Bulletin.xlsx")):
        for sid in BULLETIN_HEADLINES:
            if sid not in series:
                errors.append(f"Quarterly Economic Bulletin series missing: {sid}")
        trade = {k: by_date(series[k]) for k in ("qeb_trade__imports_total", "qeb_trade__imports_india", "qeb_trade__imports_china", "qeb_trade__imports_other") if k in series}
        if len(trade) == 4:
            gap = max((abs(trade["qeb_trade__imports_india"][d] + trade["qeb_trade__imports_china"][d] + trade["qeb_trade__imports_other"][d] - v) / max(1.0, abs(v))
                       for d, v in trade["qeb_trade__imports_total"].items()
                       if all(d in trade[k] for k in trade)), default=0)
            notes.append(f"Bulletin trade: imports by partner add up to the total within {gap:.4%}")
            if gap > 0.005:
                errors.append("Quarterly Economic Bulletin: imports by partner do not add up to total imports")
        debt = {k: by_date(series[k]) for k in ("qeb_debt__total_annual", "qeb_debt__domestic_annual", "qeb_debt__external_annual") if k in series}
        if len(debt) == 3:
            gap = max((abs(debt["qeb_debt__domestic_annual"][d] + debt["qeb_debt__external_annual"][d] - v) / max(1.0, abs(v))
                       for d, v in debt["qeb_debt__total_annual"].items() if d in debt["qeb_debt__domestic_annual"] and d in debt["qeb_debt__external_annual"]), default=0)
            notes.append(f"Bulletin debt: domestic plus external equals total within {gap:.4%}")
            if gap > 0.01:
                errors.append("Quarterly Economic Bulletin: domestic plus external debt does not equal total debt")

    def get(sid):
        return by_date(series[sid]) if sid in series else {}

    # 3. Accounting identities.
    credit, debit, net = get("bop_current_account_credit"), get("bop_current_account_debit"), get("bop_current_account_net")
    worst = max((abs(credit[d] - debit[d] - net[d]) for d in net if d in credit and d in debit), default=0)
    notes.append(f"BoP current account: credit - debit - net differs by at most {worst:,.2f} NPR million")
    if worst > 5:
        errors.append("balance of payments: current account credit - debit does not equal net")
    # The monthly balance of payments joins NRB's BPM5 history to the BPM6 series. Its fiscal-year sums are compared with
    # NRB's own annual figures, which come from another workbook.
    for monthly, annual, sign, name in (("bop_o_w_workers_remittances_credit", "qeb_bop5__remittances_annual", 1, "workers' remittances"),
                                        ("bop_goods_credit", "qeb_bop5__goods_exports_annual", 1, "goods exports"),
                                        ("bop_goods_debit", "qeb_bop5__goods_imports_annual", -1, "goods imports"),
                                        ("bop_current_account_net", "qeb_bop5__current_account_annual", 1, "the current account balance")):
        if monthly not in series or annual not in series:
            continue
        sums = {}
        for o in series[monthly]["observations"]:
            sums.setdefault(o.get("fiscal_year"), []).append(o["value"])
        yearly = {f"{int(d[:4]) - 1}/{d[2:4]}": sign * v for d, v in get(annual).items()}
        gaps = {fy: abs(sum(v) - yearly[fy]) / max(abs(yearly[fy]), 1.0) for fy, v in sums.items() if len(v) == 12 and fy in yearly}
        if gaps:
            close = sum(1 for g in gaps.values() if g <= 0.02)
            first = min(o["date"] for o in series[monthly]["observations"])[:7]
            notes.append(f"BoP {name}: monthly from {first}; fiscal-year sums are within 2% of NRB's annual figure in {close} of {len(gaps)} years"
                         + ("" if close == len(gaps) else f" (largest gap {max(gaps.values()):.1%} in {max(gaps, key=gaps.get)})"))
            if close < 0.8 * len(gaps):
                errors.append(f"balance of payments: the monthly history of {name} does not add up to NRB's annual figures")
    quarterly = series.get("gdp_growth_yoy__aggregate")
    if quarterly:
        notes.append(f"Quarterly GDP: to {quarterly['observations'][-1]['period']}, from {quarterly['source']}")
    m2_survey, m2_ma = get("dcs__broad_money_m2"), get("monetary_M2")
    recent = [d for d in sorted(m2_survey) if d in m2_ma and d >= "2016-01-01"]
    gap = max((abs(m2_survey[d] / m2_ma[d] - 1) for d in recent), default=0)
    notes.append(f"Broad money: survey and aggregates sheets agree within {gap:.4%} over {len(recent)} months since 2016")
    if recent and gap > 0.01:
        errors.append("broad money in the survey sheet departs from the aggregates sheet by more than 1%")
    parts = [get("dcs__foreign_assets_net"), get("dcs__net_domestic_assets")]
    # Months carried forward from the monthly situation tables are provisional: NRB revises their columns at
    # different times, so they are reported, and only fail the check when they are far apart.
    provisional = db.get("provisional_from", {}).get("dcs__broad_money_m2", "9999")
    gaps = {d: abs((parts[0][d] + parts[1][d]) / m2_survey[d] - 1) for d in m2_survey if d in parts[0] and d in parts[1] and d >= "2015-01-01"}
    gap = max((v for d, v in gaps.items() if d < provisional), default=0)
    notes.append(f"Monetary survey: NFA + NDA equals M2 within {gap:.4%} since 2015")
    if gap > 0.005:
        errors.append("monetary survey: net foreign assets plus net domestic assets does not equal broad money")
    late = {d: v for d, v in gaps.items() if d >= provisional}
    if late:
        notes.append(f"Monetary survey, provisional months: NFA + NDA within {max(late.values()):.4%} of M2 ({len(late)} months from {min(late)[:7]})")
        if max(late.values()) > 0.03:
            errors.append("monetary survey: provisional net foreign and net domestic assets are more than 3% away from broad money")
    for sid in CME_HEADLINES if any(Path("data/nrb/raw").glob("Current-Macroeconomic-Situation-Tables.xlsx")) else []:
        if sid not in series:
            errors.append(f"Current Macroeconomic and Financial Situation series missing: {sid}")
    if "cme_budget_annual__total_expenditure" in series:
        # Annual annexes: the parts should add up to the published totals, and agree with the monthly tables where both exist.
        part = lambda k: get("cme_budget_annual__" + k)                                    # noqa: E731
        total = part("total_expenditure")
        off = [d for d, v in total.items() if abs(v - part("recurrent_expenditure").get(d, 0) - part("capital_expenditure").get(d, 0)
                                                  - part("financial_expenditure").get(d, 0)) > 0.005 * abs(v)]
        if off:
            errors.append(f"annual budget: recurrent + capital + financial does not equal total expenditure in {len(off)} years (first {off[0][:4]})")
        assets, liabilities, net = get("cme_iip__assets"), get("cme_iip__liabilities"), get("cme_iip__net")
        if any(abs(assets[d] - liabilities[d] - net[d]) > 0.001 * max(abs(assets[d]), 1) for d in net):
            errors.append("international investment position: assets less liabilities does not equal the net position")
        gdp, revenue, share = get("annual_nominal_gdp"), part("revenue"), part("revenue_share_of_gdp")
        gaps = [abs(100 * revenue[d] / (gdp[d] * 1000) - share[d]) for d in share if d in revenue and d in gdp and d >= "2011-07-01"]
        if gaps and max(gaps) > 0.3:
            errors.append(f"annual budget: revenue as a share of GDP is up to {max(gaps):.2f} points away from revenue divided by GDP")
        annual, monthly = get("cme_money_annual__m2"), get("monetary_M2")
        pairs = [(v, monthly[d[:4] + "-07-15"]) for d, v in annual.items() if d >= "2011-07-01" and d[:4] + "-07-15" in monthly]
        if any(abs(a - b) > 0.005 * b for a, b in pairs):
            errors.append("annual broad money does not match the mid-July figure of the monthly series")
        wage = get("quarterly_swri__overall_index")
        notes.append(f"Annual annexes: budget {min(total)[:4]} to {max(total)[:4]}, {len(net)} years of investment position, "
                     f"{len(pairs)} years of broad money matched to the monthly series; wage index {min(wage)[:7]} to {max(wage)[:7]}")
    if "eas_capacity__average" in series:
        capacity = get("eas_capacity__average")
        if not capacity or not all(0 < v < 100 for v in capacity.values()):
            errors.append("industrial capacity utilisation: the average is missing or outside 0 to 100 percent")
        else:
            notes.append(f"Capacity utilisation: average {capacity[max(capacity)]:.1f}% in the fiscal year ending {max(capacity)[:4]}, "
                         f"{sum(1 for k in series if k.startswith('eas_capacity__')) - 2} products")
    carried = db.get("provisional_from", {})
    if carried:
        notes.append(f"Monthly situation tables: {len(carried)} series carried forward, to {max(max(get(k)) for k in carried)[:7]}")
        for sid, start in carried.items():
            dates = sorted(get(sid))
            if dates != sorted(set(dates)) or start not in dates:
                errors.append(f"{sid}: carried-forward observations are out of order")
    revenue, expenditure, balance = get("gbo__revenue"), get("gbo__total_expenditure"), get("gbo__deficit_surplus")
    notes.append(f"Fiscal: {len(revenue)} months of revenue, {len(expenditure)} of expenditure, {len(balance)} of balance; "
                 f"latest {max(revenue) if revenue else 'n/a'}")

    # 4. The spliced CPI index should reproduce the published inflation rate.
    index, published = get("monthly_cpi__overall_index"), get("monthly_cpi__overall_inflation")
    diffs = []
    for d, rate in published.items():
        prior = f"{int(d[:4]) - 1}{d[4:]}"
        if d in index and prior in index and d >= "1990-01-01":
            diffs.append((abs(100 * (index[d] / index[prior] - 1) - rate), d))
    if diffs:
        worst, when = max(diffs)
        typical = sorted(x for x, _ in diffs)[len(diffs) // 2]
        notes.append(f"CPI: index-implied inflation matches the published rate (median gap {typical:.2f} pp, largest {worst:.2f} pp at {when})")
        if typical > 0.15:
            errors.append("CPI: the spliced index does not reproduce published inflation (median gap above 0.15 pp)")

    # 4b. Monthly banking statistics read from each month's file: the sectors and the products must each add up to total loans,
    #     and ratios must be ratios.
    total = get("bfi_credit_sector__total")
    if total:
        for prefix, what in (("bfi_credit_sector__", "sectors"), ("bfi_credit_product__", "products")):
            parts = [get(k) for k in series if k.startswith(prefix) and not k.endswith("__total")]
            whole = get(prefix + "total")
            worst = max((abs(sum(p.get(d, 0) for p in parts) / v - 1), d) for d, v in whole.items())
            if worst[0] > 0.002:
                errors.append(f"Monthly statistics: credit by {what} does not add up to the total ({100 * worst[0]:.2f}% off at {worst[1]})")
        both = [abs(get("bfi_credit_product__total").get(d, v) / v - 1) for d, v in total.items()]
        if max(both) > 0.0005:
            errors.append("Monthly statistics: total loans differ between the sector and the product tables")
        for k in series:
            if k.startswith(("bank_a__", "bank_b__", "bank_c__")) and series[k]["unit"] == "Percent" and not all(0 <= v <= 400 for v in get(k).values()):
                errors.append(f"{k}: a ratio outside 0 to 400 percent")
        cd = get("bank_ratio__cd_ratio")
        notes.append(f"Monthly statistics: {len(total)} months read from the monthly files ({min(total)[:7]} to {max(total)[:7]}); sectors and products add up to total loans; "
                     f"latest CD ratio {cd[max(cd)]:.2f}%" if cd else f"Monthly statistics: {len(total)} months read")

    # 5. Freshness summary by category.
    latest = {}
    for item in series.values():
        end = item["observations"][-1]["date"]
        latest[item["category"]] = max(latest.get(item["category"], ""), end)
    notes.append("Latest observation by category: " + ", ".join(f"{k} {v[:7]}" for k, v in sorted(latest.items())))

    print(f"{len(series)} series, {sum(len(v['observations']) for v in series.values()):,} observations")
    for n in notes:
        print("  ok:", n)
    for w in db.get("warnings", []):
        print("  build warning:", w)
    for e in errors:
        print("  FAILED:", e)
    if errors:
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
