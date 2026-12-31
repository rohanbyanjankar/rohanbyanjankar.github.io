#!/usr/bin/env python3
"""Start the Observatory's update jobs: on the schedule an administrator set, and when one asks for a run now.

Runs every ten minutes in GitHub Actions (.github/workflows/update-scheduler.yml). For each job in
config/update-jobs.json it works out the latest time the job should have started. If no run has begun since
then, and none is running, it starts the job's workflow. The schedule in the file applies until an
administrator saves another on the Administrator page (table observatory_jobs). "Run now" requests are rows
of observatory_run_requests.

Only workflows named in config/update-jobs.json can be started; nothing in the database is ever run as code.
If the database cannot be read the schedule in the file is used, so the site keeps updating.

Environment: GITHUB_TOKEN, GITHUB_REPOSITORY; optional SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DRY_RUN=yes.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

NEPAL = timezone(timedelta(hours=5, minutes=45))
FREQUENCIES = ("every_3_hours", "every_6_hours", "twice_daily", "daily", "every_2_days", "weekly", "paused")
TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
REQUEST_LIFE = timedelta(hours=6)          # a "run now" request not picked up in this time is dropped
CONFIG = Path(__file__).resolve().parent.parent / "config" / "update-jobs.json"


# ------------------------------------------------------------------ schedule arithmetic
def clean_setting(job: dict, row: dict | None) -> dict:
    """The job's schedule: the file's, overridden by a valid row from the database."""
    out = {"frequency": job.get("frequency", "daily"), "at": job.get("at", "07:15"), "at2": job.get("at2"),
           "weekday": int(job.get("weekday", 0)), "changed": None}
    if not row:
        return out
    if row.get("frequency") in FREQUENCIES:
        out["frequency"] = row["frequency"]
    if TIME.match(str(row.get("at_time") or "")):
        out["at"] = row["at_time"]
    if TIME.match(str(row.get("at_time_2") or "")):
        out["at2"] = row["at_time_2"]
    try:
        if 0 <= int(row.get("weekday")) <= 6:
            out["weekday"] = int(row["weekday"])
    except (TypeError, ValueError):
        pass
    out["changed"] = parse_time(row.get("updated_at"))
    return out


def at(day: date, hhmm: str) -> datetime:
    hours, minutes = (int(x) for x in hhmm.split(":"))
    return datetime(day.year, day.month, day.day, hours, minutes, tzinfo=NEPAL)


def day_slots(setting: dict, day: date) -> list[datetime]:
    """The times, on one Nepali calendar day, at which the job should start."""
    frequency, first = setting["frequency"], at(day, setting["at"])
    if frequency == "paused":
        return []
    if frequency in ("every_3_hours", "every_6_hours"):
        step = 3 if frequency == "every_3_hours" else 6
        return [x for x in (first + timedelta(hours=step * k) for k in range(-24 // step, 24 // step + 1)) if x.date() == day]
    if frequency == "twice_daily":
        second = at(day, setting["at2"]) if setting.get("at2") else first + timedelta(hours=12)
        return sorted(x for x in (first, second) if x.date() == day)
    if frequency == "every_2_days":
        return [first] if day.toordinal() % 2 == 0 else []
    if frequency == "weekly":
        return [first] if day.weekday() == setting["weekday"] else []
    return [first]


def latest_slot(setting: dict, now: datetime) -> datetime | None:
    today = now.astimezone(NEPAL).date()
    past = [x for back in range(0, 9) for x in day_slots(setting, today - timedelta(days=back)) if x <= now]
    return max(past) if past else None


def next_slot(setting: dict, now: datetime) -> datetime | None:
    today = now.astimezone(NEPAL).date()
    ahead = [x for forward in range(0, 9) for x in day_slots(setting, today + timedelta(days=forward)) if x > now]
    return min(ahead) if ahead else None


def is_due(setting: dict, now: datetime, last_started: datetime | None) -> tuple[bool, datetime | None]:
    """True when a start time has passed and no run has begun since. Start times from before the schedule was
    last changed are left alone, so saving a new schedule never starts a run by itself."""
    slot = latest_slot(setting, now)
    if slot is None:
        return False, None
    if setting.get("changed") and slot < setting["changed"]:
        return False, slot
    return (last_started is None or last_started < slot), slot


def parse_time(text) -> datetime | None:
    if not text:
        return None
    try:
        value = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def nepal(moment: datetime | None) -> str:
    return moment.astimezone(NEPAL).strftime("%d %b %Y, %H:%M") if moment else "never"


# ------------------------------------------------------------------ GitHub and the database
def call(method: str, url: str, headers: dict, body=None, timeout: int = 30):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        text = response.read().decode("utf-8", "replace")
        return json.loads(text) if text.strip() else None


class GitHub:
    def __init__(self, repository: str, token: str):
        self.base = f"https://api.github.com/repos/{repository}"
        self.web = f"https://github.com/{repository}"
        self.headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "observatory-update-scheduler"}

    def latest_run(self, workflow: str) -> dict | None:
        runs = call("GET", f"{self.base}/actions/workflows/{workflow}/runs?per_page=1", self.headers) or {}
        return (runs.get("workflow_runs") or [None])[0]

    def start(self, workflow: str) -> None:
        call("POST", f"{self.base}/actions/workflows/{workflow}/dispatches", {**self.headers, "Content-Type": "application/json"}, {"ref": "main"})

    def page(self, workflow: str) -> str:
        return f"{self.web}/actions/workflows/{workflow}"


class Database:
    """The administrator's settings. Every method fails soft: the scheduler works without the database."""

    def __init__(self, url: str | None, key: str | None):
        self.ready = bool(url and key)
        self.installed = False
        self.base = (url or "").rstrip("/") + "/rest/v1/"
        self.headers = {"apikey": key or "", "Authorization": f"Bearer {key or ''}", "Content-Type": "application/json"}

    def _do(self, method: str, path: str, body=None, prefer: str = "return=minimal"):
        return call(method, self.base + path, {**self.headers, "Prefer": prefer}, body, timeout=20)

    def settings(self) -> dict:
        if not self.ready:
            print("Database: no connection details here; using the schedule in config/update-jobs.json.")
            return {}
        try:
            rows = self._do("GET", "observatory_jobs?select=job,frequency,at_time,at_time_2,weekday,updated_at") or []
            self.installed = True
            return {r["job"]: r for r in rows}
        except urllib.error.HTTPError as error:
            why = "the administrator tables are not installed yet" if error.code in (404, 400) else f"HTTP {error.code}"
            print(f"Database: schedule not read ({why}); using the schedule in config/update-jobs.json.")
        except Exception as error:                                   # noqa: BLE001 - never stop the updates
            print(f"Database: schedule not read ({type(error).__name__}); using the schedule in config/update-jobs.json.")
        return {}

    def requests(self) -> list[dict]:
        if not self.installed:
            return []
        try:
            return self._do("GET", "observatory_run_requests?status=eq.queued&select=id,job,requested_email,requested_at&order=requested_at.asc&limit=50") or []
        except Exception as error:                                   # noqa: BLE001
            print(f"Database: run requests not read ({type(error).__name__}).")
            return []

    def write(self, what: str, method: str, path: str, body, prefer: str = "return=minimal") -> None:
        if not self.installed or DRY:
            return
        try:
            self._do(method, path, body, prefer)
        except Exception as error:                                   # noqa: BLE001
            code = getattr(error, "code", "")
            print(f"Database: {what} not saved ({type(error).__name__} {code}).")

    def close_request(self, ids: list[int], status: str, note: str, link: str | None = None) -> None:
        listing = ",".join(str(int(i)) for i in ids)
        self.write("request status", "PATCH", f"observatory_run_requests?id=in.({listing})",
                   {"status": status, "note": note, "run_url": link, "handled_at": datetime.now(timezone.utc).isoformat()})

    def log(self, action: str, detail: dict) -> None:
        self.write("activity", "POST", "observatory_activity", {"actor_email": "scheduler", "action": action, "detail": detail})

    def heartbeat(self, value: dict) -> None:
        self.write("scheduler status", "POST", "observatory_settings?on_conflict=key",
                   {"key": "scheduler", "value": value, "updated_by": "scheduler", "updated_at": datetime.now(timezone.utc).isoformat()},
                   prefer="resolution=merge-duplicates,return=minimal")


