import { dependencyBindingLabel } from '../dependency-description.js';
import { designReadinessIssues } from './document.js';
import { describeAcceptanceResult } from './acceptance.js';

const PURPOSES = new Set(['investigation', 'implementation', 'follow-up']);
const MAX_PROMPT_CHARS = 28_000;

const text = value => String(value ?? '').trim();
const list = values => Array.isArray(values) ? values : (values ? [values] : []);
const bullets = values => list(values).filter(Boolean).map(value => `- ${text(value)}`).join('\n') || '- None recorded.';
const safeFileName = value => {
  const base = text(value).replace(/[^\w .-]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90) || 'architecture-design';
  return `${base}.cthru.json`;
};

function endpoint(id, design, fallback = '') {
  const module = design.modules?.find(item => item.id === id);
  if (module) return module.name;
  for (const [referenceId, approval] of Object.entries(design.referenceApprovals ?? {})) {
    const baselineReference = design.baseline?.refs?.[referenceId];
    for (const side of ['source', 'target']) {
      const key = `${side}Id`, pathKey = `${side}Path`;
      if (baselineReference?.[key] !== id || !approval?.[key]) continue;
      const approvedNode = design.baseline?.nodes?.[approval[key]];
      return approvedNode?.name || approvedNode?.path || approval[pathKey] || approval[key];
    }
  }
  const mapped = design.bindings?.[id];
  if (mapped && mapped !== id) return design.baseline?.nodes?.[mapped]?.name || mapped;
  const baseline = design.baseline?.nodes?.[id];
  return baseline?.name || baseline?.path || fallback || id || 'undecided endpoint';
}

function referenceSummary(id, design) {
  const approved = design.referenceApprovals?.[id];
  const ref = approved ?? design.baseline?.refs?.[id];
  if (!ref) return id;
  const identity = [
    approved ? 'explicitly approved current signature' : '',
    ref.type,
    ref.operation,
    ref.mechanism,
    ref.specifier ? `specifier ${ref.specifier}` : '',
    ref.bindings?.length ? `bindings ${ref.bindings.map(dependencyBindingLabel).join(', ')}` : '',
    ref.line ? `line ${ref.line}` : '',
    ref.sourcePath && ref.targetPath ? `${ref.sourcePath} → ${ref.targetPath}` : '',
  ]
    .filter(Boolean).join(' · ');
  return `${id} (${endpoint(ref.sourceId, design, ref.sourcePath)} → ${endpoint(ref.targetId, design, ref.targetPath)}${identity ? `; ${identity}` : ''})`;
}

function changeEndpoint(change, key, design) {
  if (Object.hasOwn(change, key)) return endpoint(change[key], design);
  const id = change.refIds?.[0];
  const first = design.referenceApprovals?.[id] ?? design.baseline?.refs?.[id];
  const pathKey = key === 'sourceId' ? 'sourcePath' : 'targetPath';
  return endpoint(first?.[key], design, first?.[pathKey]);
}

