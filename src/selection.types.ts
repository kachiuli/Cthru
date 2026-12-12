export interface SelectionEvidenceReference {
  fileId: string;
  startLine?: number;
  endLine?: number;
}

export interface SelectionSymbol {
  id: string;
  aliases?: readonly string[];
  startLine?: number;
  endLine?: number;
}

export interface SelectionFile {
  id: string;
  path: string;
  symbols?: readonly SelectionSymbol[];
}

export interface SelectionArea {
  id: string;
  fileIds?: readonly string[];
}

export interface SelectionConnectionRecord {
  id?: string;
  sourceId?: string | null;
  targetId?: string | null;
  source?: string | null;
  target?: string | null;
  members?: readonly string[];
  fileIds?: readonly string[];
  supportingFileIds?: readonly string[];
  evidence?: readonly SelectionEvidenceReference[];
  startLine?: number;
  endLine?: number;
}

export interface SelectionEdge extends SelectionConnectionRecord {
  id: string;
  sourceId: string;
  targetId?: string | null;
}

export interface SelectionRelationship extends SelectionConnectionRecord {
  id: string;
}

export interface SelectionSnapshot {
  files?: readonly SelectionFile[];
  components?: readonly SelectionArea[];
  packages?: readonly SelectionArea[];
  edges?: readonly SelectionEdge[];
}

export interface SelectionAnalysis {
  groups?: readonly SelectionArea[];
  relationships?: readonly SelectionRelationship[];
}

export interface Selection {
  kind: string;
  id: string;
  relationship?: SelectionRelationship;
  edge?: SelectionEdge;
  record?: SelectionConnectionRecord;
  file?: SelectionFile;
  fileIds?: readonly string[];
  symbol?: SelectionSymbol;
  members?: readonly string[];
}

export interface RelevantRecord extends SelectionConnectionRecord {
  nodeId?: string;
  ruleId?: string;
  stale?: boolean;
}

export interface EvidenceLink extends RelevantRecord {
  nodeId: string;
}

export type FilesForNode = (nodeId: string | null | undefined) => readonly string[];

export interface SelectionFiles {
  subjectFileIds: readonly string[];
  contextFileIds: readonly string[];
}
