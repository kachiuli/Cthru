import { recordRelevantToSelection, selectionFiles } from "../selection.js";
import {
  verificationRecordApplies,
  verificationRecordIsStale,
  verificationSourceUrl,
} from "../verification-record.js";
import {
  action,
  badge,
  button,
  esc,
  icon,
  moduleLoadLabel,
  proseFile,
  testFile,
  words,
} from "./items.js";

function sourceLink(ref, view) {
  const file = view.snapshot.files.find(
    (candidate) => candidate.id === ref.fileId,
  );
  return `<button class="source-link" ${action("source", ref.fileId)} data-line="${ref.startLine}" data-end="${ref.endLine}">${icon("code-xml", 14)}${esc(file?.path ?? ref.fileId)}:${ref.startLine}</button>`;
}

function references(refs, view) {
  return refs?.length
    ? `<div class="lens-evidence">${refs.map((ref) => sourceLink(ref, view)).join("")}</div>`
    : "";
}

function recordButton(item, title, detail, tag, stale = false) {
  if (!item) return `<div class="lens-record"><strong>${esc(title)}</strong><small>${esc(detail)} · Source node unavailable</small></div>`;
  return `<button type="button" class="lens-record" ${action("locate", item.id, item.kind)}>
    <span class="tile ${item.color}">${icon(item.icon, 16)}</span><span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span>
    <span>${tag ? badge(tag, stale ? "amber" : "slate") : ""}${stale ? badge("Needs refresh", "amber") : ""}</span>
  </button>`;
}

function relevantRules(view, category, fileIds) {
  const ids = new Set(fileIds);
  return (view.rules ?? []).filter(
    (entry) =>
      entry.rule.categories.includes(category) &&
      entry.evaluation.scope.some((scope) => ids.has(scope.fileId)),
  );
}

function assessmentCards(view, rules, fileIds) {
  const ids = new Set(fileIds);
  const ruleIds = new Set(rules.map((entry) => entry.rule.id));
  return (view.agentAnalysis?.assessments ?? [])
    .filter(
      (assessment) =>
        ruleIds.has(assessment.ruleId) &&
        assessment.fileIds?.some((fileId) => ids.has(fileId)),
    )
    .map(
      (
        assessment,
      ) => `<article class="lens-card ${assessment.stale ? "stale" : ""}">
        <header>${badge("Agent assessment", "violet")}${assessment.stale ? badge("Needs refresh", "amber") : ""}<strong>${esc(assessment.ruleId)}</strong></header>
        <h3>${esc(assessment.assessment)}</h3><p>${esc(assessment.reasoning)}</p>
        ${assessment.uncertainty ? `<p class="uncertainty">Uncertainty: ${esc(assessment.uncertainty)}</p>` : ""}
        ${references(assessment.evidence, view)}
      </article>`,
    )
    .join("");
}

function ruleCards(view, category, fileIds, query) {
  const ids = new Set(fileIds);
  const rules = relevantRules(view, category, fileIds).filter(({ rule }) => !query ||
    [rule.id, rule.title, rule.requirement, rule.rationale, ...(rule.evidence ?? []),
      ...(view.agentAnalysis?.assessments ?? []).filter(a => a.ruleId === rule.id).map(a => a.reasoning)]
      .join(" ").toLowerCase().includes(query));
  const cards = rules
    .map((entry) => {
      const selected = entry.evaluation.scope.filter((scope) =>
        ids.has(scope.fileId),
      );
      const included = selected.filter(
        (scope) => scope.status === "applies",
      ).length;
      const excluded = selected.length - included;
      const relevantEvaluations = entry.evaluation.evaluations.filter(
        (result) => ids.has(result.fileId),
      );
      const statuses = [
        ...new Set(relevantEvaluations.map((result) => result.statusLabel)),
      ];
      return `<article class="lens-card">
        <header>${button(entry.rule.title, "rule", "notebook-tabs", "text-link", entry.rule.id)}${entry.stale ? badge("Last valid version", "amber") : ""}</header>
        <p>${esc(entry.rule.requirement)}</p>
        <div class="lens-summary"><span>${included} included</span><span>${excluded} excluded</span>${statuses.map((status) => `<span>${esc(status)}</span>`).join("")}</div>
      </article>`;
    })
    .join("");
  return { rules, html: cards + assessmentCards(view, rules, fileIds) };
}

