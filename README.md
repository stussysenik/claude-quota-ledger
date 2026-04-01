# Claude Quota Ledger

This is a standalone local experiment for testing whether a tiny early Claude Code warmup changes the practical timing of Claude's session window.

## Purpose

The goal is not to guess how Claude's limits work. The goal is to collect local evidence:

- when a cheap warmup happened
- when later observation probes happened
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

The current scheduled pattern is created by `lib/ledger.ts`:
- warmup: `06:00`
- observe: `08:20`, `10:50`, `11:10`, `13:10`

## How it works

1. `launchd` wakes the script at a planned wall-clock slot.
2. The scheduler resolves the matching slot for the local timezone.
3. The script runs a stripped Claude probe.
4. The raw stream is saved.
5. The stream is normalized into SQLite and JSONL.
6. A dashboard snapshot is regenerated.

The probe path is in `ledger.ts`.
The normalized report is built in `ledger.ts`.

## What it stores

- `data/config.json`: experiment plan and schedule
- `data/ledger.sqlite`: normalized queryable store
- `data/runs.jsonl`: append-only run summaries
- `data/scheduler.jsonl`: append-only scheduler decisions
- `data/raw/YYYY-MM-DD/*.jsonl`: raw Claude stream events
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
- slot matching uses tolerance windows, not hard-coded one-off assumptions
- reports derive totals and recent events from SQLite each time
- reset timestamps are shown from Claude-emitted `resetsAt` values when they exist

What is not guessed:

- the script does not invent a hidden five-hour reset if Claude does not emit one
- the script does not assume the backend anchored the window unless a real event or repeated observation supports that

That is the correct posture. Backend-provided reset data is stronger than client-side speculation.

## Why not just read `/usage`

I tested this.

- In headless `--print` mode, `claude -p '/usage'` does not expose usage data reliably. It returns `Unknown skill: usage`.
- In a real TTY session, `/usage` is visible to the human, but the autocomplete-driven UI is brittle for unattended automation.

So `/usage` is useful as a manual cross-check, not as the autonomous source of truth right now.

The autonomous evidence stream is:

- raw `stream-json`
- `rate_limit_event`
- `result`
- scheduler timestamps

## Commands

```bash
cd ~/Desktop/claude-quota-ledger
bun run init
bun run doctor
bun run install
bun run status
bun run report
bun run open-dashboard
bun run probe -- manual
bun run extend -- 7
```

## Operator model

1. Let `launchd` run the scheduled warmups and observation probes.
2. Use Claude normally.
3. If Claude shows a visible limit banner, run `bun run probe -- manual` right then.
4. Check `bun run status` or open `data/dashboard.html`.
5. If you want more data, run `bun run extend -- 7` to append seven more treatment days.

## What the user should actually do

- Keep the Mac awake through the `06:00` warmup if you want that data point.
- Use `bun run status` for a quick health check.
- Use `bun run open-dashboard` for the easiest human view.
- Use `bun run report` if you want the full machine-readable state.
- Use `bun run probe -- manual` only when Claude visibly warns or blocks you.

## Privacy model

The repo ignores `data/` on purpose.

- code and docs can go to the private GitHub repo
- live evidence stays local by default
- sensitive run traces are not auto-pushed anywhere

If you later want to publish findings, export or sanitize the evidence intentionally.
