#!/usr/bin/env python3
"""Read NRB's monthly "Banking and Financial Statistics" from the page text kept by collect_monthly_statistics.py.

Each month's file is a snapshot: the major financial indicators of commercial banks (class A), development banks
(class B) and finance companies (class C), and the combined statements of assets and liabilities and of loans.
Reading every month gives monthly series that NRB's own time-series tables do not carry: the indicators by class
of institution, credit by sector and by product for all three classes together, and the main balance sheet lines.

    python scripts/monthly_statistics.py            # prints what each month yields
"""
from __future__ import annotations

import gzip
import re
from pathlib import Path

PAGES = Path("data/nrb/monthly_statistics/pages")
NUMBER = re.compile(r"\(?-?\d[\d,]*(?:\.\d+)?\)?%?")
CLASSES = [("a", "commercial banks", "Commercial banks (class A)"), ("b", "development banks", "Development banks (class B)"),
           ("c", "finance companies", "Finance companies (class C)"), ("all", "banks and financial institutions", "")]

# Major financial indicators: (label as NRB writes it, squeezed) -> (key, name, unit, section)
INDICATORS = [
    (r"^totaldepositgdp", "deposits_to_gdp", "Deposits to GDP", "Percent", "ratio"),
    (r"^totalcreditgdp", "credit_to_gdp", "Credit to GDP", "Percent", "ratio"),
    (r"^totalcredittotaldeposit", "credit_to_deposit_ratio", "Credit to deposits", "Percent", "ratio"),
    (r"^cdratio", "cd_ratio", "CD ratio (credit to deposits as the regulator counts it)", "Percent", "ratio"),
    (r"^ccdratio|^creditcorecapital", "ccd_ratio", "CCD ratio (credit to core capital and deposits)", "Percent", "ratio"),
    (r"^fixeddeposittotaldeposit", "fixed_deposits_share", "Fixed deposits in total deposits", "Percent", "ratio"),
    (r"^savingdeposittotaldeposit", "saving_deposits_share", "Saving deposits in total deposits", "Percent", "ratio"),
    (r"^currentdeposittotaldeposit", "current_deposits_share", "Current deposits in total deposits", "Percent", "ratio"),
    (r"^calldeposittotaldeposit", "call_deposits_share", "Call deposits in total deposits", "Percent", "ratio"),
    (r"^npltotalloan", "npl", "Non-performing loans to total loans", "Percent", "ratio"),
    (r"^totalllptotalloan", "loan_loss_provision_to_loans", "Loan loss provision to total loans", "Percent", "ratio"),
    (r"^deprivedsectorloantotalloan", "deprived_sector_loans", "Deprived sector loans to total loans", "Percent", "ratio"),
    (r"^cashbankbalancetotaldeposit", "cash_and_bank_balance_to_deposits", "Cash and bank balance to deposits", "Percent", "liquidity"),
    (r"^investmentingovsecuritiestotaldeposit", "government_securities_to_deposits", "Investment in government securities to deposits", "Percent", "liquidity"),
    (r"^totalliquidassetstotaldeposit", "liquid_assets_to_deposits", "Liquid assets to deposits", "Percent", "liquidity"),
    (r"^corecapitalrwa", "core_capital_to_rwa", "Core capital to risk-weighted assets", "Percent", "liquidity"),
    (r"^totalcapitalrwa", "total_capital_to_rwa", "Total capital to risk-weighted assets", "Percent", "liquidity"),
    (r"^noofinstitutions", "institutions", "Number of institutions", "Number", "access"),
    (r"^noofbranches", "branches", "Number of branches", "Number", "access"),
    (r"^noofdepositaccounts", "deposit_accounts", "Number of deposit accounts", "Number", "access"),
    (r"^noofloanaccounts", "loan_accounts", "Number of loan accounts", "Number", "access"),
    (r"^noofbranchlessbankingcent", "branchless_banking_centres", "Branchless banking centres", "Number", "access"),
    (r"^noofbranchlessbankingcustomers", "branchless_banking_customers", "Branchless banking customers", "Number", "access"),
    (r"^noofmobilebankingcustomers", "mobile_banking_customers", "Mobile banking customers", "Number", "access"),
    (r"^noofinternetbankingcustomers", "internet_banking_customers", "Internet banking customers", "Number", "access"),
    (r"^noofatms?$", "atms", "Number of ATMs", "Number", "access"),
    (r"^noofdebitcards", "debit_cards", "Number of debit cards", "Number", "access"),
    (r"^noofcreditcards", "credit_cards", "Number of credit cards", "Number", "access"),
    (r"^noofprepaidcards", "prepaid_cards", "Number of prepaid cards", "Number", "access"),
]
SECTORS = [
    (r"^agricultur\w*andforest", "agriculture_and_forestry", "Agriculture and forestry"), (r"^fishery", "fishery", "Fishery"), (r"^mining", "mining", "Mining"),
    (r"productionrelated|^manufacturing", "manufacturing", "Manufacturing (production)"), (r"^construction", "construction", "Construction"),
    (r"^electricity", "electricity_gas_and_water", "Electricity, gas and water"), (r"equipmentassemblage|^metalproducts", "metal_products_and_machinery", "Metal products, machinery and electronic equipment"),
    (r"^transport", "transport_communication_and_utilities", "Transport, communication and public utilities"), (r"^wholesaler", "wholesale_and_retail", "Wholesale and retail trade"),
    (r"^financeinsurance", "finance_insurance_and_real_estate", "Finance, insurance and real estate"), (r"^tourism|^hotelorrestaurant", "tourism", "Tourism, hotels and restaurants"),
    (r"^otherservices", "other_services", "Other services"), (r"^consumptionloans?", "consumption", "Consumption loans"), (r"^localgovernment", "local_government", "Local government"),
    (r"^others$", "others", "Other sectors"), (r"^total$", "total", "Total"),
]
PRODUCTS = [
    (r"^termloan", "term_loans", "Term loans"), (r"^overdraft", "overdraft", "Overdraft"), (r"^cashcreditloan", "cash_credit", "Cash credit loans"),
    (r"^trustreceiptloan", "trust_receipt_and_import_loans", "Trust receipt and import loans"), (r"^shorttermworkingcapital|^demandotherworkingcapital|^demandandotherworkingcapital", "working_capital_and_demand_loans", "Short-term working capital and demand loans"),
    (r"residentialpersonalhomeloan|^million$", "residential_home_loans", "Residential home loans"), (r"^realestateloan", "real_estate_loans", "Real estate loans"),
    (r"^marginnatureloan", "margin_loans", "Margin loans (against shares)"), (r"^hirepurchaseloan", "hire_purchase_loans", "Hire purchase loans"),
    (r"^deprivedsectorloan", "deprived_sector_loans", "Deprived sector loans"), (r"^billspurchased", "bills_purchased", "Bills purchased"),
    (r"^otherproduct", "other_products", "Other products"), (r"^total$", "total", "Total"),
]
LIABILITIES = [
    (r"^capitalfund", "capital_fund", "Capital fund"), (r"^paidupcapital", "paid_up_capital", "Paid-up capital"), (r"^borrowings", "borrowings", "Borrowings"),
    (r"^deposits$", "deposits", "Deposits"), (r"^current$", "current_deposits", "Current deposits"), (r"^loanlossprovision", "loan_loss_provision", "Loan loss provision"),
    (r"^interestsuspense", "interest_suspense", "Interest suspense"), (r"^total$", "total_assets", "Total assets (equal to total liabilities)"),
]
ASSETS = [
    (r"^liquidfunds", "liquid_funds", "Liquid funds"), (r"^innepalrastrabank", "balance_at_nrb", "Balance at Nepal Rastra Bank"), (r"^investments$", "investments", "Investments"),
    (r"^govtsecurities", "government_securities", "Investment in government securities"), (r"^shareotherinvestment", "share_and_other_investment", "Share and other investment"),
    (r"includingbillspurchased", "loans_and_advances", "Loans and advances, including bills purchased"), (r"^privatesector", "loans_to_private_sector", "Loans and advances to the private sector"),
    (r"^accruedinterests?", "accrued_interest", "Accrued interest receivable"), (r"^nonbankingassets", "non_banking_assets", "Non-banking assets"),
]
BY_CLASS_LINES = {"deposits", "loans_and_advances", "total_assets", "capital_fund", "non_banking_assets", "government_securities", "liquid_funds"}


