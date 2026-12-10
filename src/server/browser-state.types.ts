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
  analysisComplete?: boolean;
  dependenciesConfigComplete?: boolean;
  symbols?: StructuralSymbolRecord[];
  exports?: unknown[];
  [key: string]: unknown;
}

export interface StructuralEdgeRecord {
  id: string;
  bindings?: Array<string | { imported?: string; name?: string; local?: string; typeOnly?: boolean }>;
  sourceId: string;
  targetId?: string;
  kind?: string;
  resolution?: string;
  typeOnly?: boolean;
  moduleLoad?: 'runtime' | 'erased' | 'uncertain';
  specifier?: string;
  line?: number;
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
  roles?: Array<Record<string, unknown>>;
  relationships?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface WorkspaceStatePayload {
  repositoryId?: string;
  stateRevision?: string;
  snapshot: StructuralSnapshot | null;
  agentAnalysis?: AgentAnalysisRecords;
  [key: string]: unknown;
}

export interface BrowserDetailRequest {
  kind: BrowserDetailKind;
  id: string;
  revision: string;
}
