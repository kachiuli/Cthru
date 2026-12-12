import type { SelectionEvidenceReference } from './selection.types.js';

export interface ReviewEvidenceReference extends SelectionEvidenceReference {
  startLine: number;
}

export type ReviewSectionName =
  | 'changes'
  | 'dependencies'
  | 'interpretations'
  | 'rules'
  | 'findings'
  | 'tests'
  | 'executions'
  | 'workflows'
  | 'requests'
  | 'endorsements';

export interface ReviewCoverage {
  inventoriedFiles?: number;
  parsedFiles?: number;
  excludedFiles?: number;
  unsupportedFiles?: number;
  skippedByLimit?: number;
  skippedByError?: number;
  partialParsedFiles?: number;
  unresolvedInternal?: number;
  unresolvedConfig?: number;
  uncertainConditionalReferences?: number;
  uncertainModuleLoads?: number;
  computedReferences?: number;
  inventoryTruncated?: boolean;
}

export interface ReviewOutcome {
  title?: string;
  status?: string;
  runId?: string;
  nameOnly?: boolean;
  stale?: boolean;
}

export interface ReviewStep {
  title?: string;
  status?: string;
}

export interface ReviewResult {
  title?: string;
  evidenceStatus?: string;
  status?: string;
}

export interface ReviewRowSummary {
  title: string | undefined;
  detail: string;
}

export interface ReviewRowData {
  id?: string;
  title?: string;
  message?: string;
  question?: string;
  from?: string;
  to?: string;
  detail?: string;
  requirement?: string;
  description?: string;
  basis?: string;
  assessment?: string;
  uncertainty?: string;
  reason?: string;
  decision?: string;
  outcome?: string;
  answerStatus?: string;
  answer?: string;
  archived?: boolean;
  selectionStatus?: string;
  status?: string;
  stale?: boolean;
  statuses?: readonly string[];
  reviewer?: string;
  reasons?: readonly string[];
  inputs?: string | readonly string[];
  outputs?: string | readonly string[];
  effects?: string | readonly string[];
  errors?: string | readonly string[];
  evidence?: readonly ReviewEvidenceReference[];
  testCase?: string;
  outcomeCount?: number;
  outcomes?: readonly ReviewOutcome[];
  steps?: readonly ReviewStep[];
  results?: readonly ReviewResult[];
  supersedes?: string;
  gaps?: readonly string[];
}

export interface ReviewPage {
  total: number;
  offset: number;
  items: ReviewRowData[];
}

export interface ReviewGitItem {
  path: string;
  previousPath?: string;
  status: string;
}

export interface ReviewGitPage {
  baseCommit: string;
  total: number;
  items: readonly ReviewGitItem[];
}

export interface ReviewDesignResult {
  id?: string;
  title?: string;
  status?: string;
  reason?: string;
  evidence?: { citations?: readonly ReviewEvidenceReference[] };
  assessment?: { evidence?: readonly ReviewEvidenceReference[] };
}

export interface ReviewDesign {
  evidenceVerdict?: { status?: string };
  summary: { implemented: number; total: number };
  results: readonly ReviewDesignResult[];
  acceptanceChecks?: readonly ReviewDesignResult[];
}

export interface ReviewExcerpt {
  fileId?: string;
  path?: string;
  startLine: number;
  text?: string;
}

export interface ChangeReviewReport {
  repositoryName: string;
  snapshotRevision: string;
  selection: { title: string; warning?: string };
  baseline?: { revision: string; settingsChanged?: boolean } | null;
  coverage: ReviewCoverage;
  sections: Record<ReviewSectionName, ReviewPage>;
  git?: ReviewGitPage;
  design?: ReviewDesign | null;
  excerptCount?: number;
  excerpts?: readonly ReviewExcerpt[];
}
