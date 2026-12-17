import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { verificationRecordValidity } from '../verification-record.js';
import { governanceRuleFingerprints } from './rule-fingerprint.js';
import { portableDependencyBindings } from '../design/document.js';
import { dependencySourceReferenceId, isNodeEntry, packageSpecifier } from '../dependency-description.js';
import { expandCatalogBindings } from '../design/catalog-bindings.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { safeGit } from './poteto-check.js';

const hash = value => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');
const directoryId = value => `directory:${encodeURIComponent(value)}`;
const parentPath = value => value.includes('/') ? value.slice(0, value.lastIndexOf('/')) : '.';
const run = promisify(execFile);

function normalizeRemote(value) {
  const remote = String(value ?? '').trim();
  if (!remote || /^[./]|^[A-Za-z]:[\\/]/.test(remote)) return null;
  const scp = remote.match(/^(?:[^@/]+@)?([^:/]+):(.+)$/);
  if (scp && !remote.includes('://'))
    return `${scp[1].toLowerCase()}/${scp[2].replace(/^\/+|\.git\/?$/g, '')}`;
  try {
    const url = new URL(remote);
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null;
    const pathname = url.pathname.replace(/^\/+|\.git\/?$/g, '');
    return pathname ? `${url.hostname.toLowerCase()}/${pathname}` : null;
  } catch {
    return null;
  }
}

