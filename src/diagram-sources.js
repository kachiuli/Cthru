// Diagram types accepted by the agent and the repository viewer.
export const diagramKinds = [
  'system', 'c4', 'component', 'deployment', 'data-flow', 'entity', 'class',
  'sequence', 'activity', 'state', 'use-case',
];

/** @param {string} kind @param {{path:string, readable?:boolean, analysisStatus?:string, diagramKinds?:string[]}} file */
export function diagramSource(kind, file) {
  if (!file.readable) return false;
  if (kind === 'deployment') return /(^|\/)(docker-)?compose(\.[^/]*)?\.ya?ml$/i.test(file.path);
  if (kind === 'entity') return /\.prisma$/i.test(file.path);
  return file.analysisStatus === 'parsed' && file.diagramKinds?.includes(kind);
}
