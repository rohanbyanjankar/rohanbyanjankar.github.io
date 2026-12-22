#!/usr/bin/env python3
"""Build a documented, browser-ready macroeconomic time-series database from NRB workbooks."""
from __future__ import annotations
import json, re
from pathlib import Path
from datetime import datetime, timezone
from collections import defaultdict
from openpyxl import load_workbook

ROOT = Path("data/nrb")
OUT = ROOT / "macro_database.json"
MONTHS = {"jan":1,"january":1,"feb":2,"february":2,"mar":3,"march":3,"apr":4,"april":4,
          "may":5,"jun":6,"june":6,"jul":7,"july":7,"aug":8,"august":8,"sep":9,"sept":9,
          "september":9,"oct":10,"october":10,"nov":11,"november":11,"dec":12,"december":12}
NEP_MONTHS = {"mid-jan":1,"mid-feb":2,"mid-mar":3,"mid-apr":4,"mid-may":5,"mid-jun":6,
              "mid-jul":7,"mid-aug":8,"mid-sep":9,"mid-oct":10,"mid-nov":11,"mid-dec":12}
series = {}
catalog = []
warnings = []

def clean(v):
    return str(v).strip() if v is not None else ""

def number(v):
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s=v.strip().replace(",","")
        if not s or s in {"-","—","–","NA","N/A",".."}: return None
        try: return float(s)
        except ValueError: return None
    return None

def fy_start(v):
    m=re.search(r"(20\d{2}|19\d{2})\s*[/\-]\s*(?:20)?\d{2}", clean(v))
    return int(m.group(1)) if m else None

def month_num(v):
    s=clean(v).lower().replace(".","")
    for k,n in NEP_MONTHS.items():
        if s.startswith(k): return n
    return MONTHS.get(s[:3])

def date_for_fy(start, month):
    if not start or not month: return None
    year = start if month >= 8 else start + 1
    return f"{year:04d}-{month:02d}-15"

def add_series(key, label, unit, frequency, rows, source, note=""):
    rows=[r for r in rows if r.get("date") and r.get("value") is not None]
    if not rows: return
    # Merge the same logical series across multiple workbook sheets and collapse duplicate dates.
    prior=series.get(key, {})
    combined=list(prior.get("observations", []))+rows
    by_date={}
    duplicates=0
    for item in combined:
        if item["date"] in by_date: duplicates += 1
        by_date[item["date"]]=item
    merged=sorted(by_date.values(), key=lambda x:x["date"])
    series[key]={"label":prior.get("label",label),"unit":unit,"frequency":frequency,
                 "source":source,"note":note,"observations":merged}
    entry={"id":key,"indicator":series[key]["label"],"frequency":frequency,"unit":unit,
           "observations":len(merged),"start":merged[0]["date"],"end":merged[-1]["date"],
           "source":source,"note":note}
    for i,item in enumerate(catalog):
        if item["id"]==key:
            catalog[i]=entry
            break
    else:
        catalog.append(entry)
    if duplicates:
        warnings.append(f"{key}: collapsed {duplicates} duplicate date observations across source sheets.")

