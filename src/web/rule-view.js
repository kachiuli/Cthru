import { action, badge, button, cats, esc, icon, moduleLoadLabel, words, selectionTitle } from "./items.js";
import { maintenancePresentation } from "./poteto-maintenance.ts";
import { dependencyBindingLabel, dependencyTypeLabel } from "../dependency-description.js";
import { latestExecutionEvidence } from "../design/verification-presentation.js";
import { MAX_FILES } from "../scan-options.js";

// A connection provides evidence at both ends. Only its callers are default rule subjects.
export function ruleSelection(item, idx) {
  if (!item || item.kind === 'repository') return null;
  const connection = ['connection', 'edge', 'relationship', 'external', 'unresolved'].includes(item.kind);
  const records = item.kind === 'connection'
    ? (item.record.members ?? []).map(id => idx.getAny(id)?.record)
    : [item.record];
  const sources = connection ? records.map(record => record?.sourceId) : [item.id];
  const files = sources.map(id => idx.getAny(id)?.file ? [idx.getAny(id).file.id] : idx.filesForNode(id));
  const complete = files.length && files.every(ids => ids.length);
  return {
    title: selectionTitle(item, idx), connection,
    ids: complete ? [...new Set(files.flat())] : [],
    targets: connection ? [...new Set(records.flatMap(r => idx.filesForNode(r?.targetId)))] : [],
  };
}

const codeGlob = '**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
const splitPaths = value => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const yamlList = values => values.length
  ? '\n' + values.map(value => '    - ' + JSON.stringify(value)).join('\n')
  : ' []';

function starterYaml(fields, paths) {
  const title = fields.draftTitle.value.trim();
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const include = splitPaths(fields.draftPaths.value).map(path => paths.get(path) ?? path);
  const targets = splitPaths(fields.draftTargets.value);
  return `id: ${id || '""'}
title: ${JSON.stringify(title)}
requirement: ${JSON.stringify(fields.draftRequirement.value.trim())}
categories:
  - ${fields.draftLens.value}
scope:
  include:${yamlList(include)}
  exclude:${yamlList(splitPaths(fields.draftExclude.value))}
rationale: ${JSON.stringify(fields.draftReason.value.trim())}
` + (targets.length ? `check:
  kind: forbid-import
  targets:${yamlList(targets)}
` : '');
}

const statusTone = (status) =>
  ({
    failed: "red",
    "policy-conflict": "red",
    findings: "amber",
    incomplete: "amber",
    clear: "green",
    "violation-found": "red",
    "no-violation-found": "green",
    "not-evaluated": "slate",
    unresolved: "amber",
    applies: "blue",
    excluded: "slate",
  })[status] ?? "slate";

const statusText = (status) =>
  ({
    failed: "Gate failed",
    "policy-conflict": "Conflicting requirements",
    findings: "Findings reported",
    incomplete: "Evaluation incomplete",
    clear: "No confirmed violations",
    "violation-found": "Violation found",
    "no-violation-found": "No violation found within the evaluated scope",
    "not-evaluated": "Not evaluated",
    unresolved: "Unresolved or stale evidence",
    applies: "Applies",
    excluded: "Excluded",
  })[status] ?? words(status);

const list = (values) =>
  values?.length
    ? `<ul>${values.map((value) => `<li>${esc(value)}</li>`).join("")}</ul>`
    : '<p class="quiet">None</p>';

function workspaceRulePath(workspace, name = "") {
  if (!workspace) return name;
  const separator = workspace.includes("\\") ? "\\" : "/";
  const directory = `${workspace.replace(/[\\/]$/, "")}${separator}rules`;
  return name ? `${directory}${separator}${name}` : directory;
}

const indexesByView = new WeakMap();

function viewIndexes(view) {
  let indexes = indexesByView.get(view);
  if (!indexes) {
    indexes = {
      files: new Map(
        (view.snapshot?.files ?? []).map((file) => [file.id, file]),
      ),
      components: new Map(
        (view.snapshot?.components ?? []).map((component) => [
          component.id,
          component,
        ]),
      ),
    };
    indexesByView.set(view, indexes);
  }
  return indexes;
}

const fileMap = (view) => viewIndexes(view).files;
const componentMap = (view) => viewIndexes(view).components;
const RULE_RESULT_PAGE_SIZE = 40;

function previewPage(values, page, kind, label, serverPage = null) {
  const limit = serverPage?.limit ?? RULE_RESULT_PAGE_SIZE;
  const total = serverPage?.total ?? values.length;
  const last = Math.max(0, Math.ceil(total / limit) - 1);
  const current = serverPage
    ? Math.min(Math.max(0, Math.floor(serverPage.offset / limit)), last)
    : Math.min(Math.max(0, Number(page) || 0), last);
  const start = serverPage?.offset ?? current * limit;
  const items = serverPage ? values : values.slice(start, start + limit);
  if (total <= RULE_RESULT_PAGE_SIZE) return { items, controls: '' };
  return {
    items,
    controls: `<nav class="rule-preview-pages" aria-label="${esc(label)} pages"><span>Showing ${start + 1}–${Math.min(total, start + items.length)} of ${total} ${esc(label)}.</span>` +
      (current ? `<button type="button" class="button" data-rule-preview-page="${kind}:${current - 1}">Previous</button>` : '') +
      (current < last ? `<button type="button" class="button" data-rule-preview-page="${kind}:${current + 1}">Next</button>` : '') +
      '</nav>',
  };
}

function locate(label, id, kind, detail = "") {
  return `<button type="button" class="source-link" ${action("locate", id, kind)}>${icon(kind === "edge" ? "git-pull-request" : kind === "component" ? "folder" : "file-code-2", 14)}<span>${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ""}</button>`;
}

function categoryBadges(categories = []) {
  return categories
    .map((category) =>
      badge(category, cats.includes(category) ? "violet" : "slate"),
    )
    .join("");
}

