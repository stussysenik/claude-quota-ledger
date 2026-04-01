#!/usr/bin/env bun

import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import {
  buildDefaultConfig,
  getLocalParts,
  getScheduledSlots,
  resolveScheduledSlot,
  shiftDateKey,
  summarizeStreamEvents,
  type ExperimentPhase,
  type LedgerConfig,
  type ProbeKind,
  type ScheduledSlot,
} from "./lib/ledger";

const rootDir = import.meta.dir;
const dataDir = join(rootDir, "data");
const configPath = join(dataDir, "config.json");
const dbPath = join(dataDir, "ledger.sqlite");
const rawDir = join(dataDir, "raw");
const runsJsonlPath = join(dataDir, "runs.jsonl");
const schedulerJsonlPath = join(dataDir, "scheduler.jsonl");
const dashboardJsonPath = join(dataDir, "dashboard.json");
const dashboardHtmlPath = join(dataDir, "dashboard.html");
const cleanWorkspaceDir = join(dataDir, "workspace");

type InitOptions = {
  reset: boolean;
  controlDays?: number;
  treatmentDays?: number;
  startDate?: string;
  timeZone?: string;
};

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function ensureCleanWorkspace(): void {
  ensureDir(cleanWorkspaceDir);
  ensureDir(join(cleanWorkspaceDir, ".claude"));
}

function readConfig(): LedgerConfig {
  if (!existsSync(configPath)) {
    throw new Error(
      `Missing config at ${configPath}. Run \`bun run init\` first.`,
    );
  }

  return JSON.parse(readFileSync(configPath, "utf8")) as LedgerConfig;
}

function writeConfig(config: LedgerConfig): void {
  ensureDir(dataDir);
  writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function openDb(): Database {
  ensureDir(dataDir);
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      run_id TEXT PRIMARY KEY,
      run_kind TEXT NOT NULL,
      phase TEXT,
      slot_label TEXT,
      observed_at_utc TEXT NOT NULL,
      observed_at_unix_ms INTEGER NOT NULL,
      observed_local_date TEXT NOT NULL,
      observed_local_time TEXT NOT NULL,
      timezone TEXT NOT NULL,
      host TEXT NOT NULL,
      claude_path TEXT NOT NULL,
      command_json TEXT NOT NULL,
      exit_code INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      session_id TEXT,
      model TEXT,
      claude_code_version TEXT,
      total_cost_usd REAL,
      input_tokens INTEGER,
      cache_creation_input_tokens INTEGER,
      cache_read_input_tokens INTEGER,
      output_tokens INTEGER,
      rate_limit_status TEXT,
      rate_limit_type TEXT,
      resets_at INTEGER,
      utilization REAL,
      is_using_overage INTEGER,
      surpassed_threshold REAL,
      raw_path TEXT NOT NULL,
      stderr_path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      observed_at_utc TEXT NOT NULL,
      observed_at_unix_ms INTEGER NOT NULL,
      event_type TEXT,
      event_subtype TEXT,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduler_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      observed_at_utc TEXT NOT NULL,
      observed_at_unix_ms INTEGER NOT NULL,
      observed_local_date TEXT NOT NULL,
      observed_local_time TEXT NOT NULL,
      timezone TEXT NOT NULL,
      status TEXT NOT NULL,
      slot_label TEXT,
      slot_phase TEXT,
      slot_kind TEXT,
      detail_json TEXT NOT NULL
    );
  `);
  return db;
}

function appendJsonl(path: string, value: unknown): void {
  ensureDir(dirname(path));
  appendFileSync(path, `${JSON.stringify(value)}\n`);
}

function getClaudePath(): string {
  const claudePath = Bun.which("claude");
  if (!claudePath) {
    throw new Error("`claude` was not found in PATH.");
  }
  return claudePath;
}

function getRunPaths(runId: string, config: LedgerConfig): {
  rawPath: string;
  stderrPath: string;
} {
  const local = getLocalParts(new Date(), config.timezone);
  const dayDir = join(rawDir, local.date);
  ensureDir(dayDir);
  return {
    rawPath: join(dayDir, `${runId}.jsonl`),
    stderrPath: join(dayDir, `${runId}.stderr.log`),
  };
}

function buildClaudeArgs(config: LedgerConfig): string[] {
  return [
    "-p",
    "--verbose",
    "--output-format",
    "stream-json",
    "--tools",
    "",
    "--no-session-persistence",
    "--model",
    config.cleanProfile.model,
    "--setting-sources",
    config.cleanProfile.settingSources,
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify(config.cleanProfile.mcpConfig),
    "--",
    config.cleanProfile.prompt,
  ];
}

function parseJsonLines(rawText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];

  for (const line of rawText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    try {
      events.push(JSON.parse(trimmed) as Record<string, unknown>);
    } catch {
      events.push({
        type: "parse_error",
        raw_line: trimmed,
      });
    }
  }

  return events;
}

function booleanToInteger(value: boolean | undefined): number | null {
  if (value === true) {
    return 1;
  }
  if (value === false) {
    return 0;
  }
  return null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function coerceEpochMs(value: number | null): number | null {
  if (!value) {
    return null;
  }
  return value > 1_000_000_000_000 ? value : value * 1000;
}

function formatEpochForTimeZone(
  value: number | null,
  timeZone: string,
): string | null {
  const epochMs = coerceEpochMs(value);
  if (!epochMs) {
    return null;
  }
  const date = new Date(epochMs);
  const parts = getLocalParts(date, timeZone);
  return `${parts.date} ${parts.time} ${timeZone}`;
}

function currentSlotKey(config: LedgerConfig, now: Date = new Date()): string {
  const local = getLocalParts(now, config.timezone);
  return `${local.date}T${local.time}`;
}

function getNextSlots(
  config: LedgerConfig,
  limit: number,
  now: Date = new Date(),
): ScheduledSlot[] {
  const key = currentSlotKey(config, now);
  return getScheduledSlots(config)
    .filter((slot) => `${slot.date}T${slot.time}` >= key)
    .slice(0, limit);
}

function getLaunchAgentLabel(config: LedgerConfig): string {
  return `com.s3nik.${config.experimentName}.claude-quota-ledger`;
}

function getLaunchAgentPath(config: LedgerConfig): string {
  return join(
    homedir(),
    "Library",
    "LaunchAgents",
    `${getLaunchAgentLabel(config)}.plist`,
  );
}

function launchAgentLoaded(config: LedgerConfig): boolean {
  const result = Bun.spawnSync({
    cmd: ["launchctl", "list"],
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}\n${result.stderr.toString()}`;
  return output.includes(getLaunchAgentLabel(config));
}

