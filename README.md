# Claude Quota Ledger

This is a standalone local experiment for testing whether a tiny early Claude Code warmup changes the practical timing of Claude's session window.

## Purpose

The goal is not to guess how Claude's limits work. The goal is to collect local evidence:

- when a cheap warmup happened
- when later observation probes happened
- what `/usage` showed immediately before and after the critical moments
- what Claude itself emitted as rate-limit metadata
- whether those resets line up with a more useful work window

This exists because anecdotal advice is weak. A local ledger with timestamps, raw events, and repeatable scheduling is stronger.

## Why this shape

- Local only. No webhook endpoint, no hosted workflow runner, no extra database outside your machine.
- Least privilege. The probe strips MCP, disables slash commands, disables session persistence, and uses one cheap Haiku prompt.
- Append-only evidence. Every run writes raw JSONL, normalized JSONL, SQLite rows, and a local dashboard.
- Extendable. You can add more treatment or control days without rebuilding the project.
- Private by default. The repo ignores `data/` so local auth-adjacent evidence and usage traces stay on your machine.

This is the minimal zero-trust option: one machine, one user, one scheduler, one ledger.

## What runs automatically

Yes. Once installed, the user LaunchAgent calls `ledger.ts` on a calendar schedule.

The live plist is:
- `~/Library/LaunchAgents/com.s3nik.claude-window-2026-04-02.claude-quota-ledger.plist`

The current scheduled pattern is created dynamically from a target reset time in `lib/ledger.ts`.

Current default target:
- target reset: `11:00`
- expected warmup: `06:00`
- usage snapshots: `05:58`, `06:02`, `10:58`, `11:02`
- observe probes: `08:20`, `10:50`, `11:10`, `13:10`

## How it works

1. `launchd` wakes the script at a planned wall-clock slot.
2. The scheduler resolves the matching slot for the local timezone.
3. The script runs either a stripped Claude probe or an automated PTY `/usage` snapshot.
4. The raw stream or raw terminal transcript is saved.
5. The result is normalized into SQLite and JSONL.
6. A dashboard snapshot is regenerated.

The probe path is in `ledger.ts`.
The `/usage` PTY capture path is also in `ledger.ts`.
The normalized report and theory assessment are built in `ledger.ts`.

## What it stores

- `data/config.json`: experiment plan and schedule
- `data/ledger.sqlite`: normalized queryable store
- `data/runs.jsonl`: append-only run summaries
- `data/usage_snapshots.jsonl`: append-only `/usage` snapshot summaries
- `data/scheduler.jsonl`: append-only scheduler decisions
- `data/raw/YYYY-MM-DD/*.jsonl`: raw Claude stream events
- `data/usage/YYYY-MM-DD/*`: raw terminal captures and parsed `/usage` JSON
- `data/dashboard.html`: local browser dashboard
- `data/dashboard.json`: machine-readable report snapshot

Each run records:

- UTC timestamp
- local timestamp
- Unix milliseconds
- run kind
- planned phase
- session ID
- Claude Code version
- token usage
- total cost
- any rate-limit event emitted by Claude Code

## The math

The experiment should be dynamic where the data is real, and conservative where it is not.

What is dynamic now:

- next scheduled slots are computed from the local timezone and current time
- warmup time is derived from `target reset - 5 hours`
- observe times are derived from offsets around the target reset
- `/usage` snapshots are scheduled around warmup and target reset boundaries
- slot matching uses tolerance windows, not hard-coded one-off assumptions
- reports derive totals and recent events from SQLite each time
- reset timestamps are shown from Claude-emitted `resetsAt` values when they exist

What is not guessed:

- the script does not invent a hidden five-hour reset if Claude does not emit one
- the script does not assume the backend anchored the window unless a real event or repeated observation supports that

That is the correct posture. Backend-provided reset data is stronger than client-side speculation.

## `/usage` automation

I tested two paths:

- headless `claude -p '/usage'`: not reliable, it returns `Unknown skill: usage`
- PTY automation with `expect`: works on this machine

So the autonomous evidence stream is now:

- raw `stream-json`
- `rate_limit_event`
- `result`
- scheduler timestamps
- automated `/usage` PTY snapshots

## Commands

```bash
cd ~/Desktop/claude-quota-ledger
bun run init
bun run doctor
bun run install
bun run usage
bun run status
bun run report
bun run open-dashboard
bun run probe -- manual
bun run retime -- 11:00
bun run extend -- 7
```

## Operator model

1. Let `launchd` run the scheduled warmups, `/usage` snapshots, and observation probes.
2. Use Claude normally.
3. If Claude shows a visible limit banner, run `bun run probe -- manual` right then.
4. Check `bun run status` or open `data/dashboard.html`.
5. If you want a different target reset time, run `bun run retime -- 12:00`.
6. If you want more data, run `bun run extend -- 7` to append seven more treatment days.

## What the user should actually do

- Keep the Mac awake through the `06:00` warmup if you want that data point.
- Use `bun run status` for a quick health check.
- Use `bun run usage` to take an immediate `/usage` snapshot.
- Use `bun run open-dashboard` for the easiest human view.
- Use `bun run report` if you want the full machine-readable state.
- Use `bun run probe -- manual` only when Claude visibly warns or blocks you.

## Privacy model

The repo ignores `data/` on purpose.

- code and docs can go to the private GitHub repo
- live evidence stays local by default
- sensitive run traces are not auto-pushed anywhere

If you later want to publish findings, export or sanitize the evidence intentionally.
