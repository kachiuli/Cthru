export interface PotetoFinding {
  id: string;
  ruleId: string;
  fileId?: string;
  sourcePath: string;
  message?: string;
  reason?: string;
  status?: string;
  edgeId?: string | null;
  selectionId?: string;
  selectionKind?: "edge" | "file" | "rule";
  waiver?: {
    reason: string;
    owner?: string;
    approvedBy?: string;
    issue?: string;
    reviewAfter?: string;
  };
  waiverStatus?: "current" | "review-soon" | "review-overdue" | "review-date-not-set";
}

export interface PotetoConflict {
  ruleIds: string[];
  message: string;
  status?: "potential";
  exampleTargetPath?: string;
  targetSelectors?: string[];
  sourceFileIds?: string[];
  targetFileIds?: string[];
  externalTargets?: string[];
}

export interface PotetoPage<T> {
  items: T[];
  total: number;
  offset?: number;
  limit?: number;
  returned?: number;
  nextOffset?: number | null;
}

export interface PotetoMaintenanceResult {
  status: "failed" | "findings" | "incomplete" | "clear" | "not-evaluated" | "policy-conflict";
  exitCode: number;
  counts: Record<string, number>;
  confirmed: PotetoPage<PotetoFinding>;
  existing: PotetoPage<PotetoFinding>;
  introduced: PotetoPage<PotetoFinding>;
  resolved: PotetoPage<PotetoFinding>;
  uncertain: PotetoPage<PotetoFinding>;
  unresolved: PotetoPage<PotetoFinding>;
  incompleteSubjects: PotetoPage<PotetoFinding>;
  incompleteRules: PotetoPage<PotetoFinding>;
  waiversNeedingReview?: PotetoPage<PotetoFinding>;
  conflicts: PotetoPage<PotetoConflict>;
  potentialConflicts: PotetoPage<PotetoConflict>;
  sync?: {
    ok: boolean;
    files: Array<string | { path: string }>;
    warnings?: string[];
  };
  stateRevision: string;
  snapshotRevision: string;
  scanSettings?: { budgetMiB: number; maxFiles?: number; scope: string[] };
  scanSettingsSource?: { budgetMiB?: string; maxFiles?: string; scope?: string };
  rollout?: {
    stage: "candidate" | "advisory" | "new" | "all";
    promotionReady: boolean;
    next: "advisory" | "new" | "all" | null;
    reasons: string[];
    steps: Array<{
      id: "candidate" | "advisory" | "new" | "all";
      status: "complete" | "current" | "future";
    }>;
  };
}

const statuses = new Set(["failed", "findings", "incomplete", "clear", "not-evaluated", "policy-conflict"]);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function page<T>(value: unknown, label: string): PotetoPage<T> {
  if (!record(value) || !Array.isArray(value.items) || !Number.isSafeInteger(value.total))
    throw new TypeError(`Maintenance ${label} must be a bounded page.`);
  return value as unknown as PotetoPage<T>;
}

/** Validate the server result once before the renderer uses policy decisions. */
export function maintenancePresentation(value: unknown): PotetoMaintenanceResult {
  if (!record(value) || typeof value.status !== "string" || !statuses.has(value.status))
    throw new TypeError("Maintenance result has an unsupported status.");
  if (!record(value.counts) || !Number.isSafeInteger(value.exitCode))
    throw new TypeError("Maintenance result is missing its counts or exit meaning.");
  for (const count of Object.values(value.counts))
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
      throw new TypeError("Maintenance counts must be non-negative integers.");
  const result = {
    ...value,
    confirmed: page<PotetoFinding>(value.confirmed, "confirmed findings"),
    existing: page<PotetoFinding>(value.existing, "accepted findings"),
    introduced: page<PotetoFinding>(value.introduced, "new findings"),
    resolved: page<PotetoFinding>(value.resolved, "resolved findings"),
    uncertain: page<PotetoFinding>(value.uncertain, "uncertain findings"),
    unresolved: page<PotetoFinding>(value.unresolved, "unresolved findings"),
    incompleteSubjects: page<PotetoFinding>(value.incompleteSubjects, "incomplete subjects"),
    incompleteRules: page<PotetoFinding>(value.incompleteRules ?? { items: [], total: 0 }, "incomplete rules"),
    waiversNeedingReview: page<PotetoFinding>(value.waiversNeedingReview ?? { items: [], total: 0 }, "exceptions needing review"),
    conflicts: page<PotetoConflict>(value.conflicts, "rule conflicts"),
    potentialConflicts: page<PotetoConflict>(value.potentialConflicts ?? { items: [], total: 0 }, "potential conflicts"),
  } as unknown as PotetoMaintenanceResult;
  return result;
}