// Every evidence list searches its complete collection before paging.
function listing(key, title, records, options, searchable, render, empty) {
  const matched = options.query ? records.filter(record =>
    searchable(record).toLowerCase().includes(options.query)) : records;
  const size = 40;
  const last = Math.max(0, Math.ceil(matched.length / size) - 1);
  const page = Math.min(options.pages?.[key] ?? 0, last);
  const start = page * size;
  const rows = matched.slice(start, start + size);
  const end = start + rows.length;
  const status = matched.length ? `${start + 1}–${end} of ${matched.length} matched · ${matched.length - end} remaining` : "";
  const controls = last > 0 ? `<div class="lens-pages">
    <button type="button" class="subtle-button" ${action("lens-page", String(page - 1), key)} ${page === 0 ? "disabled" : ""}>Previous</button>
    <button type="button" class="subtle-button" ${action("lens-page", String(page + 1), key)} ${page === last ? "disabled" : ""}>Next</button></div>` : "";
  return `<section class="lens-section" data-lens-list="${key}"><h3>${esc(title)} <small>${matched.length}</small></h3>
    <p class="quiet">${esc(status)}</p>${rows.map(render).join("") || `<p class="empty">${esc(options.query ? "No matches in this selection." : empty)}</p>`}${controls}</section>`;
}

const fileText = file => [file.id, file.path, ...file.symbols.map(s => s.name)].join(" ");
const roleText = role => [role.nodeId, role.title, role.responsibility, role.basis, ...(role.evidence ?? []).map(e => e.fileId)].join(" ");
const relationshipText = r => [r.id, r.type, r.operation, r.description, r.sourceId, r.targetId, r.basis, ...(r.inputs ?? []), ...(r.outputs ?? [])].join(" ");

function codebaseContent(view, idx, files, target, relevant, options) {
  const groups = (view.agentAnalysis?.groups ?? []).filter(relevant);
  const roles = (view.agentAnalysis?.roles ?? []).filter(relevant);
  return listing("groups", "Semantic features", groups, options,
    g => [g.id, g.title, ...g.fileIds].join(" "),
    g => recordButton(idx.getAny(g.id), g.title, `${g.fileIds.length} member files`, "Agent group", g.stale),
    "No submitted feature overlaps this selection.")
    + listing("roles", "Responsibilities", roles, options, roleText,
      r => recordButton(idx.getAny(r.nodeId), r.title, r.responsibility, words(r.basis), r.stale),
      "No coding-agent responsibility has been submitted for this selection.")
    + listing("files", target.kind === "symbol" ? "Containing file context" : "Structural files", files,
      options, fileText, f => recordButton(idx.getAny(f.id), f.path,
        f.supported ? `${f.symbols.length} declarations` : "Inventory only",
        words(f.analysisStatus ?? (f.supported ? "parsed" : "unsupported"))), "No inventoried files in this context.");
}

function staticContent(view, idx, files, target, relevant, options) {
  const ids = new Set(files.map(f => f.id));
  const edges = view.snapshot.edges.filter(e => ids.has(e.sourceId) || ids.has(e.targetId));
  const relationships = (view.agentAnalysis?.relationships ?? []).filter(relevant);
  const incomplete = files.some(f => !["parsed", "unsupported"].includes(f.analysisStatus ?? (f.supported ? "parsed" : "unsupported"))) ||
    edges.some(e => e.resolution === "unresolved" || e.moduleLoad === "uncertain");
  return listing("relations", "Investigated connections", relationships, options, relationshipText,
    r => recordButton(idx.getAny(r.id), r.operation || r.description, `${words(r.type)} · ${r.description}`, words(r.basis), r.stale),
    "No coding-agent connection has been submitted for this selection.")
    + (target.kind === "symbol" ? '<p class="lens-caveat">Import evidence describes the containing file.</p>' : "")
    + (files.length && files.every(file => file.analysisStatus === "unsupported") ? '<p class="lens-caveat">These files are inventory only. Structural extraction is unavailable for their formats.</p>' : "")
    + (incomplete ? '<p class="lens-caveat">Dependency evidence is incomplete for this selection. Review skipped files and unresolved references.</p>' : "")
    + listing("edges", target.kind === "symbol" ? "Containing-file dependencies" : "Extracted dependencies", edges, options,
      e => [e.id, e.specifier, e.kind, e.resolution, idx.files.get(e.sourceId)?.path, idx.files.get(e.targetId)?.path].join(" "),
      e => recordButton(idx.getAny(e.id), e.specifier, `${idx.files.get(e.sourceId)?.path ?? e.sourceId}:${e.line}`, moduleLoadLabel(e)),
      "No extracted dependency touches this selection.");
}