DRY = os.environ.get("DRY_RUN", "").strip().lower() in ("yes", "true", "1")


def main() -> int:
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    jobs = {j["key"]: j for j in config["jobs"] if re.fullmatch(r"[a-z0-9._-]+\.yml", j.get("workflow", ""))}
    github = GitHub(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_TOKEN"])
    database = Database(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    now = datetime.now(timezone.utc)
    print(f"Update scheduler, {nepal(now)} Nepal time{' (dry run: nothing is started or saved)' if DRY else ''}")

    stored = database.settings()
    asked: dict[str, list[dict]] = {}
    for row in database.requests():
        requested = parse_time(row.get("requested_at"))
        if row.get("job") not in jobs:
            database.close_request([row["id"]], "skipped", "This update job does not exist.")
        elif requested and now - requested > REQUEST_LIFE:
            database.close_request([row["id"]], "expired", "The request waited more than six hours and was dropped.")
        else:
            asked.setdefault(row["job"], []).append(row)

    started, failed, lines, status = [], [], [], {}
    for key, job in jobs.items():
        setting = clean_setting(job, stored.get(key))
        try:
            run = github.latest_run(job["workflow"])
        except Exception as error:                                   # noqa: BLE001
            print(f"{job['label']}: the last run could not be read ({type(error).__name__} {getattr(error, 'code', '')}); left alone.")
            failed.append(key)
            continue
        last = parse_time(run.get("created_at")) if run else None
        running = bool(run) and run.get("status") != "completed"
        due, slot = is_due(setting, now, last)
        wanted = asked.get(key, [])
        reason = "requested" if wanted else "scheduled" if due else None
        state = "running" if running else (run or {}).get("conclusion") or "never run"
        status[key] = {"last_started": last.isoformat() if last else None, "state": state, "frequency": setting["frequency"],
                       "next": (next_slot(setting, now) or now).isoformat() if setting["frequency"] != "paused" else None}
        times = setting["at"] + (f" and {setting['at2']}" if setting["frequency"] == "twice_daily" and setting.get("at2") else "")
        line = f"{job['label']}: {setting['frequency'].replace('_', ' ')} at {times}, last run {nepal(last)} ({state})"
        if setting.get("changed"):
            line += f", schedule saved on the administrator page {nepal(setting['changed'])}"
        if reason and running:
            line += "; already running, not started again"
            if wanted:
                database.close_request([r["id"] for r in wanted], "started", "An update was already running.", run.get("html_url"))
        elif reason:
            who = ", ".join(sorted({r.get("requested_email") or "an administrator" for r in wanted}))
            line += f"; STARTING ({'asked for by ' + who if wanted else 'due since ' + nepal(slot)})"
            try:
                if not DRY:
                    github.start(job["workflow"])
                started.append({"job": key, "reason": reason})
                if wanted:
                    database.close_request([r["id"] for r in wanted], "started", "The update was started.", github.page(job["workflow"]))
                database.log("run_started", {"job": key, "reason": reason, "requested_by": who if wanted else None})
            except Exception as error:                               # noqa: BLE001
                line += f" -- could not be started ({type(error).__name__} {getattr(error, 'code', '')})"
                failed.append(key)
                if wanted:
                    database.close_request([r["id"] for r in wanted], "failed", "GitHub did not accept the start request.")
        else:
            line += "; nothing to do" if setting["frequency"] != "paused" else "; paused"
        lines.append(line)
        print(line)

    database.heartbeat({"checked_at": now.isoformat(), "started": started, "jobs": status})
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(f"### Update scheduler, {nepal(now)} Nepal time\n\n" + "\n".join(f"- {x}" for x in lines) + "\n")
    return 1 if failed else 0


WINDOW = timedelta(minutes=330)            # how far ahead of a start time the timer will wait for it
SCHEDULER = "update-scheduler.yml"


def timer() -> int:
    """Wait for the next start time and start the scheduler at that minute.

    GitHub starts timed workflows late in this repository, by hours at times. Whenever it does start this one (or a
    deployment of the site does) and a start time lies within the next five and a half hours, this waits for it and
    then starts the scheduler, so the updates begin at the minute set and not whenever GitHub next looks. While it
    waits it also passes on a "Run now" pressed on the Administrator page. With no start time in reach it ends at once.
    """
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    jobs = {j["key"]: j for j in config["jobs"] if re.fullmatch(r"[a-z0-9._-]+\.yml", j.get("workflow", ""))}
    github = GitHub(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_TOKEN"])
    database = Database(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    began = datetime.now(timezone.utc)
    limit, told, poked = began + WINDOW, None, None
    print(f"Update timer, {nepal(began)} Nepal time; it can wait until {nepal(limit)}")
    while True:
        now = datetime.now(timezone.utc)
        stored = database.settings()
        ahead = [x for x in (next_slot(clean_setting(job, stored.get(key)), now) for key, job in jobs.items()) if x]
        target = min(ahead) if ahead else None
        if database.requests() and (poked is None or now - poked > timedelta(minutes=10)):
            print(f"{nepal(now)}: an update was asked for on the Administrator page; starting the scheduler")
            if not DRY:
                github.start(SCHEDULER)
            poked = now
        if target is None or target > limit:
            print(f"The next start time ({nepal(target) if target else 'none: every job is paused'}) is out of reach of this run; ending.")
            return 0
        if target != told:
            print(f"Waiting for {nepal(target)}")
            told = target
        left = (target - now).total_seconds()
        if left > 150:
            time.sleep(120)                                         # the schedule is read again: it may be changed meanwhile
            continue
        time.sleep(max(0.0, left) + 5)
        print(f"{nepal(datetime.now(timezone.utc))}: start time reached; starting the scheduler")
        if not DRY:
            github.start(SCHEDULER)
        time.sleep(90)                                              # past the start time, so the same one is not found again


if __name__ == "__main__":
    sys.exit(timer() if "--timer" in sys.argv else main())