def read_gdp():
    path=ROOT/"raw"/"Quarterly-GDP-2081-82Q2.xlsx"
    if not path.exists(): warnings.append("Quarterly GDP workbook is missing."); return
    wb=load_workbook(path,read_only=True,data_only=True)
    for sheet, key, label, unit in [
        ("Growth_rate","gdp_growth_yoy","Quarterly GDP growth by economic activity","Percent"),
        ("label","gdp_level_basic_price","Quarterly GDP by economic activity at basic prices","NPR million")
    ]:
        if sheet not in wb.sheetnames: continue
        ws=wb[sheet]
        # Workbook has FY labels in row 2, Gregorian year labels in row 3, quarter labels in row 4.
        rows_by_sector=defaultdict(list)
        last_year=None
        for col in range(3, ws.max_column+1):
            y=clean(ws.cell(3,col).value)
            if re.match(r"^(19|20)\d{2}/\d{2}$",y): last_year=int(y[:4])
            q=clean(ws.cell(4,col).value).upper()
            if not last_year or q not in {"Q1","Q2","Q3","Q4"}: continue
            date=f"{last_year + (1 if q in {'Q3','Q4'} else 0):04d}-{ {'Q1':'07','Q2':'10','Q3':'01','Q4':'04'}[q] }-01"
            period=f"{last_year}/{str(last_year+1)[-2:]} {q}"
            for r in range(5,ws.max_row+1):
                code=clean(ws.cell(r,1).value)
                name=clean(ws.cell(r,2).value)
                val=number(ws.cell(r,col).value)
                if not name or val is None: continue
                sector=(code+" | "+name) if code else name
                rows_by_sector[sector].append({"date":date,"period":period,"fiscal_year":clean(ws.cell(2,col).value),"value":val})
        for sector, obs in rows_by_sector.items():
            safe=re.sub(r"[^a-z0-9]+","_",sector.lower()).strip("_")
            add_series(f"{key}__{safe}",f"{label}: {sector}",unit,"Quarterly",obs,path.name,
                       "Source worksheet: "+sheet+". GDP levels are at 2010/11 basic prices." if key.endswith("level_basic_price") else "Year-on-year growth rates as published by NRB.")
    wb.close()

def read_monetary():
    path=ROOT/"raw"/"Monetary-survey-DDD.xlsx"
    if not path.exists(): warnings.append("Monetary survey workbook is missing."); return
    wb=load_workbook(path,read_only=True,data_only=True)
    if "MA" not in wb.sheetnames: return
    ws=wb["MA"]
    specs=[("M1","M1","NPR million",3,4),("M2","M2","NPR million",5,6),
           ("private_credit","Private sector credit","NPR million",7,8),("bfi_deposits","Deposits of BFIs","NPR million",9,10)]
    observations={k:[] for k,*_ in specs}
    growth={k:[] for k,*_ in specs}
    current_year=None
    for r in range(4,ws.max_row+1):
        y=number(ws.cell(r,1).value)
        if y is not None: current_year=int(y)
        month=month_num(ws.cell(r,2).value)
        if not month: continue
        if current_year is None: current_year=1997
        # The first Aug-Dec observations precede the first displayed January year.
        year=current_year
        if r < 9 and month >= 8: year=1997
        date=f"{year:04d}-{month:02d}-15"
        for key,label,unit,value_col,growth_col in specs:
            v=number(ws.cell(r,value_col).value)
            g=number(ws.cell(r,growth_col).value)
            if v is not None: observations[key].append({"date":date,"period":date[:7],"value":v})
            if g is not None: growth[key].append({"date":date,"period":date[:7],"value":g})
    for key,label,unit,_,_ in specs:
        add_series("monetary_"+key,label,unit,"Monthly",observations[key],path.name,"As published in the Monetary Aggregates (MA) worksheet.")
        add_series("monetary_"+key+"_growth_yoy",label+" growth (y-o-y)", "Percent","Monthly",growth[key],path.name,"NRB-reported year-on-year growth rate.")
    wb.close()

def parse_month_date(v):
    if isinstance(v, datetime):
        return v.date().isoformat()
    s=clean(v)
    m=re.match(r"(20\d{2}|19\d{2})[-/](\d{1,2})",s)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-01"
    m=re.match(r"(?:mid[- ]?)?([A-Za-z]{3,9})[- ,]+([0-9]{2,4})",s,re.I)
    if m:
        month=MONTHS.get(m.group(1).lower()[:3])
        year=int(m.group(2))
        if year<100: year += 2000 if year<80 else 1900
        if month: return f"{year:04d}-{month:02d}-01"
    return None

def read_monetary_detail():
    path=ROOT/"raw"/"Monetary-survey-DDD.xlsx"
    if not path.exists(): return
    wb=load_workbook(path,read_only=False,data_only=True)
    for sheet in ("DCS","CBS","ODC"):
        if sheet not in wb.sheetnames: continue
        ws=wb[sheet]
        dates={c:parse_month_date(ws.cell(3,c).value) for c in range(3,ws.max_column+1)}
        dates={c:d for c,d in dates.items() if d}
        for r in range(4,ws.max_row+1):
            label=clean(ws.cell(r,2).value)
            if not label: continue
            obs=[]
            for col,date in dates.items():
                value=number(ws.cell(r,col).value)
                if value is not None:
                    obs.append({"date":date,"period":date[:7],"value":value})
            if obs:
                slug=re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_")
                add_series(f"monetary_{sheet.lower()}__{slug}",f"{sheet}: {label}","NPR million","Monthly",obs,path.name,
                           f"Source worksheet: {sheet}. Values retained as published; inspect source notes and definitions.")
    wb.close()

