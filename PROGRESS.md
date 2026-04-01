# Progress

This file records build and experiment milestones with hyperdata timestamps.

## Timestamp format

- `utc`: ISO 8601 UTC timestamp
- `local`: Europe/Prague wall clock
- `unix_ms`: Unix epoch milliseconds

## Timeline

### 2026-04-01

| utc | local | unix_ms | event | artifact | notes |
| --- | --- | ---: | --- | --- | --- |
| 2026-04-01T15:58:35.600Z | 2026-04-01 17:58 CEST | 1775059115600 | standalone project initialized | `data/config.json` | Dedicated Desktop project created and schedule generated. |
| 2026-04-01T15:59:27.229Z | 2026-04-01 17:59 CEST | 1775059167229 | bootstrap warmup probe recorded | `data/raw/2026-04-01/85ff3e04-cce5-404a-b765-9dcee6ba155c.jsonl` | Captured a `seven_day` warning, not a `five_hour` reset. |
| 2026-04-01T15:59:48.591Z | 2026-04-01 17:59 CEST | 1775059188591 | status/report snapshot regenerated | `data/dashboard.html` | Dashboard and machine-readable report aligned with the first recorded run. |
| 2026-04-01T16:42:59Z | 2026-04-01 18:42 CEST | 1775061779000 | repo hardening pass | `README.md`, `PROGRESS.md`, `.gitignore` | Added purpose, math model, autonomy explanation, and private-repo hygiene. |
| 2026-04-01T16:44:57Z | 2026-04-01 18:44 CEST | 1775061897000 | private remote created and push completed | `https://github.com/stussysenik/claude-quota-ledger` | GitHub repo is private, branch is `main`, and the local LaunchAgent remained loaded after publication. |
| 2026-04-01T17:15:46Z | 2026-04-01 19:15 CEST | 1775063746000 | dynamic schedule model activated | `data/config.json` | Warmup and observe windows are now derived from a target reset time of `11:00` with scheduled `/usage` checkpoints at `05:58`, `06:02`, `10:58`, and `11:02`. |
| 2026-04-01T17:20:41Z | 2026-04-01 19:20 CEST | 1775064041149 | automated `/usage` capture verified | `data/usage/2026-04-01/24eba4ec-82a0-4926-93da-155d685061d8.json` | PTY automation captured the live session reset as `9pm (Europe/Prague)` and weekly reset as `Apr 4 at 6pm (Europe/Prague)`. |
| 2026-04-01T17:21:16Z | 2026-04-01 19:21 CEST | 1775064076484 | launch agent reinstalled with dynamic slots | `~/Library/LaunchAgents/com.s3nik.claude-window-2026-04-02.claude-quota-ledger.plist` | The active scheduler now includes pre/post warmup and pre/post target `/usage` checkpoints in addition to the probe runs. |

## Current state

- Dedicated folder: `~/Desktop/claude-quota-ledger`
- Automatic scheduler: active user LaunchAgent
- Next planned warmup: 2026-04-02 06:00 Europe/Prague
- Current evidence state: collecting
- Current direct five-hour evidence: none yet

## Interpretation notes

- A weekly warning is useful context but does not prove the five-hour anchoring claim.
- The first meaningful success condition is a captured `five_hour` `rate_limit_event`.
- A manual probe during a visible Claude limit is more valuable than another quiet low-usage probe.
