export type ExperimentPhase = "control" | "treatment";
export type ProbeKind = "warmup" | "observe" | "manual";
export type UsageSnapshotRole =
  | "pre_warmup"
  | "post_warmup"
  | "pre_target"
  | "post_target"
  | "manual";
export type ScheduledTaskKind = ProbeKind | "usage";

export type ExperimentDay = {
  date: string;
  phase: ExperimentPhase;
  notes?: string;
};

export type CleanProfileConfig = {
  model: string;
  prompt: string;
  settingSources: string;
  mcpConfig: {
    mcpServers: Record<string, never>;
  };
};

export type DynamicScheduleConfig = {
  targetResetTime: string;
  sessionWindowHours: number;
  observeOffsetsMinutes: number[];
  usageOffsetsMinutes: {
    preWarmup: number;
    postWarmup: number;
    preTarget: number;
    postTarget: number;
  };
};

export type ScheduleConfig = {
  warmupTimes: string[];
  observeTimes: string[];
  toleranceMinutes: number;
  dynamic: DynamicScheduleConfig;
};

export type LedgerConfig = {
  experimentName: string;
  timezone: string;
  dataDir: string;
  rootDir: string;
  cleanProfile: CleanProfileConfig;
  schedule: ScheduleConfig;
  days: ExperimentDay[];
};

export type LocalParts = {
  date: string;
  time: string;
  hour: number;
  minute: number;
};

export type ScheduledSlot = {
  date: string;
  time: string;
  kind: ScheduledTaskKind;
  phase: ExperimentPhase;
  label: string;
  usageRole?: UsageSnapshotRole | null;
};

export type StreamEventSummary = {
  sessionId?: string;
  model?: string;
  claudeCodeVersion?: string;
  totalCostUsd?: number;
  usage?: {
    inputTokens?: number;
    cacheCreationInputTokens?: number;
    cacheReadInputTokens?: number;
    outputTokens?: number;
  };
  rateLimit?: {
    status?: string;
    rateLimitType?: string;
    resetsAt?: number;
    utilization?: number;
    isUsingOverage?: boolean;
    surpassedThreshold?: number;
  };
};

export type BuildConfigOptions = {
  timeZone?: string;
  startDate?: string;
  controlDays?: number;
  treatmentDays?: number;
  targetResetTime?: string;
};

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