function renderLaunchdPlist(config: LedgerConfig): string {
  const programArgs = [process.execPath, join(rootDir, "ledger.ts"), "scheduled"];
  const startCalendarIntervals = getScheduledSlots(config)
    .map((slot) => {
      const [year, month, day] = slot.date.split("-").map(Number);
      const [hour, minute] = slot.time.split(":").map(Number);
      return `
        <dict>
          <key>Year</key><integer>${year}</integer>
          <key>Month</key><integer>${month}</integer>
          <key>Day</key><integer>${day}</integer>
          <key>Hour</key><integer>${hour}</integer>
          <key>Minute</key><integer>${minute}</integer>
        </dict>`;
    })
    .join("\n");

  const programArgsXml = programArgs
    .map((value) => `<string>${value}</string>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${getLaunchAgentLabel(config)}</string>
    <key>ProgramArguments</key>
    <array>
${programArgsXml}
    </array>
    <key>WorkingDirectory</key>
    <string>${rootDir}</string>
    <key>RunAtLoad</key>
    <false/>
    <key>StandardOutPath</key>
    <string>${join(dataDir, "launchd.stdout.log")}</string>
    <key>StandardErrorPath</key>
    <string>${join(dataDir, "launchd.stderr.log")}</string>
    <key>StartCalendarInterval</key>
    <array>
${startCalendarIntervals}
    </array>
  </dict>
</plist>`;
}

function getAuthStatus(): unknown {
  const claudePath = getClaudePath();
  const authStatus = Bun.spawnSync({
    cmd: [claudePath, "auth", "status", "--json"],
    stdout: "pipe",
    stderr: "pipe",
  });

  if (authStatus.exitCode === 0) {
    return JSON.parse(authStatus.stdout.toString());
  }

  return {
    exitCode: authStatus.exitCode,
    stderr: authStatus.stderr.toString(),
  };
}

function recordSchedulerEvent(
  db: Database,
  config: LedgerConfig,
  status: string,
  slot: ScheduledSlot | null,
  detail: Record<string, unknown>,
): void {
  const now = new Date();
  const local = getLocalParts(now, config.timezone);
  const observedAtUtc = now.toISOString();
  const observedAtUnixMs = now.getTime();
  const event = {
    observedAtUtc,
    observedAtUnixMs,
    observedLocalDate: local.date,
    observedLocalTime: local.time,
    timezone: config.timezone,
    status,
    slotLabel: slot?.label ?? null,
    slotPhase: slot?.phase ?? null,
    slotKind: slot?.kind ?? null,
    detail,
  };

  db
    .query(
      `
        INSERT INTO scheduler_events (
          observed_at_utc,
          observed_at_unix_ms,
          observed_local_date,
          observed_local_time,
          timezone,
          status,
          slot_label,
          slot_phase,
          slot_kind,
          detail_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    )
    .run(
      observedAtUtc,
      observedAtUnixMs,
      local.date,
      local.time,
      config.timezone,
      status,
      slot?.label ?? null,
      slot?.phase ?? null,
      slot?.kind ?? null,
      JSON.stringify(detail),
    );

  appendJsonl(schedulerJsonlPath, event);
}

function buildReport(config: LedgerConfig, db: Database): Record<string, unknown> {
  const now = new Date();
  const localNow = getLocalParts(now, config.timezone);
  const elapsedSlotCount = getScheduledSlots(config).filter(
    (slot) => `${slot.date}T${slot.time}` <= `${localNow.date}T${localNow.time}`,
  ).length;

  const totals = db
    .query<
      never,
      {
        runs: number;
        total_cost_usd: number | null;
        scheduled_runs: number;
        manual_runs: number;
      }
    >(
      `
        SELECT
          COUNT(*) AS runs,
          ROUND(COALESCE(SUM(total_cost_usd), 0), 6) AS total_cost_usd,
          SUM(CASE WHEN slot_label IS NOT NULL THEN 1 ELSE 0 END) AS scheduled_runs,
          SUM(CASE WHEN run_kind = 'manual' THEN 1 ELSE 0 END) AS manual_runs
        FROM runs
      `,
    )
    .get();

  const byKind = db
    .query<
      never,
      {
        run_kind: string;
        runs: number;
        total_cost_usd: number | null;
      }
    >(
      `
        SELECT
          run_kind,
          COUNT(*) AS runs,
          ROUND(COALESCE(SUM(total_cost_usd), 0), 6) AS total_cost_usd
        FROM runs
        GROUP BY run_kind
        ORDER BY run_kind
      `,
    )
    .all();

  const byPhase = db
    .query<
      never,
      {
        phase: string;
        runs: number;
      }
    >(
      `
        SELECT
          COALESCE(phase, 'adhoc') AS phase,
          COUNT(*) AS runs
        FROM runs
        GROUP BY COALESCE(phase, 'adhoc')
        ORDER BY phase
      `,
    )
    .all();

  const byDay = db
    .query<
      never,
      {
        observed_local_date: string;
        runs: number;
        total_cost_usd: number | null;
        warmups: number;
        observes: number;
        manuals: number;
      }
    >(
      `
        SELECT
          observed_local_date,
          COUNT(*) AS runs,
          ROUND(COALESCE(SUM(total_cost_usd), 0), 6) AS total_cost_usd,
          SUM(CASE WHEN run_kind = 'warmup' THEN 1 ELSE 0 END) AS warmups,
          SUM(CASE WHEN run_kind = 'observe' THEN 1 ELSE 0 END) AS observes,
          SUM(CASE WHEN run_kind = 'manual' THEN 1 ELSE 0 END) AS manuals
        FROM runs
        GROUP BY observed_local_date
        ORDER BY observed_local_date
      `,
    )
    .all();

  const lastRun = db
    .query<
      never,
      {
        run_id: string;
        run_kind: string;
        phase: string | null;
        slot_label: string | null;
        observed_at_utc: string;
        observed_local_date: string;
        observed_local_time: string;
        total_cost_usd: number | null;
        rate_limit_type: string | null;
        rate_limit_status: string | null;
        resets_at: number | null;
        raw_path: string;
      }
    >(
      `
        SELECT
          run_id,
          run_kind,
          phase,
          slot_label,
          observed_at_utc,
          observed_local_date,
          observed_local_time,
          total_cost_usd,
          rate_limit_type,
          rate_limit_status,
          resets_at,
          raw_path
        FROM runs
        ORDER BY observed_at_unix_ms DESC
        LIMIT 1
      `,
    )
    .get();

  const recentRateEvents = db
    .query<
      never,
      {
        observed_at_utc: string;
        observed_local_date: string;
        observed_local_time: string;
        run_kind: string;
        phase: string | null;
        rate_limit_status: string | null;
        rate_limit_type: string | null;
        resets_at: number | null;
        utilization: number | null;
      }
    >(
      `
        SELECT
          observed_at_utc,
          observed_local_date,
          observed_local_time,
          run_kind,
          phase,
          rate_limit_status,
          rate_limit_type,
          resets_at,
          utilization
        FROM runs
        WHERE rate_limit_type IS NOT NULL
        ORDER BY observed_at_unix_ms DESC
        LIMIT 12
      `,
    )
    .all()
    .map((event) => ({
      ...event,
      resets_at_local: formatEpochForTimeZone(event.resets_at, config.timezone),
    }));

  const recentSchedulerEvents = db
    .query<
      never,
      {
        observed_at_utc: string;
        observed_local_date: string;
        observed_local_time: string;
        status: string;
        slot_label: string | null;
      }
    >(
      `
        SELECT
          observed_at_utc,
          observed_local_date,
          observed_local_time,
          status,
          slot_label
        FROM scheduler_events
        ORDER BY observed_at_unix_ms DESC
        LIMIT 12
      `,
    )
    .all();

  const fiveHourEvents = recentRateEvents.filter(
    (event) => event.rate_limit_type === "five_hour",
  );

  const usefulness =
    fiveHourEvents.length > 0
      ? {
          status: "direct_evidence_present",
          message:
            "The ledger has seen at least one five-hour rate-limit event. Compare reset times on warmup days against your working window.",
          scheduledSlotsElapsed: elapsedSlotCount,
          scheduledRunsRecorded: totals?.scheduled_runs ?? 0,
        }
      : {
          status: "collecting",
          message:
            "No five-hour rate-limit event has been captured yet. Keep the scheduler running and trigger a manual probe when Claude shows a visible limit banner.",
          scheduledSlotsElapsed: elapsedSlotCount,
          scheduledRunsRecorded: totals?.scheduled_runs ?? 0,
        };

  return {
    experimentName: config.experimentName,
    timezone: config.timezone,
    now: {
      observedAtUtc: now.toISOString(),
      observedAtUnixMs: now.getTime(),
      observedLocalDate: localNow.date,
      observedLocalTime: localNow.time,
    },
    dataPaths: {
      rootDir,
      dataDir,
      configPath,
      dbPath,
      rawDir,
      dashboardJsonPath,
      dashboardHtmlPath,
    },
    launchAgent: {
      label: getLaunchAgentLabel(config),
      plistPath: getLaunchAgentPath(config),
      loaded: launchAgentLoaded(config),
    },
    totals,
    byKind,
    byPhase,
    plannedDays: config.days,
    nextSlots: getNextSlots(config, 10),
    lastRun: lastRun
      ? {
          ...lastRun,
          resets_at_local: formatEpochForTimeZone(
            lastRun.resets_at,
            config.timezone,
          ),
        }
      : null,
    byDay,
    recentRateEvents,
    recentSchedulerEvents,
    usefulness,
    commands: {
      status: "bun run status",
      report: "bun run report",
      openDashboard: "bun run open-dashboard",
      manualProbe: "bun run probe -- manual",
      extend: "bun run extend -- 7",
    },
  };
}

function renderTable(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
): string {
  const head = headers
    .map((header) => `<th>${escapeHtml(String(header))}</th>`)
    .join("");
  const body = rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell) => `<td>${escapeHtml(cell == null ? "" : String(cell))}</td>`)
          .join("")}</tr>`,
    )
    .join("");

  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function renderDashboardHtml(report: Record<string, unknown>): string {
  const nextSlots = (report.nextSlots as ScheduledSlot[]) ?? [];
  const plannedDays =
    (report.plannedDays as Array<{ date: string; phase: string; notes?: string }>) ??
    [];
  const byDay =
    (report.byDay as Array<Record<string, string | number | null>>) ?? [];
  const recentRateEvents =
    (report.recentRateEvents as Array<Record<string, string | number | null>>) ?? [];
  const commands = report.commands as Record<string, string>;
  const totals = report.totals as Record<string, string | number | null>;
  const usefulness = report.usefulness as Record<string, string | number>;
  const lastRun = report.lastRun as Record<string, string | number | null> | null;
  const now = report.now as Record<string, string | number>;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Claude Quota Ledger</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f5f1e8;
        --panel: #fffdf7;
        --ink: #1d231f;
        --muted: #56615b;
        --border: #d6cec0;
        --accent: #0b5d3b;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "Iowan Old Style", "Palatino Linotype", serif;
        background:
          radial-gradient(circle at top left, rgba(11, 93, 59, 0.08), transparent 32%),
          linear-gradient(180deg, #f8f5ee 0%, var(--bg) 100%);
        color: var(--ink);
      }
      main {
        max-width: 1100px;
        margin: 0 auto;
        padding: 28px 20px 48px;
      }
      h1, h2 {
        margin: 0 0 12px;
        font-weight: 700;
      }
      p {
        margin: 0 0 12px;
        color: var(--muted);
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 14px;
        margin: 20px 0 28px;
      }
      .card, section {
        background: rgba(255, 253, 247, 0.9);
        border: 1px solid var(--border);
        border-radius: 16px;
        padding: 16px;
        box-shadow: 0 18px 40px rgba(40, 33, 20, 0.05);
      }
      .label {
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--muted);
      }
      .value {
        font-size: 28px;
        line-height: 1.1;
        margin-top: 8px;
      }
      section {
        margin-top: 18px;
      }
      table {
        width: 100%;
        border-collapse: collapse;
      }
      th, td {
        padding: 10px 8px;
        text-align: left;
        border-bottom: 1px solid var(--border);
        vertical-align: top;
      }
      th {
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--muted);
      }
      code, pre {
        font-family: "SFMono-Regular", "SF Mono", Menlo, monospace;
      }
      pre {
        overflow: auto;
        padding: 12px;
        border-radius: 12px;
        background: #f1ecdf;
        border: 1px solid var(--border);
      }
      .command-list {
        display: grid;
        gap: 8px;
      }
      .command {
        background: #f1ecdf;
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 10px 12px;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Claude Quota Ledger</h1>
      <p>Local-only evidence for whether a small morning warmup shifts the useful session window.</p>
      <p>Updated at ${escapeHtml(String(now.observedAtUtc))} UTC. Local clock: ${escapeHtml(
        `${String(now.observedLocalDate)} ${String(now.observedLocalTime)}`,
      )}.</p>

      <div class="grid">
        <div class="card">
          <div class="label">Total Runs</div>
          <div class="value">${escapeHtml(String(totals.runs ?? 0))}</div>
        </div>
        <div class="card">
          <div class="label">Total Cost USD</div>
          <div class="value">${escapeHtml(String(totals.total_cost_usd ?? 0))}</div>
        </div>
        <div class="card">
          <div class="label">Scheduled Runs</div>
          <div class="value">${escapeHtml(String(totals.scheduled_runs ?? 0))}</div>
        </div>
        <div class="card">
          <div class="label">Evidence Status</div>
          <div class="value" style="font-size:20px">${escapeHtml(String(usefulness.status ?? "unknown"))}</div>
        </div>
      </div>

      <section>
        <h2>Usefulness</h2>
        <p>${escapeHtml(String(usefulness.message ?? ""))}</p>
      </section>

      <section>
        <h2>Next Slots</h2>
        ${renderTable(
          ["Date", "Time", "Kind", "Phase", "Label"],
          nextSlots.map((slot) => [
            slot.date,
            slot.time,
            slot.kind,
            slot.phase,
            slot.label,
          ]),
        )}
      </section>

      <section>
        <h2>Plan</h2>
        ${renderTable(
          ["Date", "Phase", "Notes"],
          plannedDays.map((day) => [day.date, day.phase, day.notes]),
        )}
      </section>

      <section>
        <h2>Runs By Day</h2>
        ${renderTable(
          ["Date", "Runs", "Warmups", "Observes", "Manuals", "Cost USD"],
          byDay.map((day) => [
            day.observed_local_date,
            day.runs,
            day.warmups,
            day.observes,
            day.manuals,
            day.total_cost_usd,
          ]),
        )}
      </section>

      <section>
        <h2>Recent Rate Events</h2>
        ${renderTable(
          ["Local", "Kind", "Phase", "Type", "Status", "Reset Local", "Utilization"],
          recentRateEvents.map((event) => [
            `${event.observed_local_date ?? ""} ${event.observed_local_time ?? ""}`,
            event.run_kind,
            event.phase,
            event.rate_limit_type,
            event.rate_limit_status,
            event.resets_at_local,
            event.utilization,
          ]),
        )}
      </section>

      <section>
        <h2>Last Run</h2>
        <pre>${escapeHtml(JSON.stringify(lastRun, null, 2))}</pre>
      </section>

      <section>
        <h2>Commands</h2>
        <div class="command-list">
          ${Object.entries(commands)
            .map(
              ([name, command]) =>
                `<div class="command"><strong>${escapeHtml(name)}</strong><br /><code>${escapeHtml(command)}</code></div>`,
            )
            .join("")}
        </div>
      </section>
    </main>
  </body>
</html>`;
}

function writeDashboardArtifacts(
  config: LedgerConfig,
  db: Database,
): Record<string, unknown> {
  const report = buildReport(config, db);
  writeFileSync(dashboardJsonPath, JSON.stringify(report, null, 2));
  writeFileSync(dashboardHtmlPath, renderDashboardHtml(report));
  return report;
}

function runProbe(kind: ProbeKind, slot: ScheduledSlot | null = null): void {
  const config = readConfig();
  const db = openDb();
  const claudePath = getClaudePath();
  ensureCleanWorkspace();

  const startedAt = new Date();
  const runId = randomUUID();
  const local = getLocalParts(startedAt, config.timezone);
  const paths = getRunPaths(runId, config);
  const args = buildClaudeArgs(config);

  const result = Bun.spawnSync({
    cmd: [claudePath, ...args],
    cwd: cleanWorkspaceDir,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  });

  const endedAt = new Date();
  const durationMs = endedAt.getTime() - startedAt.getTime();
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  const exitCode = result.exitCode ?? 1;
  const observedAtUtc = startedAt.toISOString();
  const observedAtUnixMs = startedAt.getTime();

  writeFileSync(paths.rawPath, stdout);
  writeFileSync(paths.stderrPath, stderr);

  const parsedEvents = parseJsonLines(stdout);
  const summary = summarizeStreamEvents(parsedEvents as never);

  db
    .query(
      `
        INSERT INTO runs (
          run_id,
          run_kind,
          phase,
          slot_label,
          observed_at_utc,
          observed_at_unix_ms,
          observed_local_date,
          observed_local_time,
          timezone,
          host,
          claude_path,
          command_json,
          exit_code,
          duration_ms,
          session_id,
          model,
          claude_code_version,
          total_cost_usd,
          input_tokens,
          cache_creation_input_tokens,
          cache_read_input_tokens,
          output_tokens,
          rate_limit_status,
          rate_limit_type,
          resets_at,
          utilization,
          is_using_overage,
          surpassed_threshold,
          raw_path,
          stderr_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    )
    .run(
      runId,
      kind,
      slot?.phase ?? null,
      slot?.label ?? null,
      observedAtUtc,
      observedAtUnixMs,
      local.date,
      local.time,
      config.timezone,
      hostname(),
      claudePath,
      JSON.stringify([claudePath, ...args]),
      exitCode,
      durationMs,
      summary.sessionId ?? null,
      summary.model ?? null,
      summary.claudeCodeVersion ?? null,
      summary.totalCostUsd ?? null,
      summary.usage?.inputTokens ?? null,
      summary.usage?.cacheCreationInputTokens ?? null,
      summary.usage?.cacheReadInputTokens ?? null,
      summary.usage?.outputTokens ?? null,
      summary.rateLimit?.status ?? null,
      summary.rateLimit?.rateLimitType ?? null,
      summary.rateLimit?.resetsAt ?? null,
      summary.rateLimit?.utilization ?? null,
      booleanToInteger(summary.rateLimit?.isUsingOverage),
      summary.rateLimit?.surpassedThreshold ?? null,
      paths.rawPath,
      paths.stderrPath,
    );

  const eventInsert = db.query(
    `
      INSERT INTO events (
        run_id,
        observed_at_utc,
        observed_at_unix_ms,
        event_type,
        event_subtype,
        payload_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `,
  );

  for (const event of parsedEvents) {
    eventInsert.run(
      runId,
      observedAtUtc,
      observedAtUnixMs,
      typeof event.type === "string" ? event.type : null,
      typeof event.subtype === "string" ? event.subtype : null,
      JSON.stringify(event),
    );
  }

  appendJsonl(runsJsonlPath, {
    runId,
    runKind: kind,
    phase: slot?.phase ?? null,
    slotLabel: slot?.label ?? null,
    observedAtUtc,
    observedAtUnixMs,
    observedLocalDate: local.date,
    observedLocalTime: local.time,
    timezone: config.timezone,
    host: hostname(),
    exitCode,
    durationMs,
    sessionId: summary.sessionId ?? null,
    model: summary.model ?? null,
    claudeCodeVersion: summary.claudeCodeVersion ?? null,
    totalCostUsd: summary.totalCostUsd ?? null,
    usage: summary.usage ?? null,
    rateLimit: summary.rateLimit ?? null,
    rawPath: paths.rawPath,
    stderrPath: paths.stderrPath,
  });

  const report = writeDashboardArtifacts(config, db);

  if (stderr.trim()) {
    console.error(stderr.trim());
  }

  console.log(
    JSON.stringify(
      {
        runId,
        runKind: kind,
        phase: slot?.phase ?? null,
        slotLabel: slot?.label ?? null,
        exitCode,
        durationMs,
        sessionId: summary.sessionId ?? null,
        totalCostUsd: summary.totalCostUsd ?? null,
        rateLimit: summary.rateLimit ?? null,
        rawPath: paths.rawPath,
        dashboardHtmlPath,
        usefulness: report.usefulness,
      },
      null,
      2,
    ),
  );
}

function printDoctor(): void {
  const config = existsSync(configPath) ? readConfig() : null;
  console.log(
    JSON.stringify(
      {
        claudePath: Bun.which("claude") ?? null,
        bunPath: process.execPath,
        rootDir,
        dataDir,
        configExists: existsSync(configPath),
        dbExists: existsSync(dbPath),
        authStatus: getAuthStatus(),
        launchAgent: config
          ? {
              label: getLaunchAgentLabel(config),
              plistPath: getLaunchAgentPath(config),
              loaded: launchAgentLoaded(config),
            }
          : null,
      },
      null,
      2,
    ),
  );
}

function printStatus(): void {
  const config = readConfig();
  const db = openDb();
  const report = writeDashboardArtifacts(config, db);
  console.log(
    JSON.stringify(
      {
        experimentName: report.experimentName,
        now: report.now,
        launchAgent: report.launchAgent,
        nextSlots: report.nextSlots,
        lastRun: report.lastRun,
        usefulness: report.usefulness,
        dataPaths: report.dataPaths,
      },
      null,
      2,
    ),
  );
}

function printReport(): void {
  const config = readConfig();
  const db = openDb();
  const report = writeDashboardArtifacts(config, db);
  console.log(JSON.stringify(report, null, 2));
}

function printDashboard(): void {
  const config = readConfig();
  const db = openDb();
  writeDashboardArtifacts(config, db);
  console.log(
    JSON.stringify(
      {
        dashboardJsonPath,
        dashboardHtmlPath,
      },
      null,
      2,
    ),
  );
}

function openDashboard(): void {
  const config = readConfig();
  const db = openDb();
  writeDashboardArtifacts(config, db);
  const result = Bun.spawnSync({ cmd: ["open", dashboardHtmlPath] });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString() || "Failed to open dashboard.");
  }
  console.log(
    JSON.stringify(
      {
        opened: true,
        dashboardHtmlPath,
      },
      null,
      2,
    ),
  );
}