function renderScopeEntries(
  view,
  entries = [],
  empty = "No files in this group.",
  options = {},
) {
  if (!entries.length) return `<p class="quiet">${esc(empty)}</p>`;
  const page = options.preview ? previewPage(entries, options.page, options.kind ?? 'scope',
    options.label ?? 'resolved subjects', options.pageMeta) : { items: entries, controls: '' };
  return `${page.controls}<div class="table-scroll"><table><thead><tr><th>Meaning</th><th>File</th><th>Resolution</th></tr></thead><tbody>${page.items
    .map((entry) => {
      const file = fileMap(view).get(entry.fileId);
      return `<tr><td>${badge(statusText(entry.status), statusTone(entry.status))}</td><td>${locate(entry.path ?? file?.path ?? entry.fileId, entry.fileId, "file")}</td><td>${esc(entry.reason ?? "")}</td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

function renderFileIds(view, ids = [], tone = "blue", empty = "None", options = {}) {
  const files = fileMap(view);
  const page = options.preview
    ? previewPage(ids, options.page, options.kind, options.label, options.pageMeta)
    : { items: ids, controls: '' };
  if (!ids.length && !options.pageMeta?.total) return `<p class="quiet">${esc(empty)}</p>`;
  return `${page.controls}<ul class="scope-files">${page.items
    .map((id) => {
      const file = files.get(id);
      return `<li>${badge(tone === "green" ? "Newly included" : tone === "red" ? "Removed" : "Applies", tone)}${locate(file?.path ?? id, id, "file")}</li>`;
    })
    .join("")}</ul>`;
}

function renderComponents(view, ids = [], options = {}) {
  const components = componentMap(view);
  const page = options.preview
    ? previewPage(ids, options.page, 'components', 'components', options.pageMeta)
    : { items: ids, controls: '' };
  if (!ids.length && !options.pageMeta?.total) return '<p class="quiet">No components included.</p>';
  return `${page.controls}<ul>${page.items
    .map((id) => {
      const component = components.get(id);
      return `<li>${locate(component?.path ?? component?.name ?? id, id, "component", id)}</li>`;
    })
    .join("")}</ul>`;
}

export function ruleCoverage(view, evaluation) {
  const included = new Set(evaluation.included ?? []);
  const excluded = new Set(evaluation.excluded ?? []);
  const findingsByFile = new Map();
  for (const { fileId, status } of evaluation.findings ?? []) {
    const counts = findingsByFile.get(fileId) ?? { violations: 0, unresolved: 0 };
    if (status === "violation-found") counts.violations++;
    if (status === "unresolved") counts.unresolved++;
    findingsByFile.set(fileId, counts);
  }
  const attemptedStatuses = new Set(["no-violation-found", "violation-found", "unresolved"]);
  const conclusiveStatuses = new Set(["no-violation-found", "violation-found"]);
  const attempted = new Set((evaluation.evaluations ?? [])
    .filter(result => attemptedStatuses.has(result.status)).map(result => result.fileId));
  const conclusive = new Set((evaluation.evaluations ?? [])
    .filter(result => conclusiveStatuses.has(result.status)).map(result => result.fileId));
  const evaluationByFile = new Map((evaluation.evaluations ?? []).map(result => [result.fileId, result]));
  const containers = [
    ...(view.snapshot?.components ?? []).map((component) => ({
      id: component.id,
      kind: "component",
      label: component.path,
      fileIds: component.fileIds,
    })),
    ...(view.agentAnalysis?.groups ?? []).map((group) => ({
      id: group.id,
      kind: "group",
      label: group.title,
      fileIds: group.fileIds,
      stale: group.stale,
    })),
  ];
  return containers.flatMap((container) => {
    const governed = container.fileIds.filter((fileId) => included.has(fileId));
    const exceptions = container.fileIds.filter((fileId) =>
      excluded.has(fileId),
    );
    if (!governed.length && !exceptions.length) return [];
    const state =
      governed.length === container.fileIds.length
        ? "full"
        : governed.length > 0
          ? "partial"
          : "excluded";
    return [
      {
        id: container.id,
        kind: container.kind,
        label: container.label,
        stale: container.stale,
        state,
        included: governed.length,
        excluded: exceptions.length,
        total: container.fileIds.length,
        evaluated: governed.some(id => attempted.has(id)),
        attempted: governed.filter(id => attempted.has(id)).length,
        conclusive: governed.filter(id => conclusive.has(id)).length,
        checked: governed.filter(id => conclusive.has(id)).length,
        unevaluated: governed.filter(id => !attempted.has(id)).length,
        unknownFiles: governed.filter(id => evaluationByFile.get(id)?.status === "unresolved").length,
        clearFiles: governed.filter(id => evaluationByFile.get(id)?.status === "no-violation-found").length,
        violatingFiles: governed.filter(id => evaluationByFile.get(id)?.status === "violation-found").length,
        unresolvedFiles: governed.filter(id => evaluationByFile.get(id)?.status === "unresolved").length,
        violations: governed.reduce((sum, id) => sum + (findingsByFile.get(id)?.violations ?? 0), 0),
        unresolved: governed.reduce((sum, id) => sum + (findingsByFile.get(id)?.unresolved ?? 0), 0),
      },
    ];
  });
}

function renderCoverage(view, evaluation) {
  const coverage = ruleCoverage(view, evaluation);
  if (!coverage.length)
    return '<p class="quiet">No component or semantic group is covered by this scope.</p>';
  return `<div class="coverage-grid">${coverage.map(item => {
    const scopeLabel = item.state === "full" ? "All files governed" : item.state === "partial" ? "Some files governed" : "Excluded";
    const scopeTone = item.state === "excluded" ? "slate" : "blue";
    const checkLabel = item.conclusive === item.included && item.included ? "All governed files conclusively evaluated" :
      item.attempted ? "Evaluation incomplete" : "Not evaluated";
    const checkTone = item.conclusive === item.included && item.included ? "green" : item.attempted ? "amber" : "slate";
    return `<button type="button" class="coverage-card ${item.state}" ${action("locate", item.id, item.kind)}>
      <strong>${esc(item.label)}</strong><span>${badge(item.kind === "group" ? "Semantic group" : "Component", item.kind === "group" ? "violet" : "blue")}${badge(scopeLabel, scopeTone)}${badge(checkLabel, checkTone)}${item.stale ? badge("Group needs refresh", "amber") : ""}</span>
      <span>Scope · ${item.included} of ${item.total} files governed${item.excluded ? ` · ${item.excluded} excluded` : ""}</span>
      <span>Evaluation · ${item.attempted} attempted · ${item.conclusive} conclusive${item.unknownFiles ? ` · ${item.unknownFiles} unresolved` : ""}${item.unevaluated ? ` · ${item.unevaluated} not evaluated` : ""}</span>
      <span>${item.clearFiles} clear ${item.clearFiles === 1 ? "file" : "files"} · ${item.violatingFiles} violating ${item.violatingFiles === 1 ? "file" : "files"} · ${item.unresolvedFiles} unresolved ${item.unresolvedFiles === 1 ? "file" : "files"}</span>
      <span class="${item.violations ? "coverage-violation" : ""}">${item.violations} confirmed violation finding${item.violations === 1 ? "" : "s"}</span>
      <span class="${item.unresolved ? "coverage-unresolved" : ""}">${item.unresolved} unresolved finding${item.unresolved === 1 ? "" : "s"}</span></button>`;
  }).join("")}</div>`;
}

function renderFindings(view, findings = [], options = {}) {
  if (!findings.length && !options.pageMeta?.total)
    return '<p class="quiet">No check findings in this scope.</p>';
  const page = options.preview ? previewPage(findings, options.page, 'findings', 'findings', options.pageMeta)
    : { items: findings, controls: '' };
  return `${page.controls}<div class="table-scroll"><table><thead><tr><th>Finding</th><th>Source</th><th>Evidence</th></tr></thead><tbody>${page.items
    .map((finding) => {
      const id = finding.edgeId || finding.fileId;
      const kind = finding.edgeId ? "edge" : "file";
      const source =
        finding.sourcePath ??
        fileMap(view).get(finding.fileId)?.path ??
        finding.fileId;
      const line = finding.line
        ? `Line ${finding.line}`
        : "Structural evidence";
      return `<tr><td>${badge(statusText(finding.status), statusTone(finding.status))}<p>${esc(finding.message)}</p></td><td>${locate(source, finding.fileId, "file")}</td><td>${locate(line, id, kind)}</td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

function renderFindingChanges(view, comparison, options = {}) {
  if (!comparison?.comparedWithSaved)
    return '<p class="quiet">Save a first version to establish a finding baseline.</p>';
  const fields = ['added', 'removed', 'changed'];
  const total = fields.reduce((sum, field) =>
    sum + (comparison.pages?.[field]?.total ?? comparison[field]?.length ?? 0), 0);
  if (!total)
    return `<div class="finding-delta-note">${icon("circle-check", 15)}<p>No finding changes. The saved and draft definitions report the same evidence on this snapshot.</p></div>`;
  const renderChanges = (field) => {
    const kind = `findingChanges.${field}`;
    const page = previewPage(comparison[field] ?? [], options.pages?.[kind], kind,
      `${field} finding changes`, comparison.pages?.[field]);
    if (!page.items.length && !comparison.pages?.[field]?.total) return '';
    return `<section><h5>${esc(words(field))}</h5>${page.controls}<div class="finding-deltas">${page.items.map((change) => {
    const finding = change.after ?? change.before;
    const source = finding?.sourcePath ?? fileMap(view).get(change.fileId)?.path ?? change.fileId;
    const changeKind = change.kind ?? field;
    const tone = changeKind === "added" ? "amber" : changeKind === "removed" ? "teal" : "blue";
    const status = changeKind === "changed"
      ? `${statusText(change.before.status)} → ${statusText(change.after.status)}`
      : statusText(finding?.status);
    const start = Math.max(1, Number(finding?.line) || 1);
    const end = finding?.line ? start + 12 : 40;
    return `<article class="finding-delta ${changeKind}"><header>${badge(words(changeKind), tone)}${badge(status, tone)}</header><p>${esc(change.reason)}</p><div class="finding-delta-links"><button type="button" class="source-link" data-rule-preview-source="${esc(change.fileId)}" data-line="${start}" data-end="${end}">${icon("code-xml", 14)}<span>${esc(source)}${finding?.line ? `:${finding.line}` : ""}</span></button>${change.edgeId ? `<code title="Structural edge ID">${esc(change.edgeId)}</code>` : ""}</div></article>`;
    }).join("")}</div></section>`;
  };
  return `<div class="finding-delta-note">${icon("info", 15)}<p>${esc(comparison.note)}</p></div>${fields.map(renderChanges).join('')}`;
}

function renderEvaluations(view, evaluations = [], options = {}) {
  if (!evaluations.length && !options.pageMeta?.total)
    return '<p class="quiet">No files were evaluated.</p>';
  const page = options.preview ? previewPage(evaluations, options.page, 'evaluations', 'evaluations', options.pageMeta)
    : { items: evaluations, controls: '' };
  return `${page.controls}<div class="table-scroll"><table><thead><tr><th>Result</th><th>File</th><th>Meaning</th></tr></thead><tbody>${page.items.map((item) => `<tr><td>${badge(item.statusLabel ?? statusText(item.status), statusTone(item.status))}</td><td>${locate(item.path ?? item.fileId, item.fileId, "file")}</td><td>${esc(item.reason)}</td></tr>`).join("")}</tbody></table></div>`;
}

const DEPENDENCY_PAGE_SIZE = 40;

function renderDependencyContext(view, dependencies = [], options = {}) {
  if (!dependencies.length && !options.pageMeta?.total)
    return '<p class="quiet">No dependency context for the included files.</p>';
  const sorted = [...dependencies].sort((left, right) =>
    String(left.sourcePath ?? left.sourceFileId).localeCompare(String(right.sourcePath ?? right.sourceFileId)) ||
    Number(left.line ?? 0) - Number(right.line ?? 0) ||
    String(left.targetPath ?? left.specifier).localeCompare(String(right.targetPath ?? right.specifier)));
  const total = options.pageMeta?.total ?? sorted.length;
  const limit = options.pageMeta?.limit ?? DEPENDENCY_PAGE_SIZE;
  const lastPage = Math.max(0, Math.ceil(total / limit) - 1);
  const page = options.pageMeta
    ? Math.floor(options.pageMeta.offset / limit)
    : Math.min(Math.max(0, Number(options.page) || 0), lastPage);
  const start = options.pageMeta?.offset ?? page * limit;
  const visible = options.pageMeta ? sorted : sorted.slice(start, start + limit);
  const sourceTotals = new Map();
  for (const dependency of sorted) {
    const key = dependency.sourceFileId ?? dependency.sourcePath ?? "Unknown source";
    sourceTotals.set(key, (sourceTotals.get(key) ?? 0) + 1);
  }
  const groups = new Map();
  for (const dependency of visible) {
    const key = dependency.sourceFileId ?? dependency.sourcePath ?? "Unknown source";
    const entries = groups.get(key) ?? [];
    entries.push(dependency);
    groups.set(key, entries);
  }
  const rendered = [...groups].sort(([, left], [, right]) =>
    String(left[0]?.sourcePath ?? left[0]?.sourceFileId).localeCompare(String(right[0]?.sourcePath ?? right[0]?.sourceFileId)))
    .map(([sourceKey, entries], groupIndex) => {
      const source = entries[0].sourcePath ?? fileMap(view).get(entries[0].sourceFileId)?.path ?? entries[0].sourceFileId ?? "Unknown source";
      const rows = entries.map(dependency => {
        const bindings = (dependency.bindings ?? []).map(dependencyBindingLabel);
        const target = dependency.targetPath ?? dependency.specifier ?? "Unknown target";
        const operation = bindings.length ? bindings.join(", ") : dependency.specifier ?? dependencyTypeLabel(dependency);
        const route = `${source} → ${target}`;
        return `<tr><td>${locate(route, dependency.edgeId, "edge", dependency.line ? `Line ${dependency.line}` : "")}</td><td>${esc(dependencyTypeLabel(dependency))}${operation ? `<br><small>${esc(operation)}</small>` : ""}</td><td>${dependency.targetFileId ? locate(target, dependency.targetFileId, "file") : esc(target)}</td><td>${badge(`${moduleLoadLabel(dependency)} · ${words(dependency.resolution)}`, dependency.resolution === "unresolved" || dependency.moduleLoad === "uncertain" ? "amber" : "slate")}</td></tr>`;
      }).join("");
      const total = sourceTotals.get(sourceKey) ?? entries.length;
      const count = total === entries.length
        ? `${total} ${total === 1 ? "reference" : "references"}`
        : `${entries.length} shown here · ${total} total references`;
      return `<details class="dependency-context-group" ${groupIndex === 0 ? "open" : ""}><summary>${esc(source)} · ${count}</summary><div class="table-scroll"><table><thead><tr><th>Source → target</th><th>Imported interface</th><th>Target</th><th>Resolution</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
    }).join("");
  const end = start + visible.length;
  const buttonFor = (label, targetPage, disabled) => options.preview
    ? `<button type="button" class="button" data-rule-preview-dependency-page="${targetPage}" ${disabled ? "disabled" : ""}>${label}</button>`
    : `<button type="button" class="button" ${action("rule-dependency-page", String(targetPage), options.pageKey ?? "")} ${disabled ? "disabled" : ""}>${label}</button>`;
  const controls = lastPage
    ? `<div class="rule-dependency-pagination">${buttonFor("Previous references", page - 1, page === 0)}<span>Page ${page + 1} of ${lastPage + 1}</span>${buttonFor("Next references", page + 1, page === lastPage)}</div>`
    : "";
  return `<div class="rule-dependency-context" data-rule-dependency-context="${esc(options.pageKey ?? "")}" tabindex="-1"><p class="quiet">Showing ${start + 1}–${end} of ${total} dependency references.</p>${rendered}${controls}</div>`;
}

function renderConflict(conflict) {
  const potential = conflict.status === "potential";
  const rules = (conflict.ruleIds ?? [conflict.ruleId]).filter(Boolean);
  return `<div class="notice">${badge(potential ? "Potential conflict" : "Policy conflict", potential ? "amber" : "red")}<p>${esc(conflict.message)}</p>${rules.map(id => `<button type="button" class="text-link" ${action("rule", id, "rule")}>${esc(id)}</button>`).join(" ")}</div>`;
}

function renderRelationships(view, ruleId) {
  const relationships = view.relationships ?? {};
  const overlaps = (relationships.overlaps ?? []).filter((item) =>
    item.ruleIds?.includes(ruleId),
  );
  const conflicts = [...(relationships.conflicts ?? []), ...(relationships.potentialConflicts ?? [])].filter(
    (item) => item.ruleId === ruleId || item.ruleIds?.includes(ruleId),
  );
  if (!overlaps.length && !conflicts.length)
    return '<p class="quiet">No overlapping or contradictory requirements detected.</p>';
  return `<div class="rule-relationships">${conflicts.map(renderConflict).join("")}${overlaps
    .map((overlap) => {
      const others = overlap.ruleIds.filter((id) => id !== ruleId);
      const fileCount = overlap.fileCount ?? overlap.fileIds?.length ?? 0;
      return `<div>${badge("Overlapping scope", "amber")} <span>${esc(fileCount)} shared ${fileCount === 1 ? "file" : "files"} with </span>${others.map((id) => `<button class="text-link" ${action("rule", id, "rule")}>${esc(id)}</button>`).join(", ")}</div>`;
    })
    .join("")}</div>`;
}

function renderAgentAssessments(view, ruleId) {
  const assessments = (view.agentAnalysis?.assessments ?? []).filter(
    (item) => item.ruleId === ruleId,
  );
  if (!assessments.length)
    return '<p class="quiet">No coding-agent assessment has been submitted for this requirement.</p>';
  return assessments
    .map(
      (
        item,
      ) => `<article class="agent-rule-assessment ${item.stale ? "stale" : ""}">
    <header>${badge("Agent assessment", "violet")}${item.scope === 'files' ? badge("File-scoped review", "blue") : badge("Whole-rule review", "slate")}${item.stale ? badge("Needs refresh", "amber") : ""}<span>${item.fileIds.length} evaluated scope files${item.scope === 'files' ? ' only' : ''}</span></header>
    <h4>${esc(statusText(item.assessment))}</h4><p>${esc(item.reasoning)}</p>
    ${item.uncertainty ? `<p class="assessment-uncertainty">Uncertainty: ${esc(item.uncertainty)}</p>` : ""}
    <div class="assessment-evidence">${
      (item.evidence ?? [])
        .map((ref) => {
          const file = fileMap(view).get(ref.fileId);
          return `<button class="source-link" ${action("source", ref.fileId)} data-line="${ref.startLine}" data-end="${ref.endLine}">${icon("code-xml", 14)}${esc(file?.path ?? ref.fileId)}:${ref.startLine}</button>`;
        })
        .join("") || '<p class="quiet">No source references attached.</p>'
    }</div>
  </article>`,
    )
    .join("");
}

function governedCheckCounts(evaluation, applied) {
  const governed = new Set(applied.map(item => item.fileId));
  const results = (evaluation.evaluations ?? []).filter(item => governed.has(item.fileId));
  const attempted = new Set(results.filter(item =>
    ["no-violation-found", "violation-found", "unresolved"].includes(item.status)).map(item => item.fileId)).size;
  const checked = new Set(results.filter(item =>
    ["no-violation-found", "violation-found"].includes(item.status)).map(item => item.fileId)).size;
  const unresolved = new Set(results.filter(item => item.status === "unresolved").map(item => item.fileId)).size;
  return { attempted, checked, unresolved, unevaluated: Math.max(0, governed.size - attempted) };
}

function renderRuleExamples(rule) {
  const allowed = rule.examples?.allowed ?? [];
  const forbidden = rule.examples?.forbidden ?? [];
  if (!allowed.length && !forbidden.length) return '<span class="quiet">No examples recorded.</span>';
  const items = (title, values, tone) => values.length
    ? `<div><strong>${badge(title, tone)}</strong><ul>${values.map(value => `<li>${esc(value)}</li>`).join("")}</ul></div>` : "";
  return `<div class="rule-examples">${items("Allowed", allowed, "green")}${items("Forbidden", forbidden, "red")}</div>`;
}

function renderAuthorityReview(entry) {
  const reviews = entry.authorityReview ?? [];
  if (!reviews.length) return '<span class="quiet">No exact authority passage linked.</span>';
  return `<div class="authority-review">${reviews.map(item => {
    const tone = item.status === 'current' ? 'green' : 'amber';
    const message = item.status === 'current' ? 'Passage current' : item.status === 'changed'
      ? 'Passage changed · review and replace the saved fingerprint to reaffirm'
      : item.status === 'undeclared' ? 'Path is not declared by the project profile' : 'Passage is unavailable';
    return `<div>${badge(message, tone)} <code>${esc(item.path)}:${item.startLine}-${item.endLine}</code>${item.currentFingerprint ? `<br><small>Current: ${esc(item.currentFingerprint)}</small>` : ''}</div>`;
  }).join("")}</div>`;
}

function latestRuleRun(view, ruleId) {
  const retained = view.latestRuleRuns?.[ruleId];
  const runs = [
    ...(view.verificationRuns ?? []).filter(run => run.scope?.ruleIds?.includes(ruleId)),
    ...(retained && !(view.verificationRuns ?? []).some(run => run.id === retained.id) ? [retained] : []),
  ];
  if (!runs.length) return '<span class="quiet">No recorded execution linked to this rule.</span>';
  const run = latestExecutionEvidence(runs);
  const hasPerRuleValidity = Array.isArray(run.staleRuleIds) || Array.isArray(run.untrackedRuleIds);
  const stale = run.staleSnapshot || run.staleMembership || run.snapshotRevision !== view.snapshot?.revision ||
    run.staleRuleIds?.includes(ruleId) || run.untrackedRuleIds?.includes(ruleId) ||
    (!hasPerRuleValidity && run.stale);
  const scoped = run.scope?.kind !== 'repository';
  const scopeCount = run.scope?.memberCount ?? run.scope?.fileIds?.length;
  const label = stale ? 'Older evidence' : scoped ? `Scoped ${words(run.status)}` : words(run.status);
  const tone = stale || scoped ? 'amber' : run.status === 'passed' ? 'green' : 'red';
  const scope = scoped
    ? ` <small>Exact scope · ${scopeCount ? fileCount(scopeCount) : esc(run.scope?.label ?? run.scope?.nodeId ?? 'selected area')}</small>`
    : '';
  return `${badge(label, tone)} <code>${esc(run.command ?? run.id)}</code>${scope}`;
}

function renderRuleDetail(view, entry, options = {}) {
  if (!entry)
    return '<section class="panel"><p class="quiet">Create a rule to preview its scope against this snapshot.</p></section>';
  const { rule, evaluation } = entry;
  const applied =
    evaluation.scope?.filter((item) => item.status === "applies") ?? [];
  const excluded =
    evaluation.scope?.filter((item) => item.status === "excluded") ?? [];
  const projectRule = entry.source === 'project';
  const path = projectRule ? entry.projectPath : workspaceRulePath(view.workspace, entry.name);
  const confirmed = (evaluation.findings ?? []).filter((finding) => finding.status === "violation-found").length;
  const unresolved = (evaluation.findings ?? []).filter((finding) => finding.status === "unresolved").length;
  const checks = governedCheckCounts(evaluation, applied);
  const recipients = projectRule
    ? (view.potetoProject?.profile?.agents ?? []).map(words)
    : ['Local workspace'];
  const rolloutStage = projectRule
    ? ({ advisory: 'Team advisory', new: 'New findings gate', all: 'Full gate' }[view.potetoProject?.profile?.ci] ?? 'Team advisory')
    : 'Candidate';
  return `<section class="panel rule-detail">
    <header class="panel-head"><div><span class="eyebrow">${esc(rule.id)}</span><h2>${esc(rule.title)}</h2></div><div class="panel-actions">${button("Show scope on map", "scope-map", "map", "button", rule.id, "rule")}${button("Edit rule", "edit-rule", "pencil", "button primary", rule.id, "rule")}${button(projectRule ? "Prepare retirement patch" : "Archive rule", "archive-rule", "archive", "button", rule.id, "rule")}</div></header>
    <div class="rule-copy"><p>${esc(rule.requirement)}</p><div class="category-list">${categoryBadges(rule.categories)}${entry.stale ? badge("Last valid version", "amber") : ""}</div></div>
    ${entry.stale ? '<div class="notice warning"><strong>Current rule needs repair.</strong><p>Scope, checks, and findings below come from the last valid definition and are advisory until the rule file is repaired.</p></div>' : ''}
    <section class="delivery-links"><strong>${projectRule ? 'Project requirement' : 'Local workspace rule'}</strong><span>Rollout: ${esc(rolloutStage)}</span><span>Recipients: ${recipients.length ? esc(recipients.join(', ')) : 'none configured'}</span><span>${Object.keys(rule.instructions ?? {}).length ? `Guidance for ${esc(Object.keys(rule.instructions).join(', '))}` : 'No task-specific guidance'}</span>${button("Who receives this rule?", "rule-delivery", "users", "button", rule.id, "rule")}</section>
    <div class="rule-overview" aria-label="Rule evaluation summary"><div><span>Governed files</span><strong>${applied.length}</strong></div><div><span>Attempted files</span><strong>${checks.attempted}</strong></div><div><span>Conclusive files</span><strong>${checks.checked}</strong></div><div class="${checks.unresolved ? "warning" : ""}"><span>Unresolved files</span><strong>${checks.unresolved}</strong></div><div class="${checks.unevaluated ? "warning" : ""}"><span>Not evaluated</span><strong>${checks.unevaluated}</strong></div><div><span>Excluded</span><strong>${excluded.length}</strong></div><div class="${confirmed ? "danger" : ""}"><span>Confirmed violation findings</span><strong>${confirmed}</strong></div><div class="${unresolved ? "warning" : ""}"><span>Unresolved findings</span><strong>${unresolved}</strong></div></div>
    <dl class="kv"><div><dt>Rationale</dt><dd>${esc(rule.rationale)}</dd></div><div><dt>Rule file</dt><dd><code>${esc(path)}</code></dd></div><div><dt>Scope includes</dt><dd>${list(rule.include)}</dd></div><div><dt>Scope excludes</dt><dd>${list(rule.exclude)}</dd></div><div><dt>Structural check</dt><dd>${rule.check ? `${badge(words(rule.check.kind), "blue")}${list(rule.check.targets)}` : '<span class="quiet">No supported check. Scope still applies and evaluation is labelled Not evaluated.</span>'}</dd></div><div><dt>Latest linked execution</dt><dd>${latestRuleRun(view, rule.id)}</dd></div><div><dt>Authority passage</dt><dd>${renderAuthorityReview(entry)}</dd></div><div><dt>Examples</dt><dd>${renderRuleExamples(rule)}</dd></div></dl>
    <section><h3>Scope result ${badge(entry.stale ? "Last valid result · needs repair" : evaluation.statusLabel ?? statusText(evaluation.status), entry.stale ? "amber" : statusTone(evaluation.status))}</h3><p class="quiet">Scope determines the files governed by the rule. Dependency targets remain context and do not enter scope automatically.</p>${renderScopeEntries(view, [...applied, ...excluded])}</section>
    <section><h3>Coverage by component</h3><p class="quiet">Partial coverage means only some members of the component are governed.</p>${renderCoverage(view, evaluation)}</section>
    <section><h3>Evaluation by file</h3>${renderEvaluations(view, evaluation.evaluations)}</section>
    <section><h3>Findings</h3>${renderFindings(view, evaluation.findings)}</section>
    <section><h3>Dependency context</h3><p class="quiet">These connections help explain the governed files. They are separate from scope and compliance findings.</p>${renderDependencyContext(view, evaluation.dependencyContext, { page: options.dependencyPages?.[rule.id], pageKey: rule.id })}</section>
    <section><h3>Coding-agent assessments</h3><p class="quiet">Assessments are source-backed interpretations. They are separate from deterministic checks and test execution.</p>${renderAgentAssessments(view, rule.id)}</section>
    <section><h3>Overlaps and conflicts</h3>${renderRelationships(view, rule.id)}</section>
  </section>`;
}

export function renderRuleArchivePreview(preview) {
  const impact = preview?.impact ?? {};
  if (!preview) return '<p class="quiet">Choose a rule to review its retirement impact.</p>';
  return `<section class="rule-archive-preview"><h2>${esc(preview.source === 'project' ? 'Prepare rule retirement' : 'Archive rule')}</h2>
    <p><strong>${esc(preview.title)}</strong> · <code>${esc(preview.ruleId)}</code></p>
    <p>Archiving stops this requirement from governing future analysis. Existing source, recorded evidence, and coding-agent history remain unchanged.</p>
    <dl class="kv"><div><dt>Governed files</dt><dd>${Number(impact.governedFiles) || 0}</dd></div><div><dt>Current findings</dt><dd>${Number(impact.findings) || 0}</dd></div><div><dt>Agent assessments</dt><dd>${Number(impact.assessments) || 0}</dd></div><div><dt>Recorded runs</dt><dd>${Number(impact.verificationRuns) || 0}</dd></div><div><dt>Overlaps</dt><dd>${Number(impact.overlaps) || 0}</dd></div><div><dt>Conflicts</dt><dd>${Number(impact.conflicts) || 0}</dd></div></dl>
    ${preview.source === 'project'
      ? '<p class="notice">This requirement belongs to the repository. Download and review the patch, then apply it through the normal coding workflow.</p>'
      : '<p class="notice warning">The YAML file will move to this analysis workspace’s archived-rules folder. The mapped repository will not change.</p>'}
  </section>`;
}

const maintenanceItems = (collection) => collection?.items ?? [];
const maintenanceTotal = (collection) => collection?.total ?? maintenanceItems(collection).length;

function renderMaintenanceFindings(view, title, collection, tone, empty) {
  const items = maintenanceItems(collection);
  const total = maintenanceTotal(collection);
  if (!items.length) return `<div class="maintenance-list empty-result"><h4>${esc(title)}</h4><p class="quiet">${esc(total ? "No results from this category on the current page." : empty)}</p></div>`;
  return `<div class="maintenance-list"><h4>${esc(title)} ${badge(String(total), tone)}</h4>${items.map((finding) => {
    const file = finding.fileId ? fileMap(view).get(finding.fileId) :
      [...fileMap(view).values()].find((candidate) => candidate.path === finding.sourcePath);
    const selectionId = finding.selectionId ?? finding.edgeId ?? file?.id;
    const selectionKind = finding.selectionKind ?? (finding.edgeId ? "edge" : file ? "file" : null);
    const ruleAvailable = (view.rules ?? []).some((entry) => entry.rule.id === finding.ruleId);
    const label = finding.sourcePath ?? file?.path ?? selectionId ?? finding.ruleId ?? "Unavailable subject";
    const waiver = finding.waiver ? ` · Exception: ${finding.waiver.reason}${finding.waiver.owner ? ` · Owner ${finding.waiver.owner}` : ''}${finding.waiver.reviewAfter ? ` · Review ${finding.waiver.reviewAfter}` : ''}${finding.waiverStatus && finding.waiverStatus !== 'current' ? ` · ${words(finding.waiverStatus)}` : ''}` : '';
    const detail = (finding.message ?? finding.reason ?? finding.status ?? "") + waiver;
    if (selectionId && selectionKind)
      return `<button type="button" class="maintenance-finding" ${action("locate", selectionId, selectionKind)}><span>${esc(label)}</span><small>${esc(detail)}</small></button>`;
    if (ruleAvailable)
      return `<button type="button" class="maintenance-finding" ${action("rule", finding.ruleId, "rule")}><span>${esc(label)}</span><small>${esc(detail)} · Open the governing rule</small></button>`;
    return `<div class="maintenance-finding unavailable"><span>${esc(label)}</span><small>${esc(detail)} · The subject and rule are absent from the current map.</small></div>`;
  }).join("")}${total > items.length ? `<p class="quiet">Showing ${items.length} of ${total}. Use the browser result paging below to reach later records.</p>` : ""}</div>`;
}

function renderAuthority(view, authorities = []) {
  if (!authorities.length) return '<span class="quiet">None declared</span>';
  const byPath = new Map((view.snapshot?.files ?? []).map((file) => [file.path, file]));
  return authorities.map((authority) => {
    const file = byPath.get(authority);
    return file ? locate(authority, file.id, "file") : `<code>${esc(authority)}</code>`;
  }).join("");
}

function renderRollout(rollout) {
  if (!rollout) return '';
  const labels = { candidate: 'Candidate', advisory: 'Team advisory', new: 'New findings gate', all: 'Full gate' };
  const steps = rollout.steps.map(step => `<li class="${esc(step.status)}">${badge(step.status === 'complete' ? 'Complete' : step.status === 'current' ? 'Current' : 'Later', step.status === 'complete' ? 'green' : step.status === 'current' ? 'blue' : 'slate')}<strong>${labels[step.id]}</strong></li>`).join('');
  return `<section class="poteto-rollout"><h3>Rule rollout</h3><ol>${steps}</ol><p>${rollout.next ? `${rollout.promotionReady ? 'Ready to review promotion to' : 'Before promotion to'} <strong>${labels[rollout.next]}</strong>.` : 'Full enforcement is active.'}</p>${rollout.reasons?.length ? `<ul>${rollout.reasons.map(reason => `<li>${esc(reason)}</li>`).join('')}</ul>` : ''}</section>`;
}

export function renderProjectMaintenance(view, maintenance = { status: "idle" }) {
  const profile = view.potetoProject?.profile;
  if (!profile) return "";
  const result = maintenance.response ? maintenancePresentation(maintenance.response) : null;
  const sync = result?.sync;
  const scanSettings = result?.scanSettings ?? profile.scan;
  const status = result?.status ?? (maintenance.status === "loading" ? "loading" : "not-evaluated");
  const syncLabel = maintenance.status === "loading"
    ? "Checking agent projections…"
    : sync?.ok === true
      ? "Agent projections current"
      : sync?.ok === false
        ? "Agent projections need synchronization"
        : "Projection status unavailable";
  const profileCard = `<section class="panel poteto-profile"><header class="panel-head"><div><span class="eyebrow">Team Poteto profile</span><h2>${esc(profile.projectId)}</h2></div>${badge(statusText(status), statusTone(status))}</header>
    <dl class="kv"><div><dt>CI policy</dt><dd>${badge(words(profile.ci), profile.ci === "advisory" ? "slate" : "blue")}</dd></div><div><dt>Coding-agent adapters</dt><dd>${profile.agents?.length ? profile.agents.map((agent) => badge(words(agent), "violet")).join(" ") : '<span class="quiet">None configured</span>'}</dd></div><div><dt>Authority</dt><dd class="profile-authority">${renderAuthority(view, profile.authority)}</dd></div><div><dt>Projection status</dt><dd>${esc(syncLabel)}${sync?.files?.length ? `<br><small>${esc(sync.files.map((file) => file.path ?? file).join(", "))}</small>` : ""}</dd></div>${scanSettings ? `<div><dt>Scan budget</dt><dd>${esc(scanSettings.budgetMiB)} MiB${result?.scanSettingsSource?.budgetMiB ? ` · ${esc(words(result.scanSettingsSource.budgetMiB))}` : ""}</dd></div><div><dt>Inventory file limit</dt><dd>${esc(scanSettings.maxFiles ?? MAX_FILES)}${result?.scanSettingsSource?.maxFiles ? ` · ${esc(words(result.scanSettingsSource.maxFiles))}` : ""}</dd></div><div><dt>Source scope</dt><dd>${scanSettings.scope.map((item) => `<code>${esc(item)}</code>`).join(" ")}${result?.scanSettingsSource?.scope ? ` <small>· ${esc(words(result.scanSettingsSource.scope))}</small>` : ""}</dd></div>` : ""}</dl>
    ${maintenance.status === "error" ? `<div class="notice">${badge("Maintenance unavailable", "amber")}<p>${esc(maintenance.error)}</p></div>` : ""}</section>`;
  if (!result) return profileCard;
  const counts = result.counts ?? {};
  const conflicts = result.conflicts ?? { items: [], total: 0 };
  const potentialConflicts = result.potentialConflicts ?? { items: [], total: 0 };
  const conflictItems = [...maintenanceItems(conflicts), ...maintenanceItems(potentialConflicts)];
  const pages = [result.existing, result.introduced, result.resolved, result.uncertain,
    result.unresolved, result.incompleteSubjects, result.incompleteRules, result.waiversNeedingReview, conflicts, potentialConflicts];
  const nextOffsets = pages.filter(Boolean).map((page) => page.nextOffset).filter(Number.isSafeInteger);
  const nextOffset = nextOffsets.length ? Math.min(...nextOffsets) : null;
  const offset = pages.find((page) => Number.isSafeInteger(page?.offset))?.offset ?? maintenance.offset ?? 0;
  const limit = pages.find((page) => Number.isSafeInteger(page?.limit))?.limit ?? 200;
  const pageActions = offset || nextOffset !== null
    ? `<div class="maintenance-pagination"><button type="button" class="button" ${action("maintenance-page", String(Math.max(0, offset - limit)))} ${offset ? "" : "disabled"}>Previous results</button><span>Result offset ${offset.toLocaleString()}</span><button type="button" class="button" ${action("maintenance-page", String(nextOffset ?? offset))} ${nextOffset === null ? "disabled" : ""}>Next results</button></div>`
    : "";
  return `${profileCard}${renderRollout(result.rollout)}<section class="panel maintenance-panel"><header class="panel-head"><div><span class="eyebrow">Project-wide maintenance</span><h2>Current gate and reviewed debt</h2><p class="quiet">These classifications use the same project snapshot and baseline as the headless check.</p></div>${badge(statusText(result.status), statusTone(result.status))}</header>
    <div class="rule-overview maintenance-overview"><div><span>Accepted findings</span><strong>${Number(counts.existing ?? maintenanceTotal(result.existing) ?? 0)}</strong></div><div class="${Number(counts.introduced ?? 0) ? "danger" : ""}"><span>New findings</span><strong>${Number(counts.introduced ?? maintenanceTotal(result.introduced) ?? 0)}</strong></div><div><span>Resolved debt</span><strong>${Number(counts.resolved ?? maintenanceTotal(result.resolved) ?? 0)}</strong></div><div class="${Number(counts.uncertain ?? 0) ? "warning" : ""}"><span>Uncertain debt</span><strong>${Number(counts.uncertain ?? maintenanceTotal(result.uncertain) ?? 0)}</strong></div><div class="${maintenanceTotal(result.waiversNeedingReview) ? "warning" : ""}"><span>Exceptions to review</span><strong>${maintenanceTotal(result.waiversNeedingReview)}</strong></div><div class="${Number(counts.unresolved ?? 0) ? "warning" : ""}"><span>Unresolved evidence</span><strong>${Number(counts.unresolved ?? maintenanceTotal(result.unresolved) ?? 0)}</strong></div><div class="${Number(counts.incompleteRules ?? 0) ? "warning" : ""}"><span>Rules not evaluated</span><strong>${Number(counts.incompleteRules ?? maintenanceTotal(result.incompleteRules) ?? 0)}</strong></div><div class="${maintenanceTotal(conflicts) ? "danger" : ""}"><span>Rule conflicts</span><strong>${maintenanceTotal(conflicts)}</strong></div></div>
    ${maintenanceTotal(potentialConflicts) ? `<p>${maintenanceTotal(potentialConflicts)} potential ${maintenanceTotal(potentialConflicts) === 1 ? "conflict" : "conflicts"} involving future files.</p>` : ""}
    ${conflictItems.length ? `<div class="maintenance-conflicts">${conflictItems.map(renderConflict).join("")}</div>` : ""}
    <div class="maintenance-grid">${renderMaintenanceFindings(view, "New findings", result.introduced, "red", "No findings above the reviewed baseline.")}${renderMaintenanceFindings(view, "Accepted findings", result.existing, "slate", "No accepted debt in the current snapshot.")}${renderMaintenanceFindings(view, "Exceptions to review", result.waiversNeedingReview, "amber", "No exception review is due.")}${renderMaintenanceFindings(view, "Resolved debt", result.resolved, "green", "No baseline findings were resolved.")}${renderMaintenanceFindings(view, "Uncertain debt", result.uncertain, "amber", "No baseline decisions need more evidence.")}${renderMaintenanceFindings(view, "Unresolved structural evidence", result.unresolved, "amber", "No unresolved evidence in deterministic checks.")}${renderMaintenanceFindings(view, "Rules with no governed files", result.incompleteRules, "amber", "Every deterministic rule governs at least one file.")}${renderMaintenanceFindings(view, "Governed files not evaluated", result.incompleteSubjects, "amber", "Every governed subject with a deterministic check was evaluated.")}</div>${pageActions}</section>`;
}

export function renderRules(view, selectedRuleId, maintenance = { status: "idle" }, options = {}) {
  const entries = view.rules ?? [];
  const selected =
    entries.find((entry) => entry.rule.id === selectedRuleId) ?? entries[0];
  const errors = view.ruleErrors ?? [];
  return `<div class="rules-view">
    <div class="rules-maintenance">${renderProjectMaintenance(view, maintenance)}</div>
    <section class="panel rule-list"><header class="panel-head"><div><h2>Requirements</h2><p class="quiet">${view.potetoProject?.profile ? 'Project profile · ' + esc(view.potetoProject.profile.projectId) : 'Local workspace rules'}</p></div><div class="panel-actions">${view.potetoProject?.profile ? '' : button("Preview project setup", "poteto-adoption-preview", "package-plus", "button", selected?.rule.id ?? '', "rule")}${button("Use example", "example-rule", "file-plus-2")}${button("New rule", "new-rule", "plus", "button primary")}</div></header>
      ${errors.length ? `<div class="notice">${badge("Refresh issue", "amber")}<ul>${errors.map((error) => `<li>${esc(error)}</li>`).join("")}</ul><p>The last usable rule remains visible. Correct the workspace file, then choose Reload analysis.</p></div>` : ""}
      <div class="rule-rows">${
        entries.length
          ? entries
              .map((entry) => {
                const rule = entry.rule;
                const current = selected?.rule.id === rule.id;
                return `<button type="button" class="rule-row${current ? " selected" : ""}" ${action("rule", rule.id, "rule")} aria-pressed="${current}"><span><strong>${esc(rule.title)}</strong><small>${esc(rule.id)}</small></span><span>${badge(entry.evaluation.statusLabel ?? statusText(entry.evaluation.status), statusTone(entry.evaluation.status))}</span><span class="category-list">${categoryBadges(rule.categories)}</span></button>`;
              })
              .join("")
          : `<div class="empty"><p>No authored rules yet.</p><p class="quiet">${view.potetoProject?.profile ? 'Add a reviewed YAML rule under .poteto/rules/, then choose Reload analysis.' : 'Create one here or add a YAML file to the workspace rules directory, then choose Reload analysis.'}</p></div>`
      }</div>
      ${view.workspace ? `<footer><span class="quiet">${view.potetoProject?.profile ? 'Project rule directory' : 'Rule directory'}</span><code>${esc(view.potetoProject?.profile ? '.poteto/rules/' : workspaceRulePath(view.workspace, ""))}</code></footer>` : ""}
    </section>
    ${renderRuleDetail(view, selected, options)}
  </div>`;
}

const fileCount = (count) => count + (count === 1 ? " file" : " files");

function previewGraphEvaluation(preview) {
  if (!preview?.graphScope) return preview;
  return {
    ...preview,
    ...preview.graphScope,
    findingChanges: {
      ...preview.findingChanges,
      ...preview.graphScope.findingChanges,
    },
  };
}

export function renderRulePreview(preview, view, options = {}) {
  if (!preview)
    return '<p class="quiet">Preview resolves this draft against the current snapshot without saving it.</p>';
  const applied = preview.scope?.filter((item) => item.status === "applies") ?? [];
  const excluded = preview.scope?.filter((item) => item.status === "excluded") ?? [];
  const graphEvaluation = previewGraphEvaluation(preview);
  const checks = preview.summary
    ? {
        attempted: preview.summary.attempted,
        checked: preview.summary.conclusive,
        unresolved: preview.summary.unresolved,
        unevaluated: preview.summary.unevaluated,
      }
    : governedCheckCounts(preview, applied);
  const totals = preview.summary ?? {
    included: applied.length,
    excluded: excluded.length,
    added: preview.added.length,
    removed: preview.removed.length,
  };
  return `<div class="preview-content">
    <h3>Draft scope ${badge(preview.statusLabel ?? statusText(preview.status), statusTone(preview.status))}</h3>
    <p class="quiet">Applies means the file is a subject of this requirement. Excluded means an explicit exclusion won. Missing information is never shown as a pass.</p>
    <dl class="kv"><div><dt>Governed</dt><dd>${fileCount(totals.included)}</dd></div><div><dt>Attempted</dt><dd>${fileCount(checks.attempted)}</dd></div><div><dt>Conclusive</dt><dd>${fileCount(checks.checked)}</dd></div><div><dt>Unresolved</dt><dd>${fileCount(checks.unresolved)}</dd></div><div><dt>Not evaluated</dt><dd>${fileCount(checks.unevaluated)}</dd></div><div><dt>Excluded</dt><dd>${fileCount(totals.excluded)}</dd></div>${preview.comparedWithSaved ? `<div><dt>Newly included</dt><dd>${fileCount(totals.added)}</dd></div><div><dt>Removed from saved scope</dt><dd>${fileCount(totals.removed)}</dd></div>` : ""}</dl>
    ${!totals.included ? '<p class="notice">No governed files. Check the include paths and exclusions against this checkout.</p>' : ''}
    <h4>Graph preview</h4><p class="quiet">Subjects, exceptions, changes, findings, unresolved results, and context targets use distinct graph states.</p><div class="rule-preview-graph" data-preview-revision="${esc(preview.evaluatedRevision ?? "")}"></div>
    <h4>Coverage by component</h4>${renderCoverage(view, graphEvaluation)}
    <h4>Resolved subjects</h4>${renderScopeEntries(view, preview.scope, undefined, { preview: true, page: options.pages?.scope, pageMeta: preview.pages?.scope, kind: 'scope', label: 'resolved subjects' })}
    <h4>Components and paths</h4>${renderComponents(view, preview.components, { preview: true, page: options.pages?.components, pageMeta: preview.pages?.components })}
    ${preview.comparedWithSaved ? `<h4>Newly included</h4>${renderFileIds(view, preview.added, "green", "No files newly included.", { preview: true, page: options.pages?.added, pageMeta: preview.pages?.added, kind: 'added', label: 'newly included subjects' })}<h4>Removed</h4>${renderFileIds(view, preview.removed, "red", "No files removed from the saved scope.", { preview: true, page: options.pages?.removed, pageMeta: preview.pages?.removed, kind: 'removed', label: 'removed subjects' })}` : '<p class="quiet">Save a first version to establish a baseline for scope changes.</p>'}
    <h4>Evaluation meaning</h4>${renderEvaluations(view, preview.evaluations, { preview: true, page: options.pages?.evaluations, pageMeta: preview.pages?.evaluations })}
    <h4>Finding changes from saved rule</h4>${renderFindingChanges(view, preview.findingChanges, { pages: options.pages })}
    <h4>Findings</h4>${renderFindings(view, preview.findings, { preview: true, page: options.pages?.findings, pageMeta: preview.pages?.findings })}
    <h4>Dependency context</h4><p class="quiet">Shown for investigation only. These targets are not additional rule subjects.</p>${renderDependencyContext(view, preview.dependencyContext, { page: options.dependencyPage, pageMeta: preview.pages?.dependencyContext, pageKey: "draft", preview: true })}
  </div>`;
}

function setNotice(notice, message, tone = "") {
  if (typeof notice === "function") {
    notice(message, tone);
    return;
  }
  if (notice && "textContent" in notice) {
    notice.textContent = message;
    notice.className = tone;
  }
}

export async function openRuleEditor({
  dialog,
  view,
  entry,
  raw,
  request,
  onSave,
  notice,
  renderGraphOverlay,
  selection,
  lens = 'Codebase',
}) {
  if (!dialog || typeof request !== "function")
    throw new TypeError("Rule editor requires a dialog and request function.");
  dialog.__ruleEditorAbort?.abort();
  dialog.className = "wide";
  const controller = new AbortController();
  dialog.__ruleEditorAbort = controller;
  const paths = new Map(view.snapshot.files.map(file => [file.path, file.id]));
  const scoped = new Set(selection?.ids);
  const chosen = view.snapshot.files.filter(file => scoped.has(file.id));
  const ready = chosen.length && chosen.length === scoped.size &&
    new TextEncoder().encode(yamlList(selection.ids)).length < 64000;
  const include = selection ? (ready ? chosen.map(file => file.path).join('\n') : '') : codeGlob;
  const targetIds = new Set(selection?.targets);
  const targets = view.snapshot.files.filter(file => targetIds.has(file.id));
  const initialRaw = raw ?? entry?.diskRaw ?? entry?.raw ?? '';
  const title = entry
    ? `Edit ${entry.rule.title}`
    : raw
      ? "Import rule"
      : "New rule";
  const projectEdit = entry ? entry.source === 'project' : Boolean(view.potetoProject?.profile);
  dialog.innerHTML = `<form class="rule-editor" method="dialog">
    <header class="panel-head"><div><span class="eyebrow">Poteto requirement</span><h2>${esc(title)}</h2></div>${button("Close", "close", "x")}</header>
    <div class="editor-grid"><div class="editor-source"><div class="rule-decision" role="status"></div>${!raw && !entry ? `<details class="rule-starter" open>
    <summary>Write a requirement</summary>
    <p class="quiet">${selection ? esc(selection.title) : 'Repository-wide · JavaScript and TypeScript files'}
      ${selection && !ready ? '<strong>Choose include paths. The selection is empty, unavailable or too large to list.</strong>' : ''}
      ${selection?.connection ? 'Only the source side is selected. Targets provide context.' : ''}</p>
    ${targets.length ? `<details><summary>Target context · ${targets.length}</summary>${targets.map(t=>esc(t.path)).join('<br>')}</details>` : ''}
    <fieldset><label>Title<input name="draftTitle" placeholder="Keep receipts direct"></label>
    <label>Lens<select name="draftLens">${cats.map(name=>`<option ${name === lens ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
    <label>What should happen?<input name="draftRequirement" placeholder="Checkout must retrieve receipts directly."></label>
    <label>Why?<input name="draftReason" placeholder="Keep receipt lookup independent of submission."></label>
    <label>Include paths · one per line<textarea name="draftPaths" rows="3" placeholder="src/checkout/**">${esc(include)}</textarea></label>
    <label>Exclude paths (optional)<textarea name="draftExclude" rows="1" placeholder="**/*.test.js"></textarea></label>
    <label>Forbid direct runtime imports into (optional)<textarea name="draftTargets" rows="1" placeholder="src/internal/**"></textarea></label></fieldset>
    <small>These fields fill in the YAML. Editing the YAML directly switches to manual editing.</small></details>` : ''}<label class="field"><span>Rule YAML</span><textarea name="raw" spellcheck="false" aria-label="Rule YAML">${esc(initialRaw)}</textarea></label><p class="quiet">${projectEdit ? 'Prepare a patch for the project rule. Apply it in your checkout and choose Rescan code.' : 'This editor and manual edits use the same workspace file. Choose Reload analysis after editing the workspace rule file.'}</p><div class="editor-actions"><button type="button" class="button" data-editor-action="preview">${icon("scan-search")}Preview scope</button><button type="submit" class="button primary">${icon(projectEdit ? "file-diff" : "save")}${projectEdit ? 'Prepare project patch' : 'Save rule'}</button></div></div><section class="editor-preview" aria-live="polite">${renderRulePreview(null, view)}</section></div>
  </form>`;

  if (!dialog.open) dialog.showModal();
  const form = dialog.querySelector("form");
  const textarea = form.elements.raw;
  const previewRegion = form.querySelector(".editor-preview");
  const previewButton = form.querySelector('[data-editor-action="preview"]');
  const saveButton = form.querySelector('button[type="submit"]');
  const decision = form.querySelector('.rule-decision');
  function describeScope(result) {
    const starter = form.querySelector('.rule-starter:not([hidden])');
    const targetsText = targets.length ? ' · ' + targets[0].path + (targets.length > 1 ? ' and ' + (targets.length - 1) + ' more' : '') + ' shown for context' : '';
    if (result) {
      const first = result.findings?.[0];
      const kind = result.checkKind === 'forbid-import' ? 'Runtime import check' : result.checkKind ? 'Requires investigation' : 'Guidance only';
      const included = result.summary?.included ?? result.included.length;
      const added = result.summary?.added ?? result.added.length;
      const removed = result.summary?.removed ?? result.removed.length;
      const scopedChange = result.comparedWithSaved ? ' · +' + added + ' / −' + removed : '';
      decision.textContent = kind + ' · Applies to ' + fileCount(included) + scopedChange +
        (first ? ' · ' + first.message : '') + targetsText;
    } else if (starter) {
      const sources = splitPaths(form.elements.draftPaths.value);
      const check = splitPaths(form.elements.draftTargets.value).length ? 'Runtime import check' : 'Guidance only';
      decision.textContent = check + ' · ' + (sources.length ? 'Include ' + sources[0] +
        (sources.length > 1 ? ' and ' + (sources.length - 1) + ' more' : '') : 'Choose include paths') + targetsText;
    } else decision.textContent = 'Preview the YAML to check which files this rule governs.';
  }
  describeScope();
  const requestData = (value, pages = {}) => ({
    raw: value,
    name: entry?.name,
    compactResponse: true,
    limit: RULE_RESULT_PAGE_SIZE,
    offsets: Object.fromEntries(Object.entries(pages).map(([kind, page]) =>
      [kind, Math.max(0, Number(page) || 0) * RULE_RESULT_PAGE_SIZE])),
  });
  let previewGeneration = 0;
  let previewResult = null;
  let previewDependencyPage = 0;
  let previewPages = {};

  function showPreview(result, preserveScroll = false) {
    const scrollTop = previewRegion.scrollTop;
    describeScope(result);
    previewResult = result;
    saveButton.disabled = false;
    saveButton.title = '';
    const included = result.summary?.included ?? result.included.length;
    saveButton.textContent = (projectEdit ? 'Prepare patch' : 'Save rule') + ' · ' + fileCount(included);
    previewRegion.innerHTML = renderRulePreview(result, view, { dependencyPage: previewDependencyPage, pages: previewPages });
    previewRegion.scrollTop = preserveScroll ? scrollTop : 0;
    const graphContainer = previewRegion.querySelector(".rule-preview-graph");
    const graphEvaluation = previewGraphEvaluation(result);
    if (typeof renderGraphOverlay === "function")
      renderGraphOverlay(graphEvaluation, graphContainer);
    document.dispatchEvent(
      new CustomEvent("cthru:rule-preview", {
        detail: { evaluation: graphEvaluation, container: graphContainer },
      }),
    );
  }

  previewRegion.addEventListener("click", async (event) => {
    const pageTrigger = event.target.closest("[data-rule-preview-page]");
    if (pageTrigger && previewResult) {
      event.preventDefault();
      event.stopPropagation();
      const [kind, page] = pageTrigger.dataset.rulePreviewPage.split(':');
      const nextPages = { ...previewPages, [kind]: Number(page) || 0 };
      const rawAtRequest = textarea.value;
      const generation = ++previewGeneration;
      pageTrigger.disabled = true;
      try {
        const result = await request('preview', requestData(rawAtRequest, nextPages));
        if (generation !== previewGeneration || textarea.value !== rawAtRequest) return;
        previewPages = nextPages;
        previewDependencyPage = previewPages.dependencyContext ?? 0;
        showPreview(result, true);
      } catch (error) {
        if (generation === previewGeneration) setNotice(notice, error.message, 'error');
      } finally {
        if (pageTrigger.isConnected) pageTrigger.disabled = false;
      }
      return;
    }
    const trigger = event.target.closest("[data-rule-preview-dependency-page]");
    if (!trigger || !previewResult) return;
    event.preventDefault();
    event.stopPropagation();
    const page = Number(trigger.dataset.rulePreviewDependencyPage) || 0;
    const nextPages = { ...previewPages, dependencyContext: page };
    const rawAtRequest = textarea.value;
    const generation = ++previewGeneration;
    trigger.disabled = true;
    try {
      const result = await request('preview', requestData(rawAtRequest, nextPages));
      if (generation !== previewGeneration || textarea.value !== rawAtRequest) return;
      previewPages = nextPages;
      previewDependencyPage = page;
      showPreview(result, true);
      const context = previewRegion.querySelector("[data-rule-dependency-context]");
      context?.focus({ preventScroll: true });
      context?.scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (generation === previewGeneration) setNotice(notice, error.message, 'error');
    } finally {
      if (trigger.isConnected) trigger.disabled = false;
    }
  }, { signal: controller.signal });

  previewRegion.addEventListener("click", async (event) => {
    const trigger = event.target.closest("[data-rule-preview-source]");
    if (!trigger) return;
    trigger.disabled = true;
    try {
      const source = await request("source", {
        fileId: trigger.dataset.rulePreviewSource,
        startLine: Number(trigger.dataset.line) || 1,
        endLine: Number(trigger.dataset.end) || 40,
      });
      let review = previewRegion.querySelector(".draft-source-review");
      if (!review) {
        review = document.createElement("section");
        review.className = "draft-source-review";
        previewRegion.prepend(review);
      }
      review.innerHTML = `<header><strong>${esc(source.path)}:${source.startLine}–${source.endLine}</strong><button type="button" aria-label="Close source preview" data-rule-preview-close>${icon("x", 15)}</button></header><pre><code>${esc(source.text)}</code></pre>`;
      review.scrollIntoView({ block: "nearest" });
    } catch (error) {
      setNotice(notice, error.message, "error");
    } finally {
      trigger.disabled = false;
    }
  }, { signal: controller.signal });
  previewRegion.addEventListener("click", (event) => {
    if (event.target.closest("[data-rule-preview-close]"))
      event.target.closest(".draft-source-review")?.remove();
  }, { signal: controller.signal });

  const starter = form.querySelector(".rule-starter");
  if (starter) textarea.value = starterYaml(form.elements, paths);
  const original = textarea.value;
  saveButton.disabled = true;
  saveButton.title = 'Preview the current scope before saving.';
  function markPreviewStale() {
    describeScope();
    form.dataset.dirty = String(textarea.value !== original);
    previewGeneration += 1;
    previewResult = null;
    saveButton.disabled = true;
    saveButton.title = 'Preview the current scope before saving.';
    saveButton.textContent = projectEdit ? 'Prepare project patch' : 'Save rule';
    previewDependencyPage = 0;
    previewPages = {};
    previewButton.disabled = false;
    previewRegion.innerHTML = `<div class="notice draft-stale">${badge("Draft changed", "amber")}<p>Preview again to resolve the current YAML against the snapshot.</p></div>`;
    document.dispatchEvent(
      new CustomEvent("cthru:rule-preview", { detail: { evaluation: null } }),
    );
  }

  async function preview() {
    const rawAtRequest = textarea.value;
    saveButton.disabled = true;
    previewResult = null;
    const generation = ++previewGeneration;
    previewButton.disabled = true;
    previewRegion.innerHTML = '<p class="quiet">Resolving scope…</p>';
    try {
      const result = await request("preview", requestData(rawAtRequest));
      if (generation !== previewGeneration || textarea.value !== rawAtRequest)
        return;
      previewDependencyPage = 0;
      previewPages = {};
      showPreview(result);
    } catch (error) {
      if (generation !== previewGeneration || textarea.value !== rawAtRequest)
        return;
      previewRegion.innerHTML = `<div class="notice">${badge("Preview unavailable", "red")}<p>${esc(error.message)}</p></div>`;
    } finally {
      if (generation === previewGeneration) previewButton.disabled = false;
    }
  }

  previewButton.addEventListener("click", preview, {
    signal: controller.signal,
  });
  starter?.addEventListener("input", () => {
    textarea.value = starterYaml(form.elements, paths);
    markPreviewStale();
  }, {signal:controller.signal});
  textarea.addEventListener("input", () => {
    if (starter) starter.hidden = true;
    markPreviewStale();
  }, {
    signal: controller.signal,
  });
  form.addEventListener(
    "submit",
    async (event) => {
      event.preventDefault();
      if (saveButton.disabled || !previewResult) return;
      if (!(previewResult.summary?.included ?? previewResult.included.length) && !confirm('No files are covered. Save this requirement for future files?')) return;
      previewButton.disabled = true;
      saveButton.disabled = true;
      try {
        if (projectEdit) {
          const currentText = textarea.value;
          const result = await request("poteto-rule-patch", {
            raw: currentText, ruleId: entry?.rule.id, previousRaw: entry?.diskRaw ?? entry?.raw ?? null,
            stateRevision: view.stateRevision,
          });
          if (textarea.value !== currentText) return;
          previewRegion.innerHTML = result.patch
            ? `<h3>Project patch</h3><p><code>${esc(result.path)}</code></p><pre class="draft-source-review"><code>${esc(result.patch)}</code></pre><button type="button" class="button">Download patch</button>`
            : '<p>The project rule already matches this draft.</p>';
          previewRegion.querySelector('button')?.addEventListener('click', () => {
            const url = URL.createObjectURL(new Blob([result.patch], { type: 'text/plain;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = result.ruleId + '.patch';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          });
          return;
        }
        const saving = textarea.value;
        const saved = await request("rules", {
          raw: saving,
          name: entry?.name,
          previousRaw: entry?.diskRaw ?? entry?.raw ?? null,
          stateRevision: view.stateRevision,
        });
        if (textarea.value !== saving) {
          setNotice(notice, 'An earlier version was saved. Copy your new edits before reloading the rule.', 'error');
          return;
        }
        form.dataset.dirty = 'false';
        const previousIds = new Set(
          (view.rules ?? []).map((item) => item.rule.id),
        );
        const savedEntry =
          (saved.rules ?? []).find((item) => item.raw === textarea.value) ??
          (saved.rules ?? []).find((item) => !previousIds.has(item.rule.id));
        const savedId = entry?.rule.id ?? savedEntry?.rule.id;
        if (typeof onSave === "function") await onSave(saved, savedId);
        setNotice(notice, `Saved ${entry?.name ?? "rule file"}.`, "success");
        if (dialog.open) dialog.close();
      } catch (error) {
        previewRegion.innerHTML = `<div class="notice">${badge("Save failed", "red")}<p>${esc(error.message)}</p></div>`;
        setNotice(notice, error.message, "error");
      } finally {
        previewButton.disabled = false;
        saveButton.disabled = !previewResult;
      }
    },
    { signal: controller.signal },
  );
  dialog.addEventListener(
    "close",
    () => {
      if (!dialog.open) controller.abort();
    },
    { signal: controller.signal },
  );

  if (!starter) await preview();
  else {
    previewRegion.innerHTML = '<h3>Preview scope</h3><p>Enter the title, requirement and reason. Review the included files, exclusions and findings before saving.</p>';
    form.elements.draftTitle.focus();
  }
}