export function timeToMinutes(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

export function minutesToTime(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${pad2(hour)}:${pad2(minute)}`;
}

export function getLocalParts(date: Date, timeZone: string): LocalParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );

  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  const hour = Number(values.hour);
  const minute = Number(values.minute);

  return {
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
    hour,
    minute,
  };
}

export function shiftDateKey(
  dateKey: string,
  days: number,
  timeZone: string,
): string {
  const shifted = new Date(`${dateKey}T12:00:00`);
  shifted.setDate(shifted.getDate() + days);
  return getLocalParts(shifted, timeZone).date;
}

export function shiftDateTime(
  dateKey: string,
  time: string,
  offsetMinutes: number,
  timeZone: string,
): { date: string; time: string } {
  const nextMinutes = timeToMinutes(time) + offsetMinutes;
  const dayDelta = Math.floor(nextMinutes / 1440);
  const adjustedDate = shiftDateKey(dateKey, dayDelta, timeZone);
  return {
    date: adjustedDate,
    time: minutesToTime(nextMinutes),
  };
}

export function sortSlots(slots: ScheduledSlot[]): ScheduledSlot[] {
  return slots.sort((left, right) =>
    `${left.date}T${left.time}`.localeCompare(`${right.date}T${right.time}`),
  );
}

function defaultDynamicSchedule(targetResetTime = "11:00"): DynamicScheduleConfig {
  return {
    targetResetTime,
    sessionWindowHours: 5,
    observeOffsetsMinutes: [-160, -10, 10, 130],
    usageOffsetsMinutes: {
      preWarmup: -2,
      postWarmup: 2,
      preTarget: -2,
      postTarget: 2,
    },
  };
}

export function syncScheduleWithDynamic(config: LedgerConfig): LedgerConfig {
  const dynamic = {
    ...defaultDynamicSchedule(config.schedule?.dynamic?.targetResetTime),
    ...(config.schedule?.dynamic ?? {}),
    usageOffsetsMinutes: {
      ...defaultDynamicSchedule(config.schedule?.dynamic?.targetResetTime)
        .usageOffsetsMinutes,
      ...(config.schedule?.dynamic?.usageOffsetsMinutes ?? {}),
    },
  };

  const warmupTime = minutesToTime(
    timeToMinutes(dynamic.targetResetTime) - dynamic.sessionWindowHours * 60,
  );
  const observeTimes = dynamic.observeOffsetsMinutes.map((offset) =>
    minutesToTime(timeToMinutes(dynamic.targetResetTime) + offset),
  );

  return {
    ...config,
    schedule: {
      toleranceMinutes: config.schedule?.toleranceMinutes ?? 5,
      warmupTimes: [warmupTime],
      observeTimes,
      dynamic,
    },
  };
}

export function buildDefaultConfig(
  rootDir: string,
  now: Date = new Date(),
  options: BuildConfigOptions = {},
): LedgerConfig {
  const timeZone =
    options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const controlDays = Math.max(0, options.controlDays ?? 0);
  const treatmentDays = Math.max(1, options.treatmentDays ?? 7);
  const totalDays = controlDays + treatmentDays;
  const startDate =
    options.startDate ?? getLocalParts(addDays(now, 1), timeZone).date;
  const days: ExperimentDay[] = [];

  for (let index = 0; index < totalDays; index += 1) {
    const date =
      index === 0 ? startDate : shiftDateKey(startDate, index, timeZone);
    const phase: ExperimentPhase = index < controlDays ? "control" : "treatment";
    days.push({
      date,
      phase,
      notes:
        phase === "control"
          ? "No automated warmup. Observation plus /usage snapshots."
          : "Dynamic warmup plus /usage snapshots and observation probes.",
    });
  }

  return syncScheduleWithDynamic({
    experimentName: `claude-window-${days[0]?.date ?? "unknown"}`,
    timezone: timeZone,
    dataDir: `${rootDir}/data`,
    rootDir,
    cleanProfile: {
      model: "haiku",
      prompt: "Reply with exactly OK.",
      settingSources: "local",
      mcpConfig: {
        mcpServers: {},
      },
    },
    schedule: {
      warmupTimes: [],
      observeTimes: [],
      toleranceMinutes: 5,
      dynamic: defaultDynamicSchedule(options.targetResetTime),
    },
    days,
  });
}

export function getScheduledSlots(config: LedgerConfig): ScheduledSlot[] {
  const slots: ScheduledSlot[] = [];
  const warmupTime = config.schedule.warmupTimes[0] ?? minutesToTime(360);

  for (const day of config.days) {
    const targetTime = config.schedule.dynamic.targetResetTime;
    const usageOffsets = config.schedule.dynamic.usageOffsetsMinutes;

    if (day.phase === "treatment") {
      for (const time of config.schedule.warmupTimes) {
        slots.push({
          date: day.date,
          time,
          kind: "warmup",
          phase: day.phase,
          label: `${day.phase}:${day.date}:${time}:warmup`,
        });
      }

      for (const [usageRole, offset] of [
        ["pre_warmup", usageOffsets.preWarmup],
        ["post_warmup", usageOffsets.postWarmup],
      ] as const) {
        const shifted = shiftDateTime(day.date, warmupTime, offset, config.timezone);
        slots.push({
          date: shifted.date,
          time: shifted.time,
          kind: "usage",
          phase: day.phase,
          label: `${day.phase}:${shifted.date}:${shifted.time}:usage:${usageRole}`,
          usageRole,
        });
      }
    }

    for (const time of config.schedule.observeTimes) {
      slots.push({
        date: day.date,
        time,
        kind: "observe",
        phase: day.phase,
        label: `${day.phase}:${day.date}:${time}:observe`,
      });
    }

    for (const [usageRole, offset] of [
      ["pre_target", usageOffsets.preTarget],
      ["post_target", usageOffsets.postTarget],
    ] as const) {
      const shifted = shiftDateTime(day.date, targetTime, offset, config.timezone);
      slots.push({
        date: shifted.date,
        time: shifted.time,
        kind: "usage",
        phase: day.phase,
        label: `${day.phase}:${shifted.date}:${shifted.time}:usage:${usageRole}`,
        usageRole,
      });
    }
  }

  return sortSlots(slots);
}

export function resolveScheduledSlot(
  config: LedgerConfig,
  now: Date = new Date(),
): ScheduledSlot | null {
  const local = getLocalParts(now, config.timezone);
  const currentMinutes = local.hour * 60 + local.minute;

  for (const slot of getScheduledSlots(config)) {
    if (slot.date !== local.date) {
      continue;
    }

    const delta = Math.abs(timeToMinutes(slot.time) - currentMinutes);
    if (delta <= config.schedule.toleranceMinutes) {
      return slot;
    }
  }

  return null;
}

type RawStreamEvent = {
  type?: string;
  subtype?: string;
  session_id?: string;
  model?: string;
  claude_code_version?: string;
  total_cost_usd?: number;
  usage?: {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  };
  rate_limit_info?: {
    status?: string;
    rateLimitType?: string;
    resetsAt?: number;
    utilization?: number;
    isUsingOverage?: boolean;
    surpassedThreshold?: number;
  };
};

export function summarizeStreamEvents(
  events: RawStreamEvent[],
): StreamEventSummary {
  const summary: StreamEventSummary = {};

  for (const event of events) {
    if (event.type === "system" && event.subtype === "init") {
      summary.sessionId ??= event.session_id;
      summary.model ??= event.model;
      summary.claudeCodeVersion ??= event.claude_code_version;
    }

    if (event.type === "rate_limit_event" && event.rate_limit_info) {
      summary.rateLimit = {
        status: event.rate_limit_info.status,
        rateLimitType: event.rate_limit_info.rateLimitType,
        resetsAt: event.rate_limit_info.resetsAt,
        utilization: event.rate_limit_info.utilization,
        isUsingOverage: event.rate_limit_info.isUsingOverage,
        surpassedThreshold: event.rate_limit_info.surpassedThreshold,
      };
    }

    if (event.type === "result") {
      summary.sessionId ??= event.session_id;
      summary.totalCostUsd = event.total_cost_usd;
      summary.usage = {
        inputTokens: event.usage?.input_tokens,
        cacheCreationInputTokens: event.usage?.cache_creation_input_tokens,
        cacheReadInputTokens: event.usage?.cache_read_input_tokens,
        outputTokens: event.usage?.output_tokens,
      };
    }
  }

  return summary;
}