function installLaunchd(): void {
  const config = readConfig();
  ensureDir(dataDir);

  const plistPath = getLaunchAgentPath(config);
  ensureDir(dirname(plistPath));
  writeFileSync(plistPath, renderLaunchdPlist(config));

  Bun.spawnSync({ cmd: ["launchctl", "unload", plistPath], stderr: "ignore" });
  const load = Bun.spawnSync({ cmd: ["launchctl", "load", plistPath] });
  if (load.exitCode !== 0) {
    throw new Error(load.stderr.toString() || "Failed to load launchd agent.");
  }

  console.log(
    JSON.stringify(
      {
        installed: true,
        plistPath,
        label: getLaunchAgentLabel(config),
        nextSlots: getNextSlots(config, 10),
      },
      null,
      2,
    ),
  );
}

function uninstallLaunchd(): void {
  const config = readConfig();
  const plistPath = getLaunchAgentPath(config);

  Bun.spawnSync({ cmd: ["launchctl", "unload", plistPath], stderr: "ignore" });
  if (existsSync(plistPath)) {
    unlinkSync(plistPath);
  }

  console.log(
    JSON.stringify(
      {
        uninstalled: true,
        plistPath,
      },
      null,
      2,
    ),
  );
}

function parseInitOptions(args: string[]): InitOptions {
  const options: InitOptions = { reset: false };

  for (const arg of args) {
    if (arg === "--reset") {
      options.reset = true;
      continue;
    }
    if (arg.startsWith("--control-days=")) {
      options.controlDays = Number(arg.split("=")[1]);
      continue;
    }
    if (arg.startsWith("--treatment-days=")) {
      options.treatmentDays = Number(arg.split("=")[1]);
      continue;
    }
    if (arg.startsWith("--start-date=")) {
      options.startDate = arg.split("=")[1];
      continue;
    }
    if (arg.startsWith("--timezone=")) {
      options.timeZone = arg.split("=")[1];
    }
  }

  return options;
}