def read_monthly_statistics():
    """Read time-series tables in NRB's latest monthly-statistics workbook.
    The workbook is treated as a source of observations, not as a source of inferred labels.
    """
    candidates=sorted((ROOT/"raw").glob("*Publish.xlsx"), key=lambda p:p.stat().st_mtime, reverse=True)
    if not candidates:
        warnings.append("NRB monthly statistics workbook is missing; CPI, interest-rate and remittance detail may be unavailable.")
        return
    path=candidates[0]
    wb=load_workbook(path,read_only=True,data_only=True)
    imported=0
    for ws in wb.worksheets:
        # Monthly statistics tables generally place time periods in columns.
        header_row=None
        date_cols={}
        for r in range(1,min(ws.max_row,35)+1):
            found={}
            for col in range(1,ws.max_column+1):
                d=parse_month_date(ws.cell(r,col).value)
                if d: found[col]=d
            if len(found)>3 and len(found)>len(date_cols):
                header_row,date_cols=r,found
        if not header_row:
            continue
        for r in range(header_row+1,ws.max_row+1):
            labels=[clean(ws.cell(r,col).value) for col in range(1,min(4,ws.max_column)+1)]
            labels=[x for x in labels if x and number(x) is None]
            if not labels: continue
            label=": ".join(labels[-2:])
            obs=[]
            for col,date in date_cols.items():
                v=number(ws.cell(r,col).value)
                if v is not None:
                    obs.append({"date":date,"period":date[:7],"value":v})
            if len(obs)<3: continue
            slug=re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_")
            sheet_slug=re.sub(r"[^a-z0-9]+","_",ws.title.lower()).strip("_")
            # Keep worksheet identity in the key to avoid accidental collisions.
            key=f"highfreq_{sheet_slug}__{slug}"
            unit="Percent" if re.search(r"inflation|rate|percent|percentage|yield|interest",label,re.I) else "As published"
            add_series(key,f"{ws.title}: {label}",unit,"Monthly",obs,path.name,
                       "Imported from the latest NRB Monthly Statistics workbook. Original table labels and published units are retained; verify definitions before analytical use.")
            imported+=1
    wb.close()
    if imported==0:
        warnings.append(f"{path.name}: no horizontal monthly time-series tables were automatically recognized; workbook layout requires review.")
    else:
        print(f"Imported {imported} monthly-statistics series from {path.name}")

def read_gbo():
    path=ROOT/"raw"/"Government-budgetary-operation.xlsx"
    if not path.exists(): warnings.append("Government budgetary operations workbook is missing."); return
    wb=load_workbook(path,read_only=False,data_only=True)
    raw=defaultdict(list)
    # Monthly columns are identified from a row containing month names; row above contains FY labels.
    for ws in wb.worksheets:
        header=None
        for r in range(1,min(ws.max_row,12)+1):
            hits=sum(1 for c in range(1,ws.max_column+1) if month_num(ws.cell(r,c).value))
            if hits>=3: header=r; break
        if not header: continue
        fy_by_col={}; current_fy=None
        for c in range(1,ws.max_column+1):
            fy=fy_start(ws.cell(header-1,c).value)
            if fy: current_fy=fy
            fy_by_col[c]=current_fy
        month_cols=[]
        for c in range(1,ws.max_column+1):
            m=month_num(ws.cell(header,c).value)
            if m and fy_by_col.get(c): month_cols.append((c,m,fy_by_col[c]))
        if not month_cols: continue
        for r in range(header+1,ws.max_row+1):
            label=clean(ws.cell(r,1).value)
            if not label: continue
            for c,m,fy in month_cols:
                val=number(ws.cell(r,c).value)
                if val is not None:
                    raw[label].append({"date":date_for_fy(fy,m),"period":f"{fy}/{str(fy+1)[-2:]} {m:02d}",
                                       "fiscal_year":f"{fy}/{str(fy+1)[-2:]}","month":m,"cumulative":val,
                                       "source_sheet":ws.title})
    # Values in the GBO workbook are cumulative within fiscal years. Difference them to obtain monthly flows.
    for label, obs in raw.items():
        obs.sort(key=lambda x:(x["fiscal_year"],x["month"]))
        prev={}
        flows=[]
        for o in obs:
            fy=o["fiscal_year"]; v=o["cumulative"]
            flow=v-prev.get(fy,0.0)
            prev[fy]=v
            flows.append({k:o[k] for k in ("date","period","fiscal_year")} | {"value":flow})
        normalized_label=label.strip()
        if normalized_label.lower() in {"revenue","i. revenue"}:
            safe="revenue"
        else:
            safe=re.sub(r"[^a-z0-9]+","_",normalized_label.lower()).strip("_")
        add_series("fiscal_"+safe,label,"NPR million","Monthly",flows,path.name,
                   "Converted from cumulative fiscal-year-to-date values by first-differencing within each fiscal year. Verify line-item accounting definitions before aggregation.")
    wb.close()