function changeSummary(change, design) {
  const selected = (change.refIds ?? []).map(id => referenceSummary(id, design));
  let route;
  if (change.kind === 'remove') route = 'Remove the selected references.';
  else if (change.kind === 'preserve') route = 'Keep the selected references and their behavior.';
  else if (change.kind === 'responsibility')
    route = `Update the responsibility of ${endpoint(change.nodeId ?? change.sourceId ?? change.targetId, design)}.`;
  else if (change.kind === 'retire-module')
    route = `Retire ${endpoint(change.nodeId, design)} as an independent module boundary. Do not delete source blindly; inspect its responsibilities and preserved behavior first.`;
  else if (change.kind === 'combine-modules') {
    const definitions = (change.moduleIds ?? []).map(id => {
      const module = design.modules?.find(item => item.id === id) ?? design.baseline?.nodes?.[id] ?? {};
      return `${endpoint(id, design)}${module.path ? ` (${module.path})` : ''}` +
        `${module.responsibility ? ` — responsibility: ${module.responsibility}` : ''}` +
        `${module.notes ? ` — notes: ${module.notes}` : ''}`;
    });
    route = `Combine the selected module boundaries into ${endpoint(change.targetId, design)}.\n` +
      `Inputs to the combination:\n${bullets(definitions)}\n` +
      'Treat this as an architectural intention: investigate file moves, public interfaces and dependency rewrites instead of inventing arbitrary low-level changes.';
  }
  else route = `${changeEndpoint(change, 'sourceId', design)} → ${changeEndpoint(change, 'targetId', design)}.`;
  return [
    `### ${change.id} — ${change.kind}`,
    route,
    change.description,
    change.operation ? `Operation: ${change.operation}` : '',
    change.type ? `Relationship type: ${change.type}` : '',
    list(change.inputs).length ? `Inputs: ${list(change.inputs).join(', ')}` : '',
    list(change.outputs).length ? `Outputs: ${list(change.outputs).join(', ')}` : '',
    list(change.effects).length ? `Effects: ${list(change.effects).join(', ')}` : '',
    list(change.errors).length ? `Errors: ${list(change.errors).join(', ')}` : '',
    list(change.constraints).length ? `Constraints: ${list(change.constraints).join('; ')}` : '',
    list(change.preserve).length ? `Preserve: ${list(change.preserve).join('; ')}` : '',
    selected.length ? `Selected underlying references:\n${bullets(selected)}` : 'Selected underlying references: none recorded.',
  ].filter(Boolean).join('\n');
}

function changesFor(design, report, purpose) {
  if (purpose !== 'follow-up') return design.changes ?? [];
  const outstanding = new Set(
    (report?.results ?? []).filter(result => result.status !== 'implemented').map(result => result.id)
  );
  const checksNeedingWork = new Set((report?.acceptanceChecks ?? [])
    .filter(check => check.level === 'required' && check.status !== 'implemented')
    .map(check => check.requirementId));
  return (design.changes ?? []).filter(change =>
    outstanding.has(change.id) || checksNeedingWork.has(change.id));
}

function modulesFor(design, report, purpose) {
  const absorbed = new Set((design.changes ?? []).filter(change => change.kind === 'combine-modules')
    .flatMap(change => (change.moduleIds ?? []).filter(id => id !== change.targetId)));
  const modules = (design.modules ?? []).filter(module => !absorbed.has(module.id));
  if (purpose !== 'follow-up') return modules;
  const outstanding = new Set(
    (report?.results ?? []).filter(result => result.status !== 'implemented').map(result => result.id)
  );
  return modules.filter(module => outstanding.has(module.id));
}

function resultLines(report, purpose) {
  const values = report?.results ?? [];
  return purpose === 'follow-up' ? values.filter(item => item.status !== 'implemented') : values;
}

function acceptanceLines(design, report) {
  if (report?.acceptanceChecks) return report.acceptanceChecks.map(describeAcceptanceResult);
  return (design.acceptanceChecks ?? []).map(check => {
    const evidence = check.testCaseId ? `named case ${check.testCaseId} in ${check.executionId}`
      : check.executionId ? `execution ${check.executionId}` : 'execution evidence not selected';
    return `${check.requirementId}: ${check.title} (${check.level}), ${evidence}`;
  });
}

function statusSummary(report) {
  if (!report?.summary)
    return 'No fresh verification report was supplied. Rescan and verify before treating any requirement as complete.';
  const value = report.summary;
  return [
    `Observed snapshot: ${report.snapshotRevision ?? report.observedRevision ?? 'unknown'}`,
    ...(report.scanNotice ? [report.scanNotice] : []),
    `Architecture requirements implemented: ${value.implemented ?? value.verified ?? 0} of ${value.total ?? 0} (${value.percent ?? 0}%).`,
    ...(report.evidenceVerdict ? [
      `Overall evidence verdict: ${report.evidenceVerdict.status}. Required acceptance checks passed: ${report.evidenceVerdict.passedRequiredChecks} of ${report.evidenceVerdict.requiredChecks}.`,
    ] : []),
  ].join('\n');
}