function initExperiment(options: InitOptions): void {
  ensureDir(dataDir);
  ensureDir(rawDir);
  ensureCleanWorkspace();

  if (existsSync(configPath) && !options.reset) {
    const config = readConfig();
    const db = openDb();
    const report = writeDashboardArtifacts(config, db);
    console.log(
      JSON.stringify(
        {
          initialized: false,
          reason: "existing config found; pass --reset to rebuild",
          configPath,
          experimentName: config.experimentName,
          nextSlots: report.nextSlots,
        },
        null,
        2,
      ),
    );
    return;
  }

  const config = buildDefaultConfig(rootDir, new Date(), {
    timeZone: options.timeZone,
    startDate: options.startDate,
    controlDays: options.controlDays ?? 0,
    treatmentDays: options.treatmentDays ?? 7,
  });

  writeConfig(config);
  rmSync(dbPath, { force: true });
  rmSync(runsJsonlPath, { force: true });
  rmSync(schedulerJsonlPath, { force: true });
  rmSync(dashboardJsonPath, { force: true });
  rmSync(dashboardHtmlPath, { force: true });
  openDb().close();
  const db = openDb();
  writeDashboardArtifacts(config, db);

  console.log(
    JSON.stringify(
      {
        initialized: true,
        configPath,
        config,
      },
      null,
      2,
    ),
  );
}

