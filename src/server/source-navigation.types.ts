export interface SourceExcerpt {
  text: string;
  startLine: number;
  endLine: number;
}

export interface SourcePosition {
  line: number;
  byteOffset: number;
}

export interface SourceTextPage {
  startLine: number;
  startByte: number;
  endLine: number;
  endByte: number;
  endLineComplete: boolean;
  requestedEndLine: number;
  text: string;
  textBytes: number;
  textByteLimit: number;
  byteTruncated: boolean;
  nextPosition: SourcePosition | null;
}

export interface SourceSearchMatch {
  line: number;
  column: number;
  text: string;
  textBytes: number;
  textStartColumn: number;
  textEndColumn: number;
  textTruncated: boolean;
}

export type SourceSearchLimitReason = 'match-count' | 'match-bytes';

export interface SourceSearchResult {
  startLine: number;
  endLine: number;
  requestedEndLine: number;
  matches: SourceSearchMatch[];
  matched: number;
  matchLimit: number;
  matchesBytes: number;
  matchesByteLimit: number;
  matchesTruncated: boolean;
  limitReason: SourceSearchLimitReason | null;
  nextPosition: SourcePosition | null;
}