def read_bop():
    path=ROOT/"raw"/"Balance-of-Payments-BPM6.xlsx"
    if not path.exists(): warnings.append("BPM6 workbook is missing."); return
    wb=load_workbook(path,read_only=False,data_only=True)
    ws=wb[wb.sheetnames[0]]
    # Row 3 contains fiscal years, row 4 months, row 5 credit/debit/net repeating groups.
    fy_by_col={}; current_fy=None
    for c in range(3,ws.max_column+1):
        fy=fy_start(ws.cell(3,c).value)
        if fy: current_fy=fy
        fy_by_col[c]=current_fy
    month_by_col={}
    for c in range(3,ws.max_column+1):
        m=month_num(ws.cell(4,c).value)
        if m and fy_by_col.get(c): month_by_col[c]=m
    raw=defaultdict(list)
    for r in range(6,ws.max_row+1):
        name=clean(ws.cell(r,2).value) or clean(ws.cell(r,1).value)
        if not name: continue
        for c,m in month_by_col.items():
            fy=fy_by_col[c]
            # Month headers are merged across the three Credit, Debit and Net columns.
            for cc in range(c, min(c+3, ws.max_column+1)):
                measure=clean(ws.cell(5,cc).value).lower()
                if measure not in {"credit","debit","net"}: continue
                v=number(ws.cell(r,cc).value)
                if v is not None:
                    raw[(name,measure)].append({"date":date_for_fy(fy,m),"period":f"{fy}/{str(fy+1)[-2:]} {m:02d}",
                        "fiscal_year":f"{fy}/{str(fy+1)[-2:]}","month":m,"cumulative":v})
    for (name,measure),obs in raw.items():
        obs.sort(key=lambda x:(x["fiscal_year"],x["month"]))
        prev={}; flows=[]
        for o in obs:
            fy=o["fiscal_year"]; v=o["cumulative"]
            flow=v-prev.get(fy,0.0); prev[fy]=v
            flows.append({"date":o["date"],"period":o["period"],"fiscal_year":fy,"value":flow})
        safe=re.sub(r"[^a-z0-9]+","_",name.lower()).strip("_")
        add_series(f"bop_{safe}_{measure}",f"{name} ({measure})","NPR million","Monthly",flows,path.name,
                   "Converted from cumulative fiscal-year-to-date values by first-differencing within each fiscal year.")
    wb.close()


def annual_date(fy):
    start=fy_start(fy)
    return f"{start+1:04d}-07-01" if start else None

