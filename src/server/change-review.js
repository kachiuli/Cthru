import {
  createFilesForNode,
  selectionFiles,
  recordRelevantToSelection,
  evidenceLinkRelevant,
} from '../selection.js';
import {
  dependencyBindingNames,
  dependencyReferenceLabel,
  packageSpecifier,
} from '../dependency-description.js';
import { AgentAnalysisError, resolveAgentSelection } from './agent-analysis.js';
import { captureReview, compareReviews, reviewNotes, reviewRecordId } from './review-memory.js';
import { gitChanges } from './poteto-check.js';
import { matchingCaseResults, nameOnlyMatch } from '../assertion-outcomes.js';
import { verificationRecordIsStaleForRules } from '../verification-record.js';

function resolveSelection(state, id, members) {
  if (members?.length) {
    const knownIds = new Set(
      [...state.snapshot.edges, ...state.agentAnalysis.relationships].map((r) => r.id)
    );
    if (!Array.isArray(members) || members.length > knownIds.size || members.some((m) => !knownIds.has(m)))
      throw new AgentAnalysisError('A selected connection member is missing. Open the current map.');
    return {
      kind: 'connection',
      id,
      title: 'Selected connection',
      record: { members: [...new Set(members)] },
    };
  }
  if (id.startsWith('external:')) {
    const name = id.slice(9);
    const fileIds = state.snapshot.edges
      .filter(
        (e) => e.resolution === 'external' && [e.specifier, packageSpecifier(e.specifier)].includes(name)
      )
      .map((e) => e.sourceId);
    if (fileIds.length) return { kind: 'external', id, title: name, fileIds };
  }
  return resolveAgentSelection(state.snapshot, state.agentAnalysis, { kind: 'auto', id });
}

function selectedDependencies(state, selection, files, depth, filesForNode) {
  const { snapshot, agentAnalysis } = state;
  const members = new Set(selection.record?.members ?? [selection.id]);
  const exact = ['connection', 'edge', 'relationship'].includes(selection.kind);
  const file = selection.symbol && snapshot.files.find((f) => f.id === selection.fileIds[0]);
  const exports = new Set(
    (file?.exports ?? [])
      .filter(
        (e) =>
          !e.source &&
          !selection.symbol.parentId &&
          e.localName === selection.symbol.name &&
          file.symbols.filter((s) => s.name === e.localName && !s.parentId).length === 1
      )
      .map((e) => e.name)
  );
  const dependencies = [],
    firstHop = new Set(),
    direct = new Set();
  function add(edge, reason, level) {
    dependencies.push({
      id: edge.id,
      title: dependencyReferenceLabel(edge),
      from: edge.from,
      to: edge.to ?? edge.specifier,
      resolution: edge.resolution,
      reason,
      level,
      evidence: [{ fileId: edge.sourceId, startLine: edge.line, endLine: edge.line }],
    });
    direct.add(edge.id);
  }
  for (const edge of snapshot.edges) {
    let reason, presented = edge;
    if (exact) {
      if (members.has(edge.id)) reason = 'Selected source reference';
    } else if (selection.symbol) {
      if (edge.targetId === file.id && dependencyBindingNames(edge).some((name) => exports.has(name))) {
        reason = 'Imports or re-exports the selected declaration';
        const bindings = (edge.bindings ?? []).filter((binding) =>
          dependencyBindingNames({ bindings: [binding] }).some((name) => exports.has(name))
        );
        if (bindings.length) presented = { ...edge, bindings };
      }
      else if (
        edge.sourceId === file.id &&
        edge.line >= selection.symbol.startLine &&
        edge.line <= selection.symbol.endLine
      )
        reason = 'Source reference inside the selected declaration';
    } else if (selection.kind === 'external') {
      if (
        edge.resolution === 'external' &&
        [edge.specifier, packageSpecifier(edge.specifier)].includes(selection.title)
      )
        reason = 'Imports this external dependency';
    } else if (files.has(edge.targetId))
      reason = files.has(edge.sourceId)
        ? 'Reference within the selected area'
        : 'Direct consumer of the selected area';
    else if (files.has(edge.sourceId)) reason = 'Dependency used by the selected area';
    if (!reason) continue;
    add(presented, reason, 1);
    if (exact || !files.has(edge.sourceId)) firstHop.add(edge.sourceId);
  }
  const related = (record) => recordRelevantToSelection(record, selection, files, filesForNode);
  const relationships = agentAnalysis.relationships.filter((record) =>
    exact ? members.has(record.id) : related(record)
  );
  if (depth === 2) {
    for (const relation of relationships) for (const f of filesForNode(relation.sourceId)) firstHop.add(f);
    for (const edge of snapshot.edges)
      if (!direct.has(edge.id) && firstHop.has(edge.targetId))
        add(edge, 'References a direct participant’s file. Operation use at this level is unconfirmed.', 2);
  }
  return { dependencies, relationships, related, filesForNode, exports, declarationFile: file };
}