function governanceSummary(design, report) {
  const rules = report?.governance?.rules;
  const linked = Array.isArray(rules)
    ? rules.map(rule => `${rule.id}: ${rule.status}${rule.requirement ? ` — ${rule.requirement}` : ''}`)
    : (design.governance?.ruleIds ?? []).map(id => `${id}: not checked against the current repository`);
  const assessments = (report?.governance?.assessments ?? []).map(item =>
    `${item.ruleId} / ${item.changeId}${item.phase ? ` / ${item.phase}` : ''}: ${item.status}` +
      (item.exception ? ` (recorded exception: ${item.exception})` : '') +
      (item.reason ? ` — ${item.reason}` : '')
  );
  return [
    'Current linked Poteto rules:',
    bullets(linked),
    'Current rule assessments for proposed routes:',
    bullets(assessments),
  ].join('\n');
}

function purposeTask(purpose) {
  if (purpose === 'investigation')
    return 'Investigate this design against the current repository. Resolve feasibility and open decisions with source evidence. Return recommendations associated with this design revision. Source modification requires separate user authorization.';
  if (purpose === 'follow-up')
    return 'Address the outstanding requirements and required acceptance checks below. Investigate failures, repair affected behavior, and record fresh results. Preserve verified routes and unaffected functionality. Compare the result with this design again.';
  return 'Implement this architecture design in the current repository. Inspect the actual source before editing, preserve unaffected functionality, run appropriate tests, rescan, and verify every requirement against the design.';
}

function moduleSummary(module, design) {
  return [
    `${module.name} (${module.id})`,
    module.parentId ? `parent area: ${endpoint(module.parentId, design)}` : '',
    module.path ? `suggested path ${module.path}` : '',
    module.responsibility ? `responsibility: ${module.responsibility}` : 'responsibility still open',
    module.notes,
  ].filter(Boolean).join(' · ');
}