function appendExperimentDays(
  config: LedgerConfig,
  extraDays: number,
  phase: ExperimentPhase,
): LedgerConfig {
  if (extraDays < 1) {
    throw new Error("extend requires a positive day count.");
  }

  const lastDate =
    config.days.at(-1)?.date ?? getLocalParts(new Date(), config.timezone).date;
  const notes =
    phase === "control"
      ? "No automated warmup. Observation only."
      : "Warmup plus observation probes.";

  for (let index = 1; index <= extraDays; index += 1) {
    config.days.push({
      date: shiftDateKey(lastDate, index, config.timezone),
      phase,
      notes,
    });
  }

  return config;
}

function extendExperiment(args: string[]): void {
  const amount = Number(args[0] ?? "0");
  const phaseArg = args[1];
  const phase: ExperimentPhase =
    phaseArg === "control" || phaseArg === "treatment"
      ? phaseArg
      : "treatment";
  const config = appendExperimentDays(readConfig(), amount, phase);
  writeConfig(config);

  if (existsSync(getLaunchAgentPath(config))) {
    installLaunchd();
  }

  const db = openDb();
  const report = writeDashboardArtifacts(config, db);
  console.log(
    JSON.stringify(
      {
        extended: true,
        phase,
        daysAdded: amount,
        lastPlannedDay: config.days.at(-1) ?? null,
        nextSlots: report.nextSlots,
      },
      null,
      2,
    ),
  );
}

