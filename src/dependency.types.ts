export interface Binding {
  imported?: string;
  name?: string;
  local?: string;
  exported?: string;
  typeOnly?: boolean;
  explicitTypeOnly?: boolean;
}

export interface Citation {
  fileId: string;
  startLine: number;
  endLine?: number;
}

export interface ContractSide {
  summary?: string;
  evidence?: Citation[];
}

/** Shared fields used to describe observed dependencies and verify a portable design. */
export interface DependencyReference {
  id?: string;
  aggregateOnly?: boolean;
  type?: string;
  kind?: string;
  sourceId?: string | null;
  targetId?: string | null;
  sourcePath?: string;
  purpose?: string;
  targetPath?: string;
  sourceHash?: string;
  targetHash?: string;
  path?: string;
  specifier?: string;
  operation?: string;
  mechanism?: string;
  description?: string;
  basis?: string;
  stale?: boolean;
  bindings?: Array<string | Binding>;
  bindingNames?: string[];
  typeOnly?: boolean;
  moduleLoad?: string;
  moduleLoadReason?: string;
  resolution?: string;
  line?: number;
  inputs?: string | string[];
  outputs?: string | string[];
  effects?: string | string[];
  errors?: string | string[];
  evidence?: Citation[];
  contractSides?: {source?: ContractSide; target?: ContractSide};
}