/** Generate bounded deterministic agent instructions from the portable design. */
export function designPrompt(design, report = null, purpose = 'implementation', filename = '') {
  if (!PURPOSES.has(purpose)) throw new Error(`Unknown design prompt purpose: ${purpose}.`);
  const changes = changesFor(design, report, purpose);
  const modules = modulesFor(design, report, purpose);
  const hasSavedDesignFile = /^[\w .-]+\.cthru\.json$/i.test(filename);
  const designFile = hasSavedDesignFile ? filename : safeFileName(design.name || design.id);
  const readiness = designReadinessIssues(design);
  const openChecks = (report?.acceptanceChecks ?? []).filter(check =>
    check.level === 'required' && check.status !== 'implemented'
  ).sort((a, b) => Number(b.status === 'conflicting') - Number(a.status === 'conflicting'));
  const checkedRequirements = new Set(openChecks.map(check => check.requirementId));
  const advisoryChecks = (report?.acceptanceChecks ?? []).filter(check =>
    check.level === 'advisory' && check.status !== 'implemented');
  const preservedRoutes = (design.changes ?? [])
    .filter(change => change.kind === 'preserve' &&
      (checkedRequirements.has(change.id) || checkedRequirements.has('intent:preserve')))
    .flatMap(change => (change.refIds ?? []).map(id => referenceSummary(id, design)));
  const prompt = [
    `# Cthru architecture ${purpose} request`,
    '',
    hasSavedDesignFile
      ? `Read the attached design as the complete architectural specification. Its filename is ${designFile}.`
      : `This prompt summarizes an unsaved Cthru design. Export the current revision as ${designFile} before asking an agent to consume the portable design directly.`,
    `Design ID: ${design.id}`,
    `Design revision: ${design.revision}`,
    `Design status: ${design.status}`,
    `Repository: ${design.baseline?.repository?.name ?? 'unspecified'}`,
    `Baseline snapshot: ${design.baseline?.snapshotRevision ?? 'unspecified'}`,
    ...(design.baseline?.reproducibility?.scannerVersion
      ? [`Scanner: ${design.baseline.reproducibility.scannerVersion}`] : []),
    ...(design.baseline?.reproducibility?.sourceCommit
      ? [`Baseline commit: ${design.baseline.reproducibility.sourceCommit}`] : []),
    ...(design.lineage ? [
      `Alternative of: ${design.lineage.parentDesignId} revision ${design.lineage.parentRevision}`,
      `Alternative rationale: ${text(design.lineage.rationale) || 'No rationale recorded.'}`,
    ] : []),
    '',
    '## Task',
    purposeTask(purpose),
    ...(purpose === 'follow-up' ? [
      statusSummary(report),
      ...(openChecks.length ? ['Required acceptance checks needing work:', bullets(openChecks.map(describeAcceptanceResult))] : []),
      ...(preservedRoutes.length ? ['Keep these direct dependencies while investigating the linked checks:', bullets(preservedRoutes)] : []),
      ...(advisoryChecks.length ? ['Advisory acceptance evidence (non-blocking):', bullets(advisoryChecks.map(describeAcceptanceResult))] : []),
    ] : []),
    '',
    '## User intent',
    `Objective: ${text(design.intent?.objective) || 'No objective recorded.'}`,
    `Reasoning: ${text(design.intent?.reasoning) || 'No reasoning recorded.'}`,
    'Constraints:',
    bullets(design.intent?.constraints),
    'Behavior to preserve:',
    bullets(design.intent?.preserve),
    'Outstanding questions:',
    bullets(design.intent?.questions),
    `Scope: ${text(design.intent?.scope) || 'No additional scope note recorded.'}`,
    `Design notes: ${text(design.intent?.notes) || 'No additional notes recorded.'}`,
    ...(readiness.length ? ['', '## Readiness warnings', bullets(readiness)] : []),
    '',
    '## Proposed modules',
    bullets(modules.map(module => moduleSummary(module, design))),
    '',
    '## Requested architecture changes',
    changes.length ? changes.map(change => changeSummary(change, design)).join('\n\n') : 'No individual architecture edits listed.',
    '',
    ...(purpose !== 'follow-up' ? ['## Current verification', statusSummary(report)] : []),
    ...(resultLines(report, purpose).length ? [
      '',
      bullets(resultLines(report, purpose).map(item => `${item.id}: ${item.status}. ${item.reason}`)),
    ] : []),
    ...(purpose === 'follow-up' ? [] : ['Requirement-specific acceptance checks:', bullets(acceptanceLines(design, report))]),
    '',
    '## Governance',
    governanceSummary(design, report),
    'Intentional exceptions:',
    bullets((design.governance?.exceptions ?? []).map(item =>
      typeof item === 'string' ? item : `${item.ruleId}: ${item.reason}` +
        (item.owner ? `; owner ${item.owner}` : '') +
        (item.approvedBy ? `; approved by ${item.approvedBy}` : '') +
        (item.reviewAfter ? `; review after ${item.reviewAfter}` : '')
    )),
    '',
    '## Acceptance',
    'Use the selected underlying reference IDs to avoid changing parallel relationships. Treat unresolved endpoints, intent requirements and questions as decisions requiring investigation. Editor layout does not authorize source changes. Source-supported contract structure does not establish runtime behavior or passing tests. A source-backed assessment must cite exact current file IDs and one-based line ranges and list only the Poteto rule IDs it actually relied on; citations do not establish that a test passed. Apply the actual current Poteto rules reported by the checkout, including unlinked rules that govern an affected path. Cite changed files and functions, record test execution separately, rescan with Cthru, and verify this exact design revision.',
    '',
    'Run:',
    `node "<path-to-cthru>/src/cli.js" design diff "${designFile}" --repo <checkout>`,
    `node "<path-to-cthru>/src/cli.js" design verify "${designFile}" --repo <checkout>`,
  ].join('\n');
  if (prompt.length <= MAX_PROMPT_CHARS) return prompt;
  return `${prompt.slice(0, MAX_PROMPT_CHARS - 260)}\n\n[Summary truncated to keep this request bounded. Read the supplied design file for every remaining change and field.]\n`;
}

export const DESIGN_PROMPT_PURPOSES = Object.freeze([...PURPOSES]);