function runScheduled(): void {
  const config = readConfig();
  const db = openDb();
  const slot = resolveScheduledSlot(config);

  if (!slot) {
    recordSchedulerEvent(db, config, "skip", null, {
      reason: "no matching slot within tolerance",
    });
    writeDashboardArtifacts(config, db);
    console.log(
      JSON.stringify(
        {
          skipped: true,
          reason: "no matching slot within tolerance",
        },
        null,
        2,
      ),
    );
    return;
  }

  recordSchedulerEvent(db, config, "run", slot, {
    reason: "matched scheduled slot",
  });
  runProbe(slot.kind, slot);
}

function printUsage(): void {
  console.error(
    [
      "Usage:",
      "  bun ledger.ts init [--reset] [--control-days=N] [--treatment-days=N] [--start-date=YYYY-MM-DD] [--timezone=Area/City]",
      "  bun ledger.ts doctor",
      "  bun ledger.ts probe [warmup|observe|manual]",
      "  bun ledger.ts scheduled",
      "  bun ledger.ts status",
      "  bun ledger.ts report",
      "  bun ledger.ts dashboard",
      "  bun ledger.ts open-dashboard",
      "  bun ledger.ts extend <days> [control|treatment]",
      "  bun ledger.ts install-launchd",
      "  bun ledger.ts uninstall-launchd",
    ].join("\n"),
  );
}

function main(): void {
  const [command, ...rest] = Bun.argv.slice(2);

  switch (command) {
    case "init":
      initExperiment(parseInitOptions(rest));
      return;
    case "doctor":
      printDoctor();
      return;
    case "probe": {
      const kindArg = rest.find((value) =>
        value === "warmup" || value === "observe" || value === "manual",
      );
      const kind =
        kindArg === "warmup" || kindArg === "observe" || kindArg === "manual"
          ? kindArg
          : "manual";
      runProbe(kind);
      return;
    }
    case "scheduled":
      runScheduled();
      return;
    case "status":
      printStatus();
      return;
    case "report":
      printReport();
      return;
    case "dashboard":
      printDashboard();
      return;
    case "open-dashboard":
      openDashboard();
      return;
    case "extend":
      extendExperiment(rest);
      return;
    case "install-launchd":
      installLaunchd();
      return;
    case "uninstall-launchd":
      uninstallLaunchd();
      return;
    default:
      printUsage();
      process.exitCode = 1;
  }
}

main();