def squeeze(label: str) -> str:
    """'  4   CD Ratio*' -> 'cdratio': the label without its serial number, marks and spaces."""
    label = re.sub(r"^\s*(?:\d+(?:\.\d+)?\.?|[a-z]\.?)\s+", "", label.strip(), flags=re.I)
    label = re.sub(r"^\s*\d+(?:\.\d+)?\.?\s+", "", label)
    return re.sub(r"[^a-z]", "", label.lower())


def value(token: str):
    token = token.strip()
    if token in ("-", "–", "—"):
        return None
    negative = token.startswith("(") or token.startswith("-")
    digits = re.sub(r"[^\d.]", "", token)
    if not digits or digits == ".":
        return None
    return -float(digits) if negative else float(digits)


def split_row(line: str):
    """(label, numbers at the end of the line). A dash stands for nil and is returned as None."""
    tokens = line.split()
    tail = []
    while tokens and (NUMBER.fullmatch(tokens[-1]) or tokens[-1] in ("-", "–", "—", "#DIV/0!", "#REF!", "#VALUE!")):
        tail.append(tokens.pop())
    return " ".join(tokens), [value(t) if NUMBER.fullmatch(t) else None for t in reversed(tail)]


def month_date(key: str) -> str:
    """'2083-07' (Kartik 2083, which ends in mid-November 2026) -> '2026-11-15'."""
    year, month = int(key[:4]), int(key[5:7])
    ad_month = (month + 3) % 12 + 1
    return f"{year - 57 if month <= 8 else year - 56:04d}-{ad_month:02d}-15"