function verificationRunText(run) {
  return [
    run.id,
    run.command,
    run.status,
    run.summary,
    run.sourceCommit,
    run.scope.label,
    run.scope.nodeId,
    ...run.scope.fileIds,
    ...run.scope.ruleIds,
  ].join(" ");
}

function verificationRunCard(run, view, selectedFileIds, repositoryWide) {
  const sourceUrl = verificationSourceUrl(run.sourceUrl);
  const stale = verificationRecordIsStale(run, view.snapshot.revision);
  const overlap = run.scope.kind === "repository"
    ? selectedFileIds.length
    : run.scope.fileIds.filter(fileId => selectedFileIds.includes(fileId)).length;
  const scope = run.scope.kind === "repository"
    ? "Repository run"
    : `${run.scope.label || "Explicit file scope"} · ${run.scope.fileIds.length} ${run.scope.fileIds.length === 1 ? "file" : "files"}`;
  const currentContext = repositoryWide
    ? "Shown repository-wide"
    : run.scope.kind === "repository"
        ? "Repository-wide result. Individual file coverage was not recorded."
      : `${overlap} scope ${overlap === 1 ? "file overlaps" : "files overlap"} the current selection`;
  const statusTone = run.status === "passed" ? "teal" : run.status === "cancelled" ? "slate" : "amber";
  const counts = run.counts
    ? `<div class="lens-summary"><span>${run.counts.passed} passed</span><span>${run.counts.failed} failed</span><span>${run.counts.skipped} skipped</span><span>${run.counts.todo} todo</span></div>`
    : "";
  return `<article class="lens-card ${stale ? "stale" : ""}">
    <header>${badge("Recorded execution", "blue")}${badge(words(run.status), statusTone)}${stale ? badge("Stale snapshot", "amber") : badge("Current snapshot", "teal")}</header>
    <h3>${esc(scope)}</h3><p>${esc(currentContext)}</p>
    <p><code>${esc(run.command)}</code></p>${run.summary ? `<p>${esc(run.summary)}</p>` : ""}${counts}
      ${run.sourceCommit ? `<p class="quiet">Recorded commit <code>${esc(run.sourceCommit)}</code></p>` : ""}
      ${sourceUrl ? `<a href="${esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open execution record</a>` : ""}
    <p class="quiet">Imported ${esc(run.importedAt)}${run.scope.ruleIds.length ? ` · Rules: ${run.scope.ruleIds.map(esc).join(", ")}` : ""}</p>
  </article>`;
}

function verificationContent(view, idx, files, subjectFileIds, repositoryWide, options) {
  const ids = new Set(files.map(f => f.id));
  const related = new Set(view.snapshot.edges.filter(e => ids.has(e.targetId) && testFile(idx.files.get(e.sourceId)?.path ?? "")).map(e => e.sourceId));
  const candidates = view.snapshot.files.filter(f => testFile(f.path) && (ids.has(f.id) || related.has(f.id)));
  const selected = new Set(subjectFileIds);
  const runs = [...(view.verificationRuns ?? [])]
    .filter(run => verificationRecordApplies(run, selected, repositoryWide))
    .reverse();
  return '<p class="lens-caveat">Recorded results are imported evidence. Cthru never executes their commands. Test-file discovery and coding-agent assessments remain separate.</p>'
    + listing("verification-runs", "Recorded execution results", runs, options, verificationRunText,
      run => verificationRunCard(run, view, subjectFileIds, repositoryWide),
      "No recorded result applies to the current context.")
    + '<p class="lens-caveat">These paths are discovered test candidates, not execution results.</p>'
    + listing("tests", "Test-file candidates", candidates, options, fileText,
      f => recordButton(idx.getAny(f.id), f.path, ids.has(f.id) ? "Contained in this context" : "Imports a file in this context", "Execution unknown"),
      "No test candidate was found in the selected context.");
}

function proseContent(view, idx, files, relevant, options) {
  const a = view.agentAnalysis ?? {};
  const records = [
    ...(a.groups ?? []),
    ...(a.roles ?? []),
    ...(a.relationships ?? []),
    ...(a.assessments ?? []),
  ].filter(relevant);
  const evidence = records.flatMap(record => (record.evidence ?? [])
    .filter(ref => proseFile(idx.files.get(ref.fileId)?.path ?? "")).map(ref => ({ record, ref })));
  const explanation = record =>
    record.responsibility || record.description || record.reasoning || record.title || "";
  return listing("citations", "Referenced prose evidence", evidence, options,
    ({ record, ref }) => `${idx.files.get(ref.fileId)?.path} ${explanation(record)}`,
    ({ record, ref }) => `<article class="lens-card"><header>${badge("Source evidence", "teal")}${record.stale ? badge("Needs refresh", "amber") : ""}</header><p>${esc(explanation(record))}</p>${sourceLink(ref, view)}</article>`,
    "No submitted interpretation cites prose for this selection.")
    + listing("prose", "Documentation and guidance", files.filter(f => proseFile(f.path)), options, fileText,
      f => recordButton(idx.getAny(f.id), f.path, words(f.language), "Source"), "No prose file is present in this context.");
}

export function renderLens(view, lens, selection, idx, options = {}) {
  const repositoryWide = options.repositoryWide === true || !selection;
  const target = repositoryWide ? idx.root : selection;
  const { subjectFileIds, contextFileIds } = selectionFiles(target, idx.filesForNode, view.snapshot, view.agentAnalysis);
  const subjects = new Set(subjectFileIds);
  const files = contextFileIds.map(id => idx.files.get(id)).filter(Boolean);
  const relevant = record => recordRelevantToSelection(record, target, subjects, idx.filesForNode);
  const search = { query: (options.filter ?? "").trim().toLowerCase(), pages: options.pages };
  const rules = ruleCards(view, lens, subjectFileIds, search.query);
  const content = lens === "Codebase" ? codebaseContent(view, idx, files, target, relevant, search)
    : lens === "Static analysis" ? staticContent(view, idx, files, target, relevant, search)
    : lens === "Verification" ? verificationContent(view, idx, files, subjectFileIds, repositoryWide, search)
    : proseContent(view, idx, files, relevant, search);
  const inherited = target.kind === "symbol" ? '<p class="lens-caveat">Rule scopes apply through the containing file.</p>' : "";
  const evidenceOnly = contextFileIds.length - subjects.size;
  return `<div class="lens-context panel"><div><span class="eyebrow">Current context</span><h2>${esc(target.title)}</h2>
    <p>${files.length} inventoried context ${files.length === 1 ? "file" : "files"}${evidenceOnly ? ` · ${evidenceOnly} cited outside the selection` : ""}${contextFileIds.length > files.length ? ` · ${contextFileIds.length - files.length} unavailable` : ""}</p></div>
    <div class="lens-context-actions">${repositoryWide ? button("Use map selection", "lens-context", "focus", "button", "selection") : button("Repository-wide results", "lens-context", "maximize-2", "button", "repository")}</div></div>
    <div class="lens-layout"><section class="panel lens-results"><header class="panel-head"><span>${icon("list-filter", 17)} ${esc(lens)} evidence</span><label class="lens-search">${icon("search", 14)}<input id="lens-search" aria-label="Filter ${esc(lens)} evidence" value="${esc(options.filter ?? "")}" placeholder="Filter current context…"></label></header>${content}</section>
    <aside class="panel lens-requirements"><header class="panel-head"><span>${icon("notebook-tabs", 17)} Requirements and assessments</span></header><div class="lens-rule-body">${inherited}${rules.html || "<p>No matching requirement in this lens covers the current context.</p>"}${button("New rule", "new-rule", "plus", "button")}</div></aside></div>`;
}