function noteRow(record, name) {
  return {
    id: reviewRecordId(record),
    locateId: record.assertionRef?.fileId || record.nodeId || (record.assessment ? record.fileIds?.[0] : record.id),
    title:
      record.title ||
      record.operation ||
      record.testCase ||
      record.description ||
      record.ruleId ||
      reviewRecordId(record),
    description: record.description || record.responsibility || record.reasoning,
    basis: record.basis,
    assessment: record.assessment,
    uncertainty: record.uncertainty,
    stale: Boolean(record.stale),
    reasons: record.staleReasons ?? [],
    inputs: record.inputs,
    outputs: record.outputs,
    effects: record.effects,
    errors: record.errors,
    ...(record.sourceId && {
      from: name(record.sourceId),
      to: record.targetId ? name(record.targetId) : 'Unestablished endpoint',
    }),
    contractSides: record.contractSides,
    evidence: (record.evidence ?? []).slice(0, 20),
  };
}

function paginate(items, offset, limit) {
  return {
    total: items.length,
    offset,
    items: items.slice(offset, offset + limit),
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

// Paging and changing the selection share the same comparison until its inputs change.
const comparisonCache = new WeakMap();
function baselineDifferences(state) {
  const base = state.reviewMemory?.baseline;
  if (!base) return [];
  const cached = comparisonCache.get(base);
  if (
    cached?.snapshot === state.snapshot &&
    cached.analysis === state.agentAnalysis &&
    cached.rules === state.rules
  )
    return cached.items;
  const items = compareReviews(base, captureReview(state));
  comparisonCache.set(base, {
    snapshot: state.snapshot,
    analysis: state.agentAnalysis,
    rules: state.rules,
    items,
  });
  return items;
}

export async function buildChangeReview(state, input, options = {}) {
  const { snapshot, agentAnalysis } = state;
  const { limit = 30, offset = 0, depth = 1 } = input;
  const sectionNames = [
    'changes', 'dependencies', 'interpretations', 'rules', 'findings', 'tests',
    'executions', 'workflows', 'requests', 'endorsements',
  ];
  const offsets = input.offsets ?? {};
  if (
    ![1, 2].includes(depth) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 200 ||
    !offsets || typeof offsets !== 'object' || Array.isArray(offsets) ||
    Object.entries(offsets).some(([name, value]) =>
      !sectionNames.includes(name) || !Number.isSafeInteger(value) || value < 0)
  )
    throw new AgentAnalysisError('Use depth 1 or 2, a positive limit up to 200 and a nonnegative offset.');
  const notes = reviewNotes(state);
  const savedRequest = input.requestId && notes.requests.find(item => item.id === input.requestId);
  if (input.requestId && !savedRequest) throw new AgentAnalysisError('This investigation is unavailable in the current workspace.');
  const uncertainSelection = savedRequest?.selectionStatus === 'needs review';
  const memberIds = uncertainSelection ? [] : savedRequest?.memberIds ?? input.memberIds;
  const selection = resolveSelection(state, uncertainSelection ? 'repository' :
    savedRequest?.selectionId || input.selectionId || input.selection || 'repository', memberIds);
  const membership = createFilesForNode(snapshot, agentAnalysis);
  const files = new Set(
    selection.kind === 'external'
      ? selection.fileIds
      : selectionFiles(selection, membership, snapshot, agentAnalysis).subjectFileIds
  );
  const all = selection.kind === 'repository';
  const impact = selectedDependencies(state, selection, files, depth, membership);
  const names = new Map();
  if (impact.relationships.length) {
    for (const file of snapshot.files) {
      names.set(file.id, file.path);
      for (const symbol of file.symbols)
        names.set(symbol.id, (symbol.qualifiedName || symbol.name) + ' in ' + file.path);
    }
    for (const group of agentAnalysis.groups) names.set(group.id, group.title);
    for (const area of [...snapshot.packages, ...snapshot.components])
      names.set(area.id, area.path || area.name);
  }
  const summarize = (record) =>
    noteRow(record, (id) => names.get(id) || decodeURIComponent(id.replace(/^[^:]+:/, '')));
  const linked = agentAnalysis.evidenceLinks.filter((link) =>
    evidenceLinkRelevant(link, selection, files, membership)
  );
  const interpretations = [...agentAnalysis.groups, ...agentAnalysis.roles, ...agentAnalysis.assessments]
    .filter(impact.related)
    .concat(
      impact.relationships,
      linked.filter((link) => link.kind !== 'test-assertion')
    )
    .map(summarize);
  const relevant = new Set([...interpretations, ...linked].map((r) => r.id));
  const directRefs = new Set(impact.dependencies.filter((row) => row.level === 1).map((row) => row.id));
  const exact = ['symbol', 'edge', 'relationship', 'connection'].includes(selection.kind);
  const changes = baselineDifferences(state).filter((d) => {
    if (exact && d.kind === 'dependency') {
      // The same statement can include several exports. A route change for
      // one export need not affect the other symbols imported alongside it.
      const current = d.currentRef;
      if (directRefs.has(d.id) && (selection.kind !== 'symbol' ||
          current?.to !== impact.declarationFile?.path ||
          current.exportNames.some(name => impact.exports.has(name)))) return true;
      const old = d.previousRef;
      return (
        old?.resolution === 'internal' &&
        old.to === impact.declarationFile?.path &&
        (old.exportNames ?? old.names).some((name) => impact.exports.has(name))
      );
    }
    return all || d.fileIds.some((id) => files.has(id)) || relevant.has(d.id);
  });
  const ruleRows = state.rules.filter((r) => all || r.evaluation.included.some((id) => files.has(id)));
  const rules = ruleRows.map(({ rule, stale, evaluation }) => {
    const evaluated = evaluation.evaluations.filter((ev) => all || files.has(ev.fileId));
    return {
      id: rule.id,
      title: rule.title,
      requirement: rule.requirement,
      stale,
      statuses: [...new Set(evaluated.map((e) => e.status))],
      governedFiles: evaluation.included.filter((id) => all || files.has(id)).length,
      locateId: evaluation.included.find((id) => all || files.has(id)),
    };
  });
  const findings = ruleRows.flatMap((r) =>
    r.evaluation.findings
      .filter((f) => all || files.has(f.fileId))
      .map((f) => ({ ruleId: r.rule.id, stale: r.stale, locateId: f.fileId, ...f }))
  );
  const ruleIds = new Set(rules.map((r) => r.id));
  const selectedIds = new Set([selection.id, ...(memberIds ?? [])]);
  const tests = linked.filter((l) => l.kind === 'test-assertion');
  const executions = (state.verificationRuns ?? [])
    .filter(
      (r) =>
        all ||
        r.scope.kind === 'repository' ||
        r.scope.fileIds.some((id) => files.has(id)) ||
        r.scope.ruleIds.some((id) => ruleIds.has(id))
    )
    .map((r) => ({
      id: r.id,
      title: r.command,
      status: r.status,
      stale: r.stale,
      sourceCommit: r.sourceCommit,
      reason:
        r.scope.kind === 'repository'
          ? 'Repository-wide execution'
          : 'Execution linked to a selected file or rule',
    }));
  const flowRows = notes.workflows.filter(
    (f) => all || f.steps.some((s) => relevant.has(s.id) || selectedIds.has(s.id))
  );
  const requestRows = notes.requests.filter(
    (r) =>
      (input.includeArchived === true || !r.archived || r.id === input.requestId) &&
      (all ||
        selectedIds.has(r.selectionId) ||
        r.memberIds?.some((id) => selectedIds.has(id)) ||
        r.id === input.requestId ||
        (!exact && membership(r.selectionId).some((id) => files.has(id))))
  );
  if (input.requestId)
    requestRows.sort((a, b) => Number(b.id === input.requestId) - Number(a.id === input.requestId));
  const collections = {
    changes,
    dependencies: impact.dependencies,
    interpretations,
    rules,
    findings,
    tests,
    executions,
    workflows: flowRows,
    requests: requestRows,
    endorsements: notes.endorsements.filter((e) => all || relevant.has(e.id)),
  };
  // Export whole sections together, with a hard bound separate from interactive paging.
  const exportRows = input.exportRows === true;
  if (exportRows && Object.values(collections).reduce((sum,rows)=>sum+rows.length,0) > 5000)
    throw new AgentAnalysisError('Over 5,000 rows. Select a smaller area or export displayed pages.');
  const sections = Object.fromEntries(
    Object.entries(collections).map(([name, items]) => [
      name,
      exportRows ? paginate(items, 0, 5000) : paginate(items, offsets[name] ?? offset, limit),
    ])
  );
  const locations = new Map(interpretations.map((item) => [item.id, item.locateId]));
  sections.changes.items = sections.changes.items.map((delta) =>
    delta.kind === 'interpretation'
      ? { ...delta, locateId: locations.get(delta.id) || delta.fileIds[0] }
      : delta
  );
  sections.tests.items = sections.tests.items.map((link) => {
    const matches = matchingCaseResults(link, state.verificationRuns, agentAnalysis.evidenceLinks).sort(
      (a, b) => (b.run.completedAt || b.run.importedAt).localeCompare(a.run.completedAt || a.run.importedAt)
    );
    return {
      ...summarize(link),
      testCase: link.testCase,
      outcomeCount: matches.length,
      outcomes: matches.slice(0, 10).map(({ run, testCase }) => ({
        title: testCase.title,
        status: testCase.status,
        runId: run.id,
        ...(nameOnlyMatch(testCase) && { nameOnly: true }),
        stale: link.stale || verificationRecordIsStaleForRules(run, snapshot.revision, link.ruleIds),
      })),
    };
  });
  const base = state.reviewMemory?.baseline;
  const report = {
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    repositoryName: snapshot.name,
    snapshotRevision: snapshot.revision,
    stateRevision: state.stateRevision,
    selection: { id: selection.id, title: selection.title, ...(memberIds?.length && { memberIds }),
      ...(uncertainSelection && { warning: 'The original dependency selection needs review. Showing repository context.' }) },
    depth,
    baseline: base
      ? {
          revision: base.revision,
          at: base.at,
          gitCommit: base.gitCommit,
          settings: base.settings,
          settingsChanged: JSON.stringify(base.settings) !== JSON.stringify(snapshot.scanSettings),
        }
      : null,
    coverage: snapshot.coverage,
    sections,
    design: options.design ?? null,
  };
  if (input.since) {
    const git = await gitChanges(snapshot.root, input.since);
    const paths = new Set(snapshot.files.filter((f) => files.has(f.id)).map((f) => f.path));
    report.git = {
      baseCommit: git.baseCommit,
      ...paginate(
        git.changes.filter((f) => all || paths.has(f.path) || paths.has(f.previousPath)),
        offset,
        limit
      ),
    };
  }
  if (input.excerpts && options.source) {
    const references = [...sections.interpretations.items, ...sections.dependencies.items].flatMap(
      (r) => r.evidence ?? []
    );
    const unique = new Map(references.map((r) => [[r.fileId, r.startLine, r.endLine].join('|'), r]));
    report.excerptCount = unique.size;
    report.excerpts = [];
    for (const r of [...unique.values()].slice(0, 6)) {
      try {
        const excerpt = await options.source(
          r.fileId,
          r.startLine,
          Math.min(r.startLine + 5, r.endLine ?? r.startLine)
        );
        report.excerpts.push({
          path: excerpt.path,
          startLine: excerpt.startLine,
          text: excerpt.text.slice(0, 1600),
        });
      } catch {
        report.excerpts.push({ fileId: r.fileId, startLine: r.startLine, unavailable: true });
      }
    }
  }
  return report;
}
