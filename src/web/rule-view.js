import { action, badge, button, cats, esc, icon, moduleLoadLabel, words } from "./items.js";

const DEFAULT_RULE = `id: new-rule
title: Describe this requirement
requirement: State what the selected source files must do.
categories:
  - Codebase
scope:
  include:
    - src/**
  exclude:
    - "**/*.test.js"
rationale: Explain why this requirement matters.
# Add a supported structural check when useful:
# check:
#   kind: forbid-import
#   targets:
#     - src/internal/**
`;

const statusTone = (status) =>
  ({
    "violation-found": "red",
    "no-violation-found": "green",
    "not-evaluated": "slate",
    unresolved: "amber",
    applies: "blue",
    excluded: "slate",
  })[status] ?? "slate";

const statusText = (status) =>
  ({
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
) {
  if (!entries.length) return `<p class="quiet">${esc(empty)}</p>`;
  return `<div class="table-scroll"><table><thead><tr><th>Meaning</th><th>File</th><th>Resolution</th></tr></thead><tbody>${entries
    .map((entry) => {
      const file = fileMap(view).get(entry.fileId);
      return `<tr><td>${badge(statusText(entry.status), statusTone(entry.status))}</td><td>${locate(entry.path ?? file?.path ?? entry.fileId, entry.fileId, "file")}</td><td>${esc(entry.reason ?? "")}</td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

function renderFileIds(view, ids = [], tone = "blue", empty = "None") {
  const files = fileMap(view);
  if (!ids.length) return `<p class="quiet">${esc(empty)}</p>`;
  return `<ul class="scope-files">${ids
    .map((id) => {
      const file = files.get(id);
      return `<li>${badge(tone === "green" ? "Newly included" : tone === "red" ? "Removed" : "Applies", tone)}${locate(file?.path ?? id, id, "file")}</li>`;
    })
    .join("")}</ul>`;
}

function renderComponents(view, ids = []) {
  const components = componentMap(view);
  if (!ids.length) return '<p class="quiet">No components included.</p>';
  return `<ul>${ids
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
  const evaluated = new Set((evaluation.evaluations ?? [])
    .filter(result => result.status !== "not-evaluated").map(result => result.fileId));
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
        evaluated: governed.some(id => evaluated.has(id)),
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
    const findings = item.evaluated
      ? `<span class="${item.violations ? "coverage-violation" : ""}">${item.violations} confirmed violation${item.violations === 1 ? "" : "s"}</span>
         <span class="${item.unresolved ? "coverage-unresolved" : ""}">${item.unresolved} unresolved finding${item.unresolved === 1 ? "" : "s"}</span>`
      : "";
    return `<button type="button" class="coverage-card ${item.state}" ${action("locate", item.id, item.kind)}>
      <strong>${esc(item.label)}</strong><span>${badge(item.kind === "group" ? "Semantic group" : "Component", item.kind === "group" ? "violet" : "blue")}${badge(words(item.state), item.state === "full" ? "green" : item.state === "partial" ? "amber" : "slate")}${item.stale ? badge("Group needs refresh", "amber") : ""}</span>
      <span>${item.included} of ${item.total} files included${item.excluded ? ` · ${item.excluded} excluded` : ""}</span>${findings}</button>`;
  }).join("")}</div>`;
}

function renderFindings(view, findings = []) {
  if (!findings.length)
    return '<p class="quiet">No check findings in this scope.</p>';
  return `<div class="table-scroll"><table><thead><tr><th>Finding</th><th>Source</th><th>Evidence</th></tr></thead><tbody>${findings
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

function renderFindingChanges(view, comparison) {
  if (!comparison?.comparedWithSaved)
    return '<p class="quiet">Save a first version to establish a finding baseline.</p>';
  const changes = [
    ...(comparison.added ?? []),
    ...(comparison.removed ?? []),
    ...(comparison.changed ?? []),
  ];
  if (!changes.length)
    return `<div class="finding-delta-note">${icon("circle-check", 15)}<p>No finding changes. The saved and draft definitions report the same evidence on this snapshot.</p></div>`;
  return `<div class="finding-delta-note">${icon("info", 15)}<p>${esc(comparison.note)}</p></div><div class="finding-deltas">${changes.map((change) => {
    const finding = change.after ?? change.before;
    const source = finding.sourcePath ?? fileMap(view).get(change.fileId)?.path ?? change.fileId;
    const tone = change.kind === "added" ? "amber" : change.kind === "removed" ? "teal" : "blue";
    const status = change.kind === "changed"
      ? `${statusText(change.before.status)} → ${statusText(change.after.status)}`
      : statusText(finding.status);
    const start = Math.max(1, Number(finding.line) || 1);
    const end = finding.line ? start + 12 : 40;
    return `<article class="finding-delta ${change.kind}"><header>${badge(words(change.kind), tone)}${badge(status, tone)}</header><p>${esc(change.reason)}</p><div class="finding-delta-links"><button type="button" class="source-link" data-rule-preview-source="${esc(change.fileId)}" data-line="${start}" data-end="${end}">${icon("code-xml", 14)}<span>${esc(source)}${finding.line ? `:${finding.line}` : ""}</span></button>${change.edgeId ? `<code title="Structural edge ID">${esc(change.edgeId)}</code>` : ""}</div></article>`;
  }).join("")}</div>`;
}

function renderEvaluations(view, evaluations = []) {
  if (!evaluations.length)
    return '<p class="quiet">No files were evaluated.</p>';
  return `<div class="table-scroll"><table><thead><tr><th>Result</th><th>File</th><th>Meaning</th></tr></thead><tbody>${evaluations.map((item) => `<tr><td>${badge(item.statusLabel ?? statusText(item.status), statusTone(item.status))}</td><td>${locate(item.path ?? item.fileId, item.fileId, "file")}</td><td>${esc(item.reason)}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderDependencyContext(view, dependencies = []) {
  if (!dependencies.length)
    return '<p class="quiet">No dependency context for the included files.</p>';
  return `<div class="table-scroll"><table><thead><tr><th>Connection</th><th>Target</th><th>Resolution</th></tr></thead><tbody>${dependencies.map((dependency) => `<tr><td>${locate(`${dependency.kind ?? "dependency"} · ${dependency.specifier ?? ""}`, dependency.edgeId, "edge")}</td><td>${dependency.targetFileId ? locate(dependency.targetPath ?? dependency.targetFileId, dependency.targetFileId, "file") : esc(dependency.targetPath ?? dependency.specifier ?? "Unknown")}</td><td>${badge(`${moduleLoadLabel(dependency)} · ${words(dependency.resolution)}`, dependency.resolution === "unresolved" || dependency.moduleLoad === "uncertain" ? "amber" : "slate")}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderRelationships(view, ruleId) {
  const relationships = view.relationships ?? {};
  const overlaps = (relationships.overlaps ?? []).filter((item) =>
    item.ruleIds?.includes(ruleId),
  );
  const conflicts = (relationships.conflicts ?? []).filter(
    (item) => item.ruleId === ruleId || item.ruleIds?.includes(ruleId),
  );
  if (!overlaps.length && !conflicts.length)
    return '<p class="quiet">No overlapping or contradictory requirements detected.</p>';
  return `<div class="rule-relationships">${conflicts
    .map(
      (conflict) =>
        `<div class="notice">${badge("Conflict", "red")}<p>${esc(conflict.message)}</p>${(
          conflict.ruleIds ?? [conflict.ruleId]
        )
          .filter(Boolean)
          .map(
            (id) =>
              `<button class="text-link" ${action("rule", id, "rule")}>${esc(id)}</button>`,
          )
          .join(" ")}</div>`,
    )
    .join("")}${overlaps
    .map((overlap) => {
      const others = overlap.ruleIds.filter((id) => id !== ruleId);
      return `<div>${badge("Overlapping scope", "amber")} <span>${esc(overlap.fileIds.length)} shared ${overlap.fileIds.length === 1 ? "file" : "files"} with </span>${others.map((id) => `<button class="text-link" ${action("rule", id, "rule")}>${esc(id)}</button>`).join(", ")}</div>`;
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
    <header>${badge("Agent assessment", "violet")}${item.stale ? badge("Needs refresh", "amber") : ""}<span>${item.fileIds.length} evaluated scope files</span></header>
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

function renderRuleDetail(view, entry) {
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
  return `<section class="panel rule-detail">
    <header class="panel-head"><div><span class="eyebrow">${esc(rule.id)}</span><h2>${esc(rule.title)}</h2></div><div class="panel-actions">${button("Show scope on map", "scope-map", "map", "button", rule.id, "rule")}${button("Edit rule", "edit-rule", "pencil", "button primary", rule.id, "rule")}</div></header>
    <div class="rule-copy"><p>${esc(rule.requirement)}</p><div class="category-list">${categoryBadges(rule.categories)}${entry.stale ? badge("Last valid version", "amber") : ""}</div></div>
    <section class="delivery-links"><strong>${projectRule ? 'Project requirement' : 'Local workspace rule'}</strong>${button("Who receives this rule?", "rule-delivery", "users", "button", rule.id, "rule")}</section>
    <div class="rule-overview" aria-label="Rule evaluation summary"><div><span>Governed files</span><strong>${applied.length}</strong></div><div><span>Excluded</span><strong>${excluded.length}</strong></div><div class="${confirmed ? "danger" : ""}"><span>Confirmed violations</span><strong>${confirmed}</strong></div><div class="${unresolved ? "warning" : ""}"><span>Unresolved evidence</span><strong>${unresolved}</strong></div></div>
    <dl class="kv"><div><dt>Rationale</dt><dd>${esc(rule.rationale)}</dd></div><div><dt>Rule file</dt><dd><code>${esc(path)}</code></dd></div><div><dt>Scope includes</dt><dd>${list(rule.include)}</dd></div><div><dt>Scope excludes</dt><dd>${list(rule.exclude)}</dd></div><div><dt>Structural check</dt><dd>${rule.check ? `${badge(words(rule.check.kind), "blue")}${list(rule.check.targets)}` : '<span class="quiet">No supported check. Scope still applies and evaluation is labelled Not evaluated.</span>'}</dd></div></dl>
    <section><h3>Scope result ${badge(evaluation.statusLabel ?? statusText(evaluation.status), statusTone(evaluation.status))}</h3><p class="quiet">Scope determines the files governed by the rule. Dependency targets remain context and do not enter scope automatically.</p>${renderScopeEntries(view, [...applied, ...excluded])}</section>
    <section><h3>Coverage by component</h3><p class="quiet">Partial coverage means only some members of the component are governed.</p>${renderCoverage(view, evaluation)}</section>
    <section><h3>Evaluation by file</h3>${renderEvaluations(view, evaluation.evaluations)}</section>
    <section><h3>Findings</h3>${renderFindings(view, evaluation.findings)}</section>
    <section><h3>Dependency context</h3><p class="quiet">These connections help explain the governed files. They are separate from scope and compliance findings.</p>${renderDependencyContext(view, evaluation.dependencyContext)}</section>
    <section><h3>Coding-agent assessments</h3><p class="quiet">Assessments are source-backed interpretations. They are separate from deterministic checks and test execution.</p>${renderAgentAssessments(view, rule.id)}</section>
    <section><h3>Overlaps and conflicts</h3>${renderRelationships(view, rule.id)}</section>
  </section>`;
}

export function renderRules(view, selectedRuleId) {
  const entries = view.rules ?? [];
  const selected =
    entries.find((entry) => entry.rule.id === selectedRuleId) ?? entries[0];
  const errors = view.ruleErrors ?? [];
  return `<div class="rules-view">
    <section class="panel rule-list"><header class="panel-head"><div><h2>Requirements</h2><p class="quiet">${view.potetoProject?.profile ? 'Project profile · ' + esc(view.potetoProject.profile.projectId) : 'Local workspace rules'}</p></div><div class="panel-actions">${button("Use example", "example-rule", "file-plus-2")}${button("New rule", "new-rule", "plus", "button primary")}</div></header>
      ${errors.length ? `<div class="notice">${badge("Refresh issue", "amber")}<ul>${errors.map((error) => `<li>${esc(error)}</li>`).join("")}</ul><p>The last usable rule remains visible. Correct the workspace file, then use Refresh.</p></div>` : ""}
      <div class="rule-rows">${
        entries.length
          ? entries
              .map((entry) => {
                const rule = entry.rule;
                const current = selected?.rule.id === rule.id;
                return `<button type="button" class="rule-row${current ? " selected" : ""}" ${action("rule", rule.id, "rule")} aria-pressed="${current}"><span><strong>${esc(rule.title)}</strong><small>${esc(rule.id)}</small></span><span>${badge(entry.evaluation.statusLabel ?? statusText(entry.evaluation.status), statusTone(entry.evaluation.status))}</span><span class="category-list">${categoryBadges(rule.categories)}</span></button>`;
              })
              .join("")
          : '<div class="empty"><p>No authored rules yet.</p><p class="quiet">Create one here or add a YAML file to the workspace rules directory, then use Refresh.</p></div>'
      }</div>
      ${view.workspace ? `<footer><span class="quiet">${view.potetoProject?.profile ? 'Project rule directory' : 'Rule directory'}</span><code>${esc(view.potetoProject?.profile ? '.poteto/rules/' : workspaceRulePath(view.workspace, ""))}</code></footer>` : ""}
    </section>
    ${renderRuleDetail(view, selected)}
  </div>`;
}

const fileCount = (count) => count + (count === 1 ? " file" : " files");

export function renderRulePreview(preview, view) {
  if (!preview)
    return '<p class="quiet">Preview resolves this draft against the current snapshot without saving it.</p>';
  const applied =
    preview.scope?.filter((item) => item.status === "applies") ?? [];
  const excluded =
    preview.scope?.filter((item) => item.status === "excluded") ?? [];
  return `<div class="preview-content">
    <h3>Draft scope ${badge(preview.statusLabel ?? statusText(preview.status), statusTone(preview.status))}</h3>
    <p class="quiet">Applies means the file is a subject of this requirement. Excluded means an explicit exclusion won. Missing information is never shown as a pass.</p>
    <dl class="kv"><div><dt>Applies</dt><dd>${fileCount(applied.length)}</dd></div><div><dt>Excluded</dt><dd>${fileCount(excluded.length)}</dd></div>${preview.comparedWithSaved ? `<div><dt>Newly included</dt><dd>${fileCount(preview.added.length)}</dd></div><div><dt>Removed from saved scope</dt><dd>${fileCount(preview.removed.length)}</dd></div>` : ""}</dl>
    <h4>Graph preview</h4><p class="quiet">Subjects, exceptions, changes, findings, unresolved results, and context targets use distinct graph states.</p><div class="rule-preview-graph" data-preview-revision="${esc(preview.evaluatedRevision ?? "")}"></div>
    <h4>Coverage by component</h4>${renderCoverage(view, preview)}
    <h4>Resolved subjects</h4>${renderScopeEntries(view, [...applied, ...excluded])}
    <h4>Components and paths</h4>${renderComponents(view, preview.components)}
    ${preview.comparedWithSaved ? `<h4>Newly included</h4>${renderFileIds(view, preview.added, "green", "No files newly included.")}<h4>Removed</h4>${renderFileIds(view, preview.removed, "red", "No files removed from the saved scope.")}` : '<p class="quiet">Save a first version to establish a baseline for scope changes.</p>'}
    <h4>Evaluation meaning</h4>${renderEvaluations(view, preview.evaluations)}
    <h4>Finding changes from saved rule</h4>${renderFindingChanges(view, preview.findingChanges)}
    <h4>Findings</h4>${renderFindings(view, preview.findings)}
    <h4>Dependency context</h4><p class="quiet">Shown for investigation only. These targets are not additional rule subjects.</p>${renderDependencyContext(view, preview.dependencyContext)}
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
}) {
  if (!dialog || typeof request !== "function")
    throw new TypeError("Rule editor requires a dialog and request function.");
  dialog.__ruleEditorAbort?.abort();
  dialog.className = "wide";
  const controller = new AbortController();
  dialog.__ruleEditorAbort = controller;
  const initialRaw =
    typeof raw === "string" ? raw : (entry?.diskRaw ?? entry?.raw ?? DEFAULT_RULE);
  const title = entry
    ? `Edit ${entry.rule.title}`
    : raw
      ? "Import rule"
      : "New rule";
  const projectEdit = entry ? entry.source === 'project' : Boolean(view.potetoProject?.profile);
  dialog.innerHTML = `<form class="rule-editor" method="dialog">
    <header class="panel-head"><div><span class="eyebrow">Poteto requirement</span><h2>${esc(title)}</h2></div>${button("Close", "close", "x")}</header>
    <div class="editor-grid"><div class="editor-source"><label class="field"><span>Rule YAML</span><textarea name="raw" spellcheck="false" aria-label="Rule YAML">${esc(initialRaw)}</textarea></label><p class="quiet">${projectEdit ? 'Prepare a patch for the project rule. Apply it in your checkout and refresh the map.' : 'This editor and manual edits use the same workspace file. Use Refresh after changing it outside Cthru.'}</p><div class="editor-actions"><button type="button" class="button" data-editor-action="preview">${icon("scan-search")}Preview scope</button><button type="submit" class="button primary">${icon(projectEdit ? "file-diff" : "save")}${projectEdit ? 'Prepare project patch' : 'Save rule'}</button></div></div><section class="editor-preview" aria-live="polite">${renderRulePreview(null, view)}</section></div>
  </form>`;

  if (!dialog.open) dialog.showModal();
  const form = dialog.querySelector("form");
  const textarea = form.elements.raw;
  const previewRegion = form.querySelector(".editor-preview");
  const previewButton = form.querySelector('[data-editor-action="preview"]');
  const saveButton = form.querySelector('button[type="submit"]');
  const requestData = (value) => ({ raw: value, name: entry?.name });
  let previewGeneration = 0;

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

  function markPreviewStale() {
    previewGeneration += 1;
    previewButton.disabled = false;
    previewRegion.innerHTML = `<div class="notice draft-stale">${badge("Draft changed", "amber")}<p>Preview again to resolve the current YAML against the snapshot.</p></div>`;
    document.dispatchEvent(
      new CustomEvent("cthru:rule-preview", { detail: { evaluation: null } }),
    );
  }

  async function preview() {
    const rawAtRequest = textarea.value;
    const generation = ++previewGeneration;
    previewButton.disabled = true;
    previewRegion.innerHTML = '<p class="quiet">Resolving scope…</p>';
    try {
      const result = await request("preview", requestData(rawAtRequest));
      if (generation !== previewGeneration || textarea.value !== rawAtRequest)
        return;
      previewRegion.innerHTML = renderRulePreview(result, view);
      const graphContainer = previewRegion.querySelector(".rule-preview-graph");
      if (typeof renderGraphOverlay === "function")
        renderGraphOverlay(result, graphContainer);
      document.dispatchEvent(
        new CustomEvent("cthru:rule-preview", {
          detail: { evaluation: result, container: graphContainer },
        }),
      );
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
  textarea.addEventListener("input", markPreviewStale, {
    signal: controller.signal,
  });
  form.addEventListener(
    "submit",
    async (event) => {
      event.preventDefault();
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
        const saved = await request("rules", {
          ...requestData(textarea.value),
          previousRaw: entry?.diskRaw ?? entry?.raw ?? null,
          stateRevision: view.stateRevision,
        });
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
        saveButton.disabled = false;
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

  await preview();
}