def indicators(page: str) -> dict:
    """{(indicator key, class key): value} from the page of major financial indicators."""
    out = {}
    for line in page.splitlines():
        label, numbers = split_row(line)
        if len(numbers) < 4:
            continue
        name = squeeze(label)
        for pattern, key, *_ in INDICATORS:
            if re.search(pattern, name):
                for (cls, _, _), v in zip(CLASSES, numbers[-4:]):
                    if v is not None and (key, cls) not in out:
                        out[(key, cls)] = v
                break
    return out


def statement(page: str):
    """Rows of a statement page as (squeezed label, value in the newest column); a label that runs over two lines is joined."""
    lines = page.splitlines()
    head = next((split_row(l) for l in lines[:14] if re.search(r"\b1\s+2\s+3\b.*\d/\d", l)), None)
    if not head:
        return []
    ratios = len(re.findall(r"\d/\d", " ".join(lines[:14]) if not head else next(l for l in lines[:14] if re.search(r"\b1\s+2\s+3\b.*\d/\d", l))))
    index_line = next(l for l in lines[:14] if re.search(r"\b1\s+2\s+3\b.*\d/\d", l))
    columns = len([t for t in index_line.split() if re.fullmatch(r"\d", t)])
    rows, pending = [], ""
    for line in lines:
        if not line.strip() or line is index_line:
            continue
        label, numbers = split_row(line)
        if len(numbers) >= columns + ratios:
            values = numbers[len(numbers) - columns - ratios:len(numbers) - ratios]
            rows.append((squeeze(pending + " " + label) if pending else squeeze(label), squeeze(label), values[-1]))
            pending = ""
        elif len(numbers) >= columns and ratios and len(numbers) < columns + ratios:
            rows.append((squeeze(pending + " " + label) if pending else squeeze(label), squeeze(label), numbers[columns - 1]))
            pending = ""
        else:
            pending = line.strip() if re.search(r"[A-Za-z]{3}", line) and not re.search(r"wise\s*$|^\s*(Liabilities|Assets|Note)", line, re.I) else ""
    return rows


def pick(rows, table, start=0, stop=None):
    out = {}
    for full, short, v in rows[start:stop]:
        for pattern, key, _ in table:
            if key not in out and (re.search(pattern, short) or re.search(pattern, full)):
                if v is not None:
                    out[key] = v
                break
    return out


def read_month(text: str) -> dict:
    """What one month's file yields: indicators by class, credit by sector and by product, balance sheet lines."""
    got = {"indicators": {}, "sectors": {}, "products": {}, "balance": {}}
    for page in text.split("\f"):
        top = " ".join(page.split("\n", 8)[:8])
        title = re.sub(r"\s+", " ", top)
        if "Major Financial Indicators" in title and re.search(r'Class\s*"?A', title) and not got["indicators"]:
            got["indicators"] = indicators(page)
        elif re.search(r"Statement of\s+Loans and Advances of Banks", title) and not got["sectors"]:
            rows = statement(page)
            cut = next((n for n, r in enumerate(rows) if r[1] == "total"), len(rows))
            got["sectors"] = pick(rows, SECTORS, 0, cut + 1)
            later = rows[cut + 1:]
            cut2 = next((n for n, r in enumerate(later) if r[1] == "total"), len(later))
            got["products"] = pick(later, PRODUCTS, 0, cut2 + 1)
        elif re.search(r"Statement of\s+Assets and Liabilities of", title):
            cls = ("all" if re.search(r"of Banks\s*&\s*Financial Institutions", title) else "a" if "Commercial Banks" in title else "b" if "Development Banks" in title
                   else "c" if "Finance Companies" in title else None)
            if not cls or any(k[1] == cls for k in got["balance"]):
                continue
            rows = statement(page)
            cut = next((n for n, r in enumerate(rows) if r[1] == "total"), len(rows))
            for key, v in (pick(rows, LIABILITIES, 0, cut + 1) | pick(rows, ASSETS, cut + 1)).items():
                got["balance"][(key, cls)] = v
    return got


def read_all() -> dict:
    """{'2083-07': read_month(...)} for every month held."""
    months = {}
    for path in sorted(PAGES.glob("*.txt.gz")):
        with gzip.open(path, "rt", encoding="utf-8") as f:
            months[path.name[:7]] = read_month(f.read())
    return months


if __name__ == "__main__":
    for key, got in read_all().items():
        print(key, month_date(key), {k: len(v) for k, v in got.items()})