def read_annual_national_accounts():
    path=ROOT/"raw"/"National-Accounts.xlsx"
    if not path.exists(): warnings.append("Annual National Accounts workbook is missing."); return
    wb=load_workbook(path,read_only=True,data_only=True)
    # NRB's consolidated long-run real and nominal GDP indicators.
    specs=[
        ("GDP Series_Nominal",[(2,"Nominal GDP","NPR billion"),(3,"Agriculture share of GDP","Percent"),(4,"Industry share of GDP","Percent"),(5,"Services share of GDP","Percent"),(6,"Final consumption share of GDP","Percent"),(7,"Gross capital formation share of GDP","Percent"),(8,"Government gross fixed capital formation share of GDP","Percent"),(9,"Private gross fixed capital formation share of GDP","Percent"),(10,"Gross domestic saving share of GDP","Percent"),(11,"Gross national saving share of GDP","Percent")]),
        ("GDP Series_Real",[(2,"Real GDP growth at purchasers' prices","Percent"),(3,"Real GDP growth at basic prices","Percent"),(4,"Agriculture real GDP growth","Percent"),(5,"Industry real GDP growth","Percent"),(6,"Services real GDP growth","Percent"),(7,"Real GDP at purchasers' prices","NPR billion"),(8,"Real GDP at basic prices","NPR billion"),(9,"Population","Million"),(10,"Per capita GDP","USD"),(11,"Per capita GNI","USD"),(12,"Per capita GNDI","USD"),(13,"GDP deflator","Index")])
    ]
    for sheet,spec in specs:
        if sheet not in wb.sheetnames: continue
        ws=wb[sheet]
        for col,label,unit in spec:
            obs=[]
            for r in range(5,ws.max_row+1):
                fy=clean(ws.cell(r,1).value).replace("*","").replace("R","").replace("P","").strip()
                date=annual_date(fy); val=number(ws.cell(r,col).value)
                if date and val is not None: obs.append({"date":date,"period":fy,"fiscal_year":fy,"value":val})
            key="annual_"+re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_")
            add_series(key,label,unit,"Annual",obs,path.name,"NRB annual national accounts; fiscal-year observations. Source worksheet: "+sheet+".")
    # GDP growth by industrial activity, constant-price series, 2010/11 onward.
    for sheet in ("GDP_2010_11 Onwards","GDP 2001-02 to 2019-20"):
        if sheet not in wb.sheetnames: continue
        ws=wb[sheet]
        header=4 if sheet=="GDP_2010_11 Onwards" else 4
        year_cols={}
        for c in range(3,ws.max_column+1):
            raw=clean(ws.cell(5 if sheet=="GDP_2010_11 Onwards" else 4,c).value)
            if re.match(r"^20\\d{2}/\\d{2}$",raw): year_cols[c]=raw
        for r in range(6 if sheet=="GDP_2010_11 Onwards" else 5,ws.max_row+1):
            label=clean(ws.cell(r,2).value)
            if not label: continue
            obs=[]
            for c,fy in year_cols.items():
                val=number(ws.cell(r,c).value); date=annual_date(fy)
                if val is not None and date: obs.append({"date":date,"period":fy,"fiscal_year":fy,"value":val})
            if obs:
                slug=re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_")
                add_series("annual_gdp_growth_activity__"+slug,"Real GDP growth: "+label,"Percent","Annual",obs,path.name,
                           "Annual growth at constant prices as published by NRB. Source worksheet: "+sheet+".")
    wb.close()

def read_annual_cpi():
    path=ROOT/"raw"/"Consumer-Price-Index-1.xlsx"
    if not path.exists(): warnings.append("Annual CPI workbook is missing."); return
    wb=load_workbook(path,read_only=True,data_only=True)
    for sheet,region in [("CPI_National","National"),("CPI_KTM Valley","Kathmandu Valley"),("CPI_Terai","Terai"),("CPI_Hills","Hills"),("CPI_Mountain","Mountain")]:
        if sheet not in wb.sheetnames: continue
        ws=wb[sheet]
        if sheet=="CPI_National":
            specs=[(2,"Overall CPI","Index"),(3,"Food and beverages CPI","Index"),(4,"Non-food and services CPI","Index"),
                   (5,"Overall CPI inflation","Percent"),(6,"Food and beverages CPI inflation","Percent"),(7,"Non-food and services CPI inflation","Percent")]
            start=5
        else:
            specs=[(2,"Overall CPI","Index"),(3,"Food and beverages CPI","Index"),(4,"Non-food and services CPI","Index")]
            start=6
        for col,label,unit in specs:
            obs=[]
            for r in range(start,ws.max_row+1):
                fy=clean(ws.cell(r,1).value)
                date=annual_date(fy); val=number(ws.cell(r,col).value)
                if date and val is not None: obs.append({"date":date,"period":fy,"fiscal_year":fy,"value":val})
            add_series("annual_cpi_"+region.lower().replace(" ","_")+"__"+re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_"),
                       region+" "+label,unit,"Annual",obs,path.name,
                       "Annual CPI series; base year 2023/24=100. Inflation rates are NRB-published annual percentage changes.")
    wb.close()

