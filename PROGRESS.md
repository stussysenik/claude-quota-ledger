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
