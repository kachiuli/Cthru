import type { DependencyReference } from '../dependency.types.js';

export type BrowserDetailKind = 'file' | 'symbol' | 'edge' | 'relationship' | 'role';

export interface StructuralSymbolRecord {
  id: string;
  name?: string;
  qualifiedName?: string;
  parentId?: string | null;
  kind?: string;
  startLine?: number;
  endLine?: number;
  [key: string]: unknown;
}

export interface StructuralFileRecord {
  id: string;
  path: string;
  componentId?: string;
  packageId?: string;
  supported?: boolean;
  readable?: boolean;
  size?: number;
  language?: string;
  analysisStatus?: string;
  purpose?: string;
  analysisComplete?: boolean;
  dependenciesConfigComplete?: boolean;
  symbols?: StructuralSymbolRecord[];
  exports?: unknown[];
  [key: string]: unknown;
}

export interface StructuralEdgeRecord extends DependencyReference {
  id: string;
  sourceId: string;
  resolution?: string;
  configContext?: {path?: string};
  conditionContext?: {selectionCertain?: boolean};
  configurationContextIncomplete?: boolean;
  dependencyDeclarationCandidates?: Array<{manifestPath?: string}>;
  moduleLoad?: 'runtime' | 'erased' | 'uncertain' | 'asset';
  reason?: string;
  [key: string]: unknown;
}

export interface StructuralSnapshot {
  revision: string;
  files: StructuralFileRecord[];
  edges: StructuralEdgeRecord[];
  [key: string]: unknown;
}

export interface AgentAnalysisRecords {
  evidenceLinks?: Array<{ nodeId?: string; kind?: string; testCase?: string }>;
  roles?: Array<Record<string, unknown> & {
    nodeId?: string;
    dependencies?: string[];
    consumers?: string[];
  }>;
  relationships?: Array<Record<string, unknown> & {
    sourceId?: string;
    targetId?: string;
    dependencies?: string[];
    consumers?: string[];
  }>;
  [key: string]: unknown;
}

export interface RuleRelationshipOverlap {
  ruleIds?: string[];
  fileIds?: string[];
  fileCount?: number;
  [key: string]: unknown;
}

export interface RuleRelationshipConflict {
  ruleIds?: string[];
  sourceFileIds?: string[];
  sourceFileCount?: number;
  targetFileIds?: string[];
  targetFileCount?: number;
  [key: string]: unknown;
}

export interface RuleRelationships {
  overlaps?: RuleRelationshipOverlap[];
  conflicts?: RuleRelationshipConflict[];
  potentialConflicts?: RuleRelationshipConflict[];
  [key: string]: unknown;
}

export interface WorkspaceStatePayload {
  repositoryId?: string;
  stateRevision?: string;
  snapshot: StructuralSnapshot | null;
  agentAnalysis?: AgentAnalysisRecords;
  relationships?: RuleRelationships;
  verificationRuns?: Array<Record<string, unknown> & { id?: string; testCases?: readonly import("../verification.types.js").VerificationCase[] }>;
  verificationHistory?: {
    total: number;
    returned: number;
    nextOffset: number | null;
    hasMore: boolean;
    limit: number;
  };
  [key: string]: unknown;
}

export interface BrowserDetailRequest {
  kind: BrowserDetailKind;
  id: string;
  revision: string;
}