def read_monthly_prices():
    path=ROOT/"raw"/"Price-Monthly-1.xlsx"
    if not path.exists(): warnings.append("Monthly price workbook is missing."); return
    wb=load_workbook(path,read_only=True,data_only=True)
    # Monthly salary and wage rate index: fiscal-year labels and mid-month rows.
    if "SWRI" in wb.sheetnames:
        ws=wb["SWRI"]; current_fy=None
        specs=[(3,"Overall salary and wage rate index","Index"),(5,"Salary index","Index"),(7,"Wage rate index","Index"),
               (9,"Agricultural wage rate index","Index"),(11,"Industrial wage rate index","Index"),(13,"Construction wage rate index","Index"),
               (4,"Overall salary and wage rate index change","Percent"),(6,"Salary index change","Percent"),(8,"Wage rate index change","Percent"),
               (10,"Agricultural wage rate index change","Percent"),(12,"Industrial wage rate index change","Percent"),(14,"Construction wage rate index change","Percent")]
        by={c:[] for c,_,_ in specs}
        for r in range(7,ws.max_row+1):
            fy=clean(ws.cell(r,1).value)
            if fy_start(fy): current_fy=fy
            month=month_num(ws.cell(r,2).value)
            if not current_fy or not month: continue
            start=fy_start(current_fy); year=start if month>=8 else start+1
            date=f"{year:04d}-{month:02d}-15"
            for c,_,_ in specs:
                val=number(ws.cell(r,c).value)
                if val is not None: by[c].append({"date":date,"period":date[:7],"fiscal_year":current_fy,"value":val})
        for c,label,unit in specs:
            add_series("monthly_swri__"+re.sub(r"[^a-z0-9]+","_",label.lower()).strip("_"),label,unit,"Monthly",by[c],path.name,
                       "NRB Salary and Wage Rate Index, base year 2004/05=100. Published monthly index or percentage change.")
    wb.close()

\ndef main():
    for p in [ROOT/"raw"]: p.mkdir(parents=True,exist_ok=True)
    read_gdp(); read_annual_national_accounts(); read_annual_cpi(); read_monthly_prices(); read_monetary(); read_monetary_detail(); read_monthly_statistics(); read_gbo(); read_bop()
    payload={"title":"Nepal Macroeconomic Database","version":1,
        "generated_utc":datetime.now(timezone.utc).isoformat(),
        "sources":[{"name":"Nepal Rastra Bank","url":"https://www.nrb.org.np/","workbooks":["Quarterly-GDP-2081-82Q2.xlsx","National-Accounts.xlsx","Consumer-Price-Index-1.xlsx","Price-Monthly-1.xlsx","Monetary-survey-DDD.xlsx","Government-budgetary-operation.xlsx","Balance-of-Payments-BPM6.xlsx"]}],
        "series":series,"catalog":catalog,"warnings":warnings,
        "methodology":{"fiscal_and_bop":"Cumulative observations are differenced within each fiscal year to estimate monthly flows. First month of each fiscal year equals the first cumulative observation. Negative monthly revisions are retained.","gdp":"Quarterly observations retain NRB-published seasonally unadjusted values and year-on-year growth rates. No seasonal adjustment is applied.","monetary":"Monthly values and NRB-reported year-on-year growth rates are retained as published.","units":"NPR million unless specified; percentage indicators are in percent."}}
    OUT.write_text(json.dumps(payload,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    print(f"Built {OUT}: {len(series)} series, {sum(len(x['observations']) for x in series.values()):,} observations")
    for w in warnings: print("WARNING:",w)
    if not series: raise SystemExit("No series were generated. Check NRB workbook availability and layouts.")
if __name__=="__main__": main()