export async function repositoryRemote(root) {
  try {
    const canonicalRoot = await realpath(root);
    const gitEntry = await lstat(path.join(canonicalRoot, '.git'));
    if (!gitEntry.isDirectory() && !gitEntry.isFile()) return null;
    let validGitRoot = false;
    try {
      const gitOptions = {
        timeout: 2_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      };
      const { stdout: top } = await run('git', ['-C', canonicalRoot, 'rev-parse', '--show-toplevel'], gitOptions);
      validGitRoot = await realpath(top.trim()) === canonicalRoot;
      if (validGitRoot) {
        try {
          const { stdout } = await run('git', ['-C', canonicalRoot, 'config', '--local', '--get', 'remote.origin.url'], gitOptions);
          const remote = normalizeRemote(stdout);
          if (remote) return remote;
        } catch {
          const { stdout } = await run('git', ['-C', canonicalRoot, 'config', '--local', '--get-regexp', '^remote\\..*\\.url$'], gitOptions);
          const remote = normalizeRemote(stdout.split(/\r?\n/, 1)[0]?.replace(/^\S+\s+/, ''));
          if (remote) return remote;
        }
      }
    } catch {
      // A non-Git fixture can still use a contained .git/config below.
    }
    if (gitEntry.isFile()) return null;
    const configPath = path.join(canonicalRoot, '.git', 'config');
    const canonicalConfig = await realpath(configPath);
    const relative = path.relative(canonicalRoot, canonicalConfig);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
    const config = await readFile(canonicalConfig, 'utf8');
    const section = config.match(/\[remote\s+"origin"\]([\s\S]*?)(?=\n\s*\[|$)/i)?.[1] ??
      config.match(/\[remote\s+"[^"]+"\]([\s\S]*?)(?=\n\s*\[|$)/i)?.[1];
    return normalizeRemote(section?.match(/^\s*url\s*=\s*(.+)$/mi)?.[1]);
  } catch {
    return null;
  }
}

async function localCheckoutId(root) {
  const canonicalRoot = await realpath(root);
  const identity = await stat(canonicalRoot);
  return hash(['local-checkout-v1', canonicalRoot, String(identity.dev), String(identity.ino), identity.birthtimeMs]);
}

export async function repositorySourceContext(root) {
  try {
    const options = { timeout: 3_000, maxBuffer: 1024 * 1024 };
    const canonicalRoot = await realpath(root);
    const { stdout: top } = await safeGit(root, ['rev-parse', '--show-toplevel'], options);
    if (await realpath(top.trim()) !== canonicalRoot) return {};
    const [{ stdout: commit }, { stdout: status }] = await Promise.all([
      safeGit(root, ['rev-parse', 'HEAD'], options),
      safeGit(root, ['status', '--porcelain=v1', '--untracked-files=normal'], options),
    ]);
    return { sourceCommit: commit.trim(), dirty: Boolean(status.trim()) };
  } catch {
    return {};
  }
}

function repositoryPackageAnchor(snapshot) {
  const declaredPackages = (snapshot.packages ?? [])
    .filter(pkg => pkg.manifestPath)
    .map(pkg => [pkg.path, pkg.name, pkg.manifestPath])
    .sort((left, right) => left[0].localeCompare(right[0]));
  return declaredPackages.length ? hash(declaredPackages) : null;
}

/** Build a portable identity for intended-diagram files without machine paths or origin names. */
export async function diagramRepository(state) {
  const snapshot = state?.snapshot;
  if (!snapshot) throw new Error('Scan a repository before using intended diagrams.');
  const [remote, localId] = await Promise.all([
    repositoryRemote(snapshot.root), localCheckoutId(snapshot.root),
  ]);
  const anchor = repositoryPackageAnchor(snapshot);
  return {
    id:state.repositoryId,
    name:snapshot.name,
    snapshotRevision:snapshot.revision,
    stateRevision:state.stateRevision,
    localId,
    ...(remote ? {remote:hash(['repository-origin-v1',remote])} : {}),
    ...(anchor ? {anchor,anchorKind:'package-layout'} : {}),
  };
}

function memberHash(fileIds, filesById) {
  return hash(fileIds.map(id => {
    const file = filesById.get(id);
    return [file?.path ?? id, file?.hash ?? null];
  }).sort((left, right) => left[0].localeCompare(right[0])));
}

function membershipFingerprint(fileIds) {
  return hash([...new Set(fileIds)].sort());
}

function memberCompleteness(fileIds, filesById) {
  const files = fileIds.map(id => filesById.get(id)).filter(Boolean);
  const missing = fileIds.length - files.length;
  const incomplete = files.filter(file => (file.supported || file.analysisStatus?.startsWith('css-imports-')) &&
    file.analysisComplete !== true);
  const unsupported = files.filter(file => !file.supported && !file.analysisStatus?.startsWith('css-imports-'));
  return {
    analysisComplete: incomplete.length === 0 && missing === 0,
    dependenciesConfigComplete: files.every(file => !file.supported || file.dependenciesConfigComplete !== false) && missing === 0,
    incompleteFileCount: incomplete.length + missing,
    unsupportedFileCount: unsupported.length,
  };
}

function catalogNodes(snapshot, analysis) {
  const filesById = new Map(snapshot.files.map(file => [file.id, file]));
  const repositoryFileIds = snapshot.files.map(file => file.id);
  const nodes = [{
    id: 'repository', kind: 'repository', name: snapshot.name,
    hash: memberHash(repositoryFileIds, filesById),
    fileIds: repositoryFileIds,
    membershipFingerprint: membershipFingerprint(repositoryFileIds),
    ...memberCompleteness(repositoryFileIds, filesById),
  }];
  for (const pkg of snapshot.packages ?? []) {
    nodes.push({
      id: pkg.id, kind: 'package', name: pkg.name, path: pkg.path,
      hash: memberHash(pkg.fileIds ?? [], filesById), fileIds: pkg.fileIds ?? [],
      membershipFingerprint: membershipFingerprint(pkg.fileIds ?? []),
      parentId: 'repository',
      ...memberCompleteness(pkg.fileIds ?? [], filesById),
    });
  }
  for (const component of snapshot.components ?? []) {
    nodes.push({
      id: component.id, kind: 'component', name: component.name, path: component.path,
      hash: memberHash(component.fileIds ?? [], filesById), fileIds: component.fileIds ?? [],
      membershipFingerprint: membershipFingerprint(component.fileIds ?? []),
      parentId: 'repository',
      ...memberCompleteness(component.fileIds ?? [], filesById),
    });
  }

  const directories = new Map();
  for (const file of snapshot.files) {
    for (let current = parentPath(file.path); current !== '.'; current = parentPath(current)) {
      const existing = directories.get(current) ?? [];
      existing.push(file.id);
      directories.set(current, existing);
    }
  }
  const packagesByPath = new Map((snapshot.packages ?? []).map(pkg => [pkg.path, pkg]));
  for (const [directoryPath, fileIds] of directories) {
    const parent = parentPath(directoryPath);
    nodes.push({
      id: directoryId(directoryPath),
      kind: 'directory',
      name: path.posix.basename(directoryPath),
      path: directoryPath,
      hash: memberHash(fileIds, filesById),
      membershipFingerprint: membershipFingerprint(fileIds),
      fileIds,
      parentId: packagesByPath.get(parent)?.id ?? (parent === '.' ? 'repository' : directoryId(parent)),
      ...memberCompleteness(fileIds, filesById),
    });
  }

  const roles = new Map((analysis.roles ?? []).map(role => [role.nodeId, role]));
  for (const file of snapshot.files) {
    const directory = parentPath(file.path);
    nodes.push({
      id: file.id, kind: 'file', name: path.posix.basename(file.path), path: file.path,
      filePath: file.path, hash: file.hash, parentId: packagesByPath.get(directory)?.id ??
        (directory === '.' ? 'repository' : directoryId(directory)),
      analysisStatus: file.analysisStatus,
      supported: Boolean(file.supported),
      analysisComplete: file.analysisComplete === true,
      dependenciesConfigComplete: file.dependenciesConfigComplete !== false,
      lineCount: file.lineCount,
    });
    for (const symbol of file.symbols ?? []) {
      nodes.push({
        id: symbol.id,
        kind: 'symbol',
        symbolKind: symbol.kind,
        name: symbol.qualifiedName ?? symbol.name,
        filePath: file.path,
        hash: hash([file.hash, symbol.qualifiedName ?? symbol.name, symbol.kind, symbol.signature ?? null]),
        parentId: symbol.parentId ?? file.id,
        fileId: file.id,
      });
    }
  }
  for (const group of analysis.groups ?? []) {
    nodes.push({
      id: group.id, kind: 'group', name: group.title, parentId: group.parentId ?? 'repository',
      hash: memberHash(group.fileIds ?? [], filesById), fileIds: group.fileIds ?? [],
      membershipFingerprint: membershipFingerprint(group.fileIds ?? []),
      stale: Boolean(group.stale),
      ...memberCompleteness(group.fileIds ?? [], filesById),
    });
  }
  for (const node of nodes) {
    const role = roles.get(node.id);
    if (role) Object.assign(node, { responsibility: role.responsibility, roleStale: Boolean(role.stale),
      responsibilityEvidence: role.evidence ?? [] });
  }
  return nodes;
}

function dependencyType(edge) {
  if (edge.moduleLoad === 'asset') return 'stylesheet';
  if (isNodeEntry(edge.kind)) return edge.kind;
  if (edge.moduleLoad === 'runtime') return 'runtime-import';
  if (edge.moduleLoad === 'erased' || edge.typeOnly) return 'type-import';
  return 'import';
}

function referencePaths(reference, nodesById) {
  const pathFor = id => {
    const node = nodesById.get(id);
    return node?.path ?? node?.filePath;
  };
  return {
    sourcePath: pathFor(reference.sourceId),
    targetPath: reference.targetId ? pathFor(reference.targetId) : undefined,
    sourceHash: nodesById.get(reference.sourceId)?.hash,
    targetHash: reference.targetId ? nodesById.get(reference.targetId)?.hash : undefined,
  };
}

function catalogReferences(snapshot, analysis, nodes) {
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const extracted = (snapshot.edges ?? []).map(edge => {
    return {
      id: edge.id,
      sourceId: edge.sourceId,
      targetId: edge.targetId ?? (edge.resolution === 'external' && edge.specifier ? 'external:' + edge.specifier : null),
      type: dependencyType(edge),
      ...(edge.purpose && {purpose:edge.purpose}),
      kind: edge.kind,
      specifier: edge.specifier,
      line: edge.line,
      bindings: portableDependencyBindings(edge.bindings ?? []),
      basis: 'extracted',
      resolution: edge.resolution,
      moduleLoad: edge.moduleLoad,
      ...referencePaths(edge, nodesById),
    };
  });
  const interpreted = (analysis.relationships ?? []).map(relationship => ({
    id: relationship.id,
    sourceId: relationship.sourceId,
    targetId: relationship.targetId ?? null,
    type: relationship.type,
    operation: relationship.operation,
    ...(relationship.mechanism && { mechanism: relationship.mechanism }),
    basis: relationship.basis,
    stale: Boolean(relationship.stale),
    description: relationship.description,
    inputs: relationship.inputs ?? [],
    outputs: relationship.outputs ?? [],
    effects: relationship.effects ?? [],
    errors: relationship.errors ?? [],
    ...(relationship.evidence?.length && { evidence: relationship.evidence.map(({ fileId, startLine, endLine }) => ({ fileId, startLine, endLine })) }),
    ...(relationship.contractSides ? { contractSides: relationship.contractSides } : {}),
    ...referencePaths(relationship, nodesById),
  }));
  return [...extracted, ...interpreted];
}

function compactFinding(finding) {
  return {
    status: finding.status,
    fileId: finding.fileId,
    edgeId: finding.edgeId ?? null,
    targetFileId: finding.targetFileId ?? null,
    message: String(finding.message ?? '').slice(0, 4_000),
  };
}

function catalogRules(entries) {
  const fingerprints = governanceRuleFingerprints(entries);
  return (entries ?? []).map(entry => {
    const rule = entry.rule;
    const evaluation = entry.evaluation ?? {};
    const findings = (evaluation.findings ?? []).slice(0, 500).map(compactFinding);
    return {
      id: rule.id,
      fingerprint: fingerprints.get(rule.id) ?? hash({ rule, stale: true }),
      title: rule.title,
      requirement: rule.requirement,
      categories: rule.categories,
      include: rule.include,
      exclude: rule.exclude,
      rationale: rule.rationale,
      ...(rule.check ? { check: rule.check } : {}),
      ...(rule.evidence ? { evidence: rule.evidence } : {}),
      ...(rule.instructions ? { instructions: rule.instructions } : {}),
      source: entry.source,
      stale: Boolean(entry.stale),
      evaluation: {
        status: evaluation.status ?? 'not-evaluated',
        evaluatedRevision: evaluation.evaluatedRevision ?? null,
        includedFileIds: evaluation.included ?? [],
        excludedFileIds: evaluation.excluded ?? [],
        findings,
        findingCount: evaluation.findings?.length ?? 0,
        violationCount: (evaluation.findings ?? []).filter(finding => finding.status === 'violation-found').length,
        unresolvedCount: (evaluation.findings ?? []).filter(finding => finding.status === 'unresolved').length,
        findingsTruncated: (evaluation.findings?.length ?? 0) > findings.length,
      },
    };
  });
}

export function externalNodes(edges) {
  const names = new Set();
  for (const edge of edges) {
    if (edge.resolution === 'external' && edge.specifier) {
      names.add(edge.specifier);
      names.add(packageSpecifier(edge.specifier));
    }
  }
  return [...names].map(name => ({ id: 'external:' + name, kind: 'external', name }));
}

/** Build the complete observed catalog used by design editing, reconciliation and verification. */
export async function buildDesignCatalog(state, { statements = false } = {}) {
  const snapshot = state?.snapshot;
  if (!snapshot) throw new Error('Scan a repository before using architecture designs.');
  const ruleFingerprints = governanceRuleFingerprints(state.rules ?? []);
  const [remote, localId, sourceContext] = await Promise.all([
    repositoryRemote(snapshot.root), localCheckoutId(snapshot.root), repositorySourceContext(snapshot.root),
  ]);
  const anchor = repositoryPackageAnchor(snapshot);
  const analysis = state.agentAnalysis ?? { groups: [], roles: [], relationships: [] };
  const nodes = catalogNodes(snapshot, analysis);
  nodes.push(...externalNodes(snapshot.edges ?? []));
  const catalog = {
    ...(state.potetoProject?.retained && { retainedMap: true }),
    statements: true,
    schemaVersion: 1,
    repository: {
      id: state.repositoryId,
      name: snapshot.name,
      localId,
      ...(remote ? { remote } : {}),
      ...(anchor ? { anchor } : {}),
      ...(anchor ? { anchorKind: 'package-layout' } : {}),
    },
    snapshotRevision: snapshot.revision,
    stateRevision: state.stateRevision,
    reproducibility: {
      scannerVersion: SCANNER_VERSION,
      scanSettings: snapshot.scanSettings,
      ...sourceContext,
      ruleFingerprints: Object.fromEntries(ruleFingerprints),
    },
    nodes,
    refs: catalogReferences(snapshot, analysis, nodes),
    coverage: snapshot.coverage,
    rules: catalogRules(state.rules),
    executions: (state.verificationRuns ?? []).map((record) => ({
      id: record.id,
      command: record.command,
      status: record.status,
      scope: record.scope,
      snapshotRevision: record.snapshotRevision,
      summary: record.summary,
      counts: record.counts,
      testCases: record.testCases ?? [],
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      importedAt: record.importedAt,
      sourceUrl: record.sourceUrl,
      sourceCommit: record.sourceCommit,
      ...verificationRecordValidity(record, snapshot.revision, ruleFingerprints),
    })),
  };
  return statements ? catalog : expandCatalogBindings(catalog);
}

/**
 * Return the portable identities needed by the design canvas without sending
 * every declaration and dependency in a large repository. Verification and
 * prompt generation continue to use the complete server-side catalog.
 */
export function sliceDesignCatalog(catalog, scope) {
  if (!scope) return catalog;
  const requestedNodes = new Set(scope.nodeIds ?? []);
  const requestedRefs = new Set(scope.refIds ?? []);
  if (catalog.statements) {
    for (const id of scope.refIds ?? []) requestedRefs.add(dependencySourceReferenceId(id));
  }
  const requestedFiles = new Set(scope.fileIds ?? []);
  const refs = (catalog.refs ?? []).filter(ref =>
    requestedRefs.has(ref.id) || requestedRefs.has(dependencySourceReferenceId(ref)));
  for (const ref of refs) {
    requestedNodes.add(ref.sourceId);
    if (ref.targetId) requestedNodes.add(ref.targetId);
    for (const evidence of ref.evidence ?? []) requestedFiles.add(evidence.fileId);
  }
  const exactNodes = Boolean(scope.exactNodes);
  const nodes = (catalog.nodes ?? []).filter(node =>
    (!exactNodes && node.kind !== 'symbol') || requestedNodes.has(node.id) || requestedFiles.has(node.fileId)
  );
  // All structural node identities remain available for endpoint search,
  // reconciliation and saved designs. Declaration nodes are the expensive part
  // and are loaded only for a selected file or an explicit saved reference.
  return {
    ...catalog,
    nodes,
    refs,
    partial: true,
    totals: {
      nodes: catalog.nodes?.length ?? 0,
      refs: catalog.statements
        ? catalog.refs.reduce((sum, ref) => sum + (ref.bindings?.length || 1), 0)
        : (catalog.refs ?? []).filter(ref => !ref.aggregateOnly).length,
    },
  };
}
