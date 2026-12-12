import type { DependencyReference } from './dependency.types.js';

export type VerificationStatus = 'passed' | 'failed' | 'errored' | 'cancelled';
export type VerificationCaseStatus = 'passed' | 'failed' | 'skipped' | 'todo';

export interface VerificationCounts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
}

export interface VerificationScope {
  kind: 'repository' | 'files';
  fileIds: readonly string[];
  ruleIds: readonly string[];
  ruleFingerprints?: Readonly<Record<string, string>>;
  nodeId: string | undefined;
  membershipFingerprint?: string;
  memberCount?: number;
  label: string | undefined;
}

export interface VerificationCase {
  id: string;
  title: string;
  fileId: string;
  status: VerificationCaseStatus;
  startLine?: number;
  endLine?: number;
  durationMs?: number;
  evidenceLinkId?: string;
  expected?: string;
  observed?: string;
  assertion?: string;
}

/** Optional import-only batching. Cthru flattens these into VerificationRecord.testCases. */
export type VerificationCaseChunks = readonly (readonly VerificationCase[])[];

export interface VerificationRecordImport {
  testCases?: readonly VerificationCase[];
  testCaseChunks?: VerificationCaseChunks;
}

export interface VerificationRecord {
  schemaVersion: 1;
  id: string;
  repositoryId: string;
  snapshotRevision: string;
  command: string;
  status: VerificationStatus;
  scope: VerificationScope;
  summary?: string;
  sourceUrl?: string;
  sourceCommit?: string;
  counts?: VerificationCounts;
  testCases: readonly VerificationCase[];
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  exitCode?: number;
  importedAt: string;
  importedStateRevision: string;
  staleRuleIds?: readonly string[];
  untrackedRuleIds?: readonly string[];
  staleSnapshot?: boolean;
  staleMembership?: boolean;
  stale?: boolean;
}

export interface VerificationContext {
  repositoryId: string;
  snapshotRevision: string;
  stateRevision: string;
  fileIds: ReadonlySet<string>;
  ruleIds: ReadonlySet<string>;
  ruleFingerprints?: ReadonlyMap<string, string>;
  resolveNodeFileIds(nodeId: string): readonly string[] | null;
  fingerprintFileIds?(fileIds: readonly string[]): string;
  fileLineCounts?: ReadonlyMap<string, number>;
  resolveEvidenceLink?(id: string): object | null;
}

export interface DesignVerificationDetail {
  refId?: string;
  originalIds?: string[];
  expectedIds?: string[];
}

export interface DesignVerificationResult {
  id?: string;
  status?: string;
  reason?: string;
  detail?: string;
  referenceIds?: string[];
  evidence?: {
    referenceIds?: string[];
    baselineReferenceIds?: string[];
    missingReferenceIds?: string[];
    missingPreservedReferenceIds?: string[];
  };
  details?: DesignVerificationDetail[];
}

export interface DependencyDesignChange {
  id?: string;
  kind?: string;
  refIds?: string[];
  sourceId?: string | null;
  targetId?: string | null;
  preserve?: string;
  description?: string;
}

export interface DependencyDesign {
  bindings?: Record<string, string>;
  changes?: DependencyDesignChange[];
  modules?: Array<{ id: string; name: string }>;
}

export interface DependencyReconciliation {
  refs?: Record<string, { status?: string; id?: string }>;
}

export interface ComparableDependencyReference extends DependencyReference {
  id: string;
  preserve?: string | string[];
}

export interface DependencyComparisonEntry {
  reference?: ComparableDependencyReference;
  ref?: ComparableDependencyReference;
  id?: string;
  selectionId?: string;
  baselineSelection?: boolean;
  currentLabel?: string;
  sourceId?: string | null;
  targetId?: string | null;
  [key: string]: unknown;
}

export interface DependencyVerificationPresentation {
  status: string;
  label: string;
  reason?: string;
  resultId?: string;
}

export interface DependencyComparisonRow {
  id: string;
  reference: ComparableDependencyReference;
  operation: string;
  detail: string;
  current: string;
  proposed: string;
  status: string;
  preserve: string;
  changeId: string | null;
  verification: DependencyVerificationPresentation;
}
