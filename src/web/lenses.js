import { contractEvidenceLabel } from "../contract.js";
import { recordRelevantToSelection, selectionFiles } from "../selection.js";
import { discoverTests, potetoRows, renderPotetoSummary, selectionEvidence } from "./poteto-summary.js";
import { createAssertionOutcomeIndex } from "../assertion-outcomes.js";
import { matchingCaseResults, renderTestAssertionCard, renderGuidanceCard, renderNamedCaseResults } from "./poteto-evidence.js";
import {
  verificationRecordApplies,
  verificationRecordIsStaleForRules,
  verificationSourceUrl,
} from "../verification-record.js";
import {
  dependencyBindingNames,
  dependencyDetail,
  dependencyOperation,
  dependencyRoute,
  dependencyTypeLabel,
} from "../dependency-description.js";
import {
  action,
  badge,
  button,
  esc,
  icon,
  moduleLoadLabel,
  proseFile,
  selectionTitle,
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

function ruleCards(view, category, fileIds, query, focused) {
  const ids = new Set(fileIds);
  const rules = (focused ? [focused.entry] : relevantRules(view, category, fileIds)).filter(({ rule }) => focused || !query ||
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
      const governedIds = new Set(selected.filter(scope => scope.status === "applies").map(scope => scope.fileId));
      const relevantEvaluations = entry.evaluation.evaluations.filter(
        (result) => governedIds.has(result.fileId) && result.status !== "not-evaluated",
      );
      const statuses = new Map();
      for (const result of relevantEvaluations) {
        const label = result.statusLabel ?? words(result.status);
        statuses.set(label, (statuses.get(label) ?? 0) + 1);
      }
      const evaluatedFiles = new Set(relevantEvaluations.map(result => result.fileId));
      const notChecked = [...governedIds].filter(fileId => !evaluatedFiles.has(fileId)).length;
      return `<article class="lens-card">
        <header>${button(entry.rule.title, "rule", "notebook-tabs", "text-link", entry.rule.id)}${entry.stale ? badge("Last valid version", "amber") : ""}</header>
        <p>${esc(entry.rule.requirement)}</p>
        <div class="lens-summary"><span>${included} governed</span><span>${excluded} excluded</span>${[...statuses].map(([status, count]) => `<span>${count} ${esc(status).toLowerCase()}</span>`).join("")}${notChecked ? `<span>${notChecked} not evaluated</span>` : ""}</div>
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
const relationshipText = r => [r.id, r.type, r.operation, r.description, r.sourceId, r.targetId, r.basis,
  contractEvidenceLabel(r), r.contractSides?.source?.summary, r.contractSides?.target?.summary,
  ...(r.inputs ?? []), ...(r.outputs ?? [])].join(" ");

function nodeName(idx, id, fallback = "") {
  const item = id ? idx.getAny(id) : null;
  if (item?.kind === "symbol") return `${item.record?.qualifiedName ?? item.title} (${item.file.path})`;
  return item?.file?.path ?? item?.title ?? (fallback || id || "Unresolved target");
}

function dependencySearchText(reference, idx) {
  return [reference.id, reference.specifier, reference.kind, reference.type, reference.resolution, reference.resolutionKind, reference.reason,
    nodeName(idx, reference.sourceId), nodeName(idx, reference.targetId),
    dependencyOperation(reference), ...dependencyBindingNames(reference)].join(" ");
}

function dependencyRecord(reference, idx) {
  const source = nodeName(idx, reference.sourceId, reference.sourcePath);
  const target = nodeName(idx, reference.targetId, reference.targetPath || reference.specifier);
  return recordButton(idx.getAny(reference.id), dependencyRoute(reference, { source, target }),
    [dependencyDetail(reference, { includeSpecifier: true }),
      reference.reason === "no-importer-config" ? "No project covers this file" : reference.reason && words(reference.reason)].filter(Boolean).join(" · "),
    reference.basis && reference.basis !== "extracted" ? words(reference.basis) : moduleLoadLabel(reference),
    reference.stale);
}

function codebaseContent(view, idx, files, target, relevant, options) {
  const groups = (view.agentAnalysis?.groups ?? []).filter(relevant);
  const roles = (view.agentAnalysis?.roles ?? []).filter(relevant);
  return listing("groups", "Semantic features", groups, options,
    g => [g.id, g.title, ...g.fileIds].join(" "),
    g => recordButton(idx.getAny(g.id), g.title, `${g.fileIds.length} member files`, "Agent group", g.stale),
    "No submitted feature overlaps this selection.")
    + listing("roles", "Responsibilities", roles, options, roleText,
      r => recordButton(idx.getAny(r.nodeId), r.title, r.responsibility, words(r.basis), r.stale),
      "No responsibility has been submitted. Ask your coding agent to explain this selection with source evidence.")
    + listing("files", target.kind === "symbol" ? "Containing file context" : "Structural files", files,
      options, fileText, f => recordButton(idx.getAny(f.id), f.path,
        f.supported ? `${f.symbolCount ?? f.symbols.length} declarations` : "Inventory only",
        words(f.analysisStatus ?? (f.supported ? "parsed" : "unsupported"))), "No inventoried files in this context.");
}

// The literal categories are disjoint. Runtime uncertainty can also affect a resolved reference.
const gapLabels = {
  config: "Project configuration",
  workspace: "Workspace packages",
  internal: "Other internal imports",
  computed: "Computed imports",
  runtime: "Uncertain runtime",
};
function resolutionGap(edge) {
  if (edge.resolutionKind === "computed") return "computed";
  if (edge.resolution !== "unresolved") return "";
  if (["config-incomplete", "missing-config"].includes(edge.resolutionKind)) return "config";
  if (["workspace-unresolved", "conditional-unresolved"].includes(edge.resolutionKind)) return "workspace";
  return "internal";
}

function filterDependencies(edges, requested) {
  const counts = { all: edges.length, gaps: 0, config: 0, workspace: 0, internal: 0, computed: 0, runtime: 0 };
  const selected = Object.hasOwn(counts, requested) ? requested : "all";
  const filtered = [];
  for (const edge of edges) {
    const gap = resolutionGap(edge);
    const runtime = edge.moduleLoad === "uncertain";
    if (gap) counts[gap]++;
    if (runtime) counts.runtime++;
    if (!gap && !runtime) continue;
    counts.gaps++;
    if (selected === "gaps" || selected === gap || (selected === "runtime" && runtime)) filtered.push(edge);
  }
  if (!counts.gaps) return { controls: "", rows: edges };
  const labels = { all: "All", gaps: "Needs review", ...gapLabels };
  const controls = `<div class="resolution-filters" role="group" aria-label="Filter extracted dependencies">${Object.entries(labels)
    .filter(([id]) => counts[id] || id === selected)
    .map(([id, label]) => `<button type="button" class="subtle-button" ${action("resolution-filter", id)} aria-pressed="${selected === id}">${label} · ${counts[id]}</button>`).join("")}</div>`;
  return { controls, rows: selected === "all" ? edges : filtered };
}

function staticContent(view, idx, files, target, relevant, options) {
  const ids = new Set(files.map(f => f.id));
  const exactSelection = ["edge", "relationship", "connection"].includes(target.kind);
  const memberIds = new Set(target.kind === "connection" ? target.record.members ?? [] : []);
  const members = [
    ...view.snapshot.edges.filter(edge => memberIds.has(edge.id)),
    ...(view.agentAnalysis?.relationships ?? []).filter(record => memberIds.has(record.id)),
  ];
  const endpointIds = exactSelection ? new Set([
    target.record?.sourceId, target.record?.targetId, target.record?.source, target.record?.target,
    ...members.flatMap(record => [record.sourceId, record.targetId]),
  ].filter(Boolean).flatMap(id => idx.filesForNode(id))) : ids;
  const allEdges = view.snapshot.edges.filter(e => endpointIds.has(e.sourceId) || endpointIds.has(e.targetId));
  const relatedRelationship = record => !exactSelection ? relevant(record) :
    [record.sourceId, record.targetId].filter(Boolean)
      .flatMap(id => idx.filesForNode(id)).some(fileId => endpointIds.has(fileId));
  const allRelationships = (view.agentAnalysis?.relationships ?? []).filter(relatedRelationship);
  const exactEdgeIds = new Set(target.kind === "edge" ? [target.id]
    : target.kind === "connection" && target.record.origin !== "agent" ? target.record.members ?? [] : []);
  const exactRelationshipIds = new Set(target.kind === "relationship" ? [target.id]
    : target.kind === "connection" && target.record.origin === "agent" ? target.record.members ?? [] : []);
  const selectedEdges = allEdges.filter(edge => exactEdgeIds.has(edge.id));
  const selectedRelationships = allRelationships.filter(record => exactRelationshipIds.has(record.id));
  const { controls, rows: edges } = filterDependencies(allEdges.filter(edge => !exactEdgeIds.has(edge.id)), options.resolution);
  const relationships = allRelationships.filter(record => !exactRelationshipIds.has(record.id));
  const incomplete = files.some(f => !["parsed", "unsupported"].includes(f.analysisStatus ?? (f.supported ? "parsed" : "unsupported"))) ||
    allEdges.some(e => e.resolution === "unresolved" || e.moduleLoad === "uncertain");
  const selected = selectedRelationships.length || selectedEdges.length
    ? listing("selected-relations", "Selected connection", [...selectedRelationships, ...selectedEdges], options,
      record => record.basis ? relationshipText(record) : dependencySearchText(record, idx),
      record => record.basis ? recordButton(idx.getAny(record.id),
        dependencyRoute(record, { source: nodeName(idx, record.sourceId), target: nodeName(idx, record.targetId) }),
        `${dependencyTypeLabel(record)} · ${dependencyOperation(record)} · ${record.description ?? "Source-backed interpretation"}`,
        [words(record.basis), contractEvidenceLabel(record)].filter(Boolean).join(" · "), record.stale)
        : dependencyRecord(record, idx), "The selected connection has no inspectable members.")
    : "";
  return selected + listing("relations", selected ? "Related investigated connections" : "Investigated connections", relationships, options, relationshipText,
    r => recordButton(idx.getAny(r.id), dependencyRoute(r, { source: nodeName(idx, r.sourceId), target: nodeName(idx, r.targetId) }),
      `${dependencyTypeLabel(r)} · ${dependencyOperation(r)} · ${r.description}`, [words(r.basis), contractEvidenceLabel(r)].filter(Boolean).join(" · "), r.stale),
    "No investigated connection has been submitted. Ask your coding agent to trace one source-backed route.")
    + (target.kind === "symbol" ? '<p class="lens-caveat">Import evidence describes the containing file.</p>' : "")
    + (files.length && files.every(file => file.analysisStatus === "unsupported") ? '<p class="lens-caveat">These files are inventory only. Structural extraction is unavailable for their formats.</p>' : "")
    + (incomplete ? '<p class="lens-caveat">Dependency evidence is incomplete for this selection. Review skipped files and unresolved references.</p>' : "")
    + controls
    + listing("edges", target.kind === "symbol" ? "Containing-file dependencies" : selected ? "Related extracted dependencies" : "Extracted dependencies", edges, options,
      e => dependencySearchText(e, idx),
      e => dependencyRecord(e, idx),
      controls ? "No dependencies in this category. Choose All to see the other dependencies." : "No extracted dependency touches this selection. Inspect the source or ask your coding agent to investigate communication that imports cannot show.");
}

function caseText(item) {
  return [item.id, item.title, item.status, item.fileId, item.expected, item.observed, item.assertion].join(" ");
}

function verificationRunText(run, includeCases = true) {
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
    ...(includeCases ? (run.testCases ?? []).map(caseText) : []),
  ].join(" ");
}

function readableDate(value) {
  if (!value) return "Date not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

const casePageKey = run => "cases-" + encodeURIComponent(run.id);

function verificationRunCard(run, view, selectedFileIds, repositoryWide, links = [], relevantRuleIds = [], options = {}, outcomeIndex) {
  const sourceUrl = verificationSourceUrl(run.sourceUrl);
  const sourceStale = run.snapshotRevision !== view.snapshot.revision;
  const scopedRuleIds = run.scope.ruleIds ?? [];
  const linkedRuleIds = relevantRuleIds.length
    ? relevantRuleIds.filter((ruleId) => scopedRuleIds.includes(ruleId))
    : scopedRuleIds;
  const ruleStale = verificationRecordIsStaleForRules(run, view.snapshot.revision, linkedRuleIds);
  const stale = sourceStale || ruleStale;
  const staleRules = new Set(run.staleRuleIds ?? []);
  const untrackedRules = new Set(run.untrackedRuleIds ?? []);
  const affectedRules = linkedRuleIds.filter((ruleId) => staleRules.has(ruleId));
  const freshness = sourceStale
    ? badge("Older source snapshot", "amber")
    : ruleStale
      ? badge(
          affectedRules.some((ruleId) => untrackedRules.has(ruleId))
            ? "Rule version untracked"
            : affectedRules.length < linkedRuleIds.length
              ? `${affectedRules.length} of ${linkedRuleIds.length} linked rules changed`
              : "Linked rule changed",
          "amber",
        )
      : badge(linkedRuleIds.length ? "Current source and rules" : "Current source snapshot", "teal");
  const overlap = run.scope.kind === "repository"
    ? selectedFileIds.length
    : run.scope.fileIds.filter(fileId => selectedFileIds.includes(fileId)).length;
  const scope = run.scope.kind === "repository"
    ? "Repository run"
    : `${run.scope.label || "Explicit file scope"} · ${run.scope.fileIds.length} ${run.scope.fileIds.length === 1 ? "file" : "files"}`;
  const currentContext = repositoryWide
    ? "Shown repository-wide"
    : run.scope.kind === "repository"
        ? run.testCases?.length ? "Repository-wide result with individual case outcomes. The suite status does not establish per-function coverage." : "Repository-wide result. Individual file coverage was not recorded."
      : `${overlap} scope ${overlap === 1 ? "file overlaps" : "files overlap"} the current selection`;
  const statusTone = run.status === "passed" ? "teal" : run.status === "cancelled" ? "slate" : "amber";
  const counts = run.counts
    ? `<div class="lens-summary"><span>${run.counts.passed} passed</span><span>${run.counts.failed} failed</span><span>${run.counts.skipped} skipped</span><span>${run.counts.todo} todo</span></div>`
    : "";
  const linkedCases = new Set(links.flatMap(link => matchingCaseResults(link, [run],
    view.agentAnalysis?.evidenceLinks, outcomeIndex).map(({testCase}) => testCase)));
  const relevantCases = (run.testCases ?? []).filter(item =>
    repositoryWide || selectedFileIds.includes(item.fileId) || linkedCases.has(item));
  // A matching run (e.g. its command) should still explain which cases failed.
  const cases = options.query && !verificationRunText(run, false).toLowerCase().includes(options.query)
    ? relevantCases.filter(item => caseText(item).toLowerCase().includes(options.query))
    : relevantCases;
  const requiredCaseIds = new Set((options.design?.acceptanceChecks ?? [])
    .filter(check => check.executionId === run.id && check.testCaseId).map(check => check.testCaseId));
  const orderedCases = [...cases].sort((left, right) =>
    Number(left.status !== "failed") - Number(right.status !== "failed") || left.title.localeCompare(right.title));
  const caseKey = casePageKey(run);
  const caseSize = 40;
  const lastCasePage = Math.max(0, Math.ceil(orderedCases.length / caseSize) - 1);
  const casePage = Math.min(options.pages?.[caseKey] ?? 0, lastCasePage);
  const visibleCases = orderedCases.slice(casePage * caseSize, (casePage + 1) * caseSize);
  const casePages = lastCasePage ? `<div class="lens-pages">
    <button type="button" class="subtle-button" ${action("lens-page", String(casePage - 1), caseKey)} ${casePage === 0 ? "disabled" : ""}>Previous cases</button>
    <button type="button" class="subtle-button" ${action("lens-page", String(casePage + 1), caseKey)} ${casePage === lastCasePage ? "disabled" : ""}>Next cases</button></div>` : "";
  const named = cases.length ? `<div data-lens-list="${esc(caseKey)}">${renderNamedCaseResults(visibleCases, view, {
    total: cases.length, historical: sourceStale, sourceCommit: run.sourceCommit, sourceUrl, requiredCaseIds,
    files: options.files,
  })}${casePages}</div>` : "";
  const failed = cases.find(item => item.status === "failed");
  return `<article class="lens-card ${stale ? "stale" : ""}">
    <header>${badge("Recorded execution", "blue")}${badge(words(run.status), statusTone)}${freshness}</header>
    <h3>${esc(failed ? failed.title + " failed" : scope)}</h3>${failed
      ? "<p><strong>The recorded behavior check failed.</strong> Structural conformance is reported separately.</p>" : ""}<p>${esc(currentContext)}</p>
    <p><code>${esc(run.command)}</code></p>${run.summary ? `<p>${esc(run.summary)}</p>` : ""}${counts}${named}
      ${run.sourceCommit ? `<p class="quiet">Recorded commit <code>${esc(run.sourceCommit)}</code></p>` : ""}
      ${sourceUrl ? `<a href="${esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open execution record</a>` : ""}
    <p class="quiet">Recorded ${esc(readableDate(run.completedAt || run.importedAt))}<span title="${esc(run.completedAt || run.importedAt || "")}"> · exact time</span>${run.scope.ruleIds.length ? ` · Rules: ${run.scope.ruleIds.map(esc).join(", ")}` : ""}</p>
  </article>`;
}

function verificationContent(view, idx, files, subjectFileIds, repositoryWide, options, assertions, focused) {
  const ids = new Set(files.map(f => f.id));
  const candidates = focused?.candidates ?? discoverTests(view, idx, ids);
  const selected = new Set(subjectFileIds);
  const allRuns = view.verificationRuns ?? [];
  const allLinks = view.agentAnalysis?.evidenceLinks ?? [];
  const outcomeIndex = createAssertionOutcomeIndex(allRuns, allLinks);
  const evidenceOptions = { ...options, files: idx.files };
  const historyIncomplete = view.verificationHistory?.hasMore === true;
  const remainingHistory = historyIncomplete ? " Load earlier runs above to search the remaining history." : "";
  const runs = [...(focused?.runs ?? allRuns)].filter(run => {
    const named = assertions.some(link => matchingCaseResults(link, [run], allLinks, outcomeIndex).length);
    if (focused) return named || run.scope.ruleIds?.includes(focused.entry.rule.id) || run.scope.kind === 'repository';
    return named || verificationRecordApplies(run, selected, repositoryWide);
  }).reverse();
  return '<p class="lens-caveat">Recorded results are imported evidence. Cthru never executes their commands. Test-file discovery and coding-agent assessments remain separate.</p>'
    + '<div class="lens-actions">' + button('Record results','execution-guide','list-checks') +
      button('Review selection','review-change','clipboard-check') +
      button('Investigate gaps','page','search','button','Needs investigation') +
      button('Design verification','page','network','button','Architecture design') + '</div>'
    + listing("assertions", "Assertions linked to behavior", assertions, options, evidenceText,
      link => renderTestAssertionCard(link, runs, view, allLinks, outcomeIndex),
      "No assertion has been linked to this behavior.")
    + listing("verification-runs", "Recorded execution results", runs, options, verificationRunText,
      run => verificationRunCard(run, view, subjectFileIds, repositoryWide, assertions,
        focused ? [focused.entry.rule.id] : [], evidenceOptions, outcomeIndex),
      "No recorded result in loaded history applies to the current context." + remainingHistory)
    + listing("known-test-files", "Known from recorded evidence",
      [...new Map(runs.flatMap(run => (run.testCases ?? []).map(item => [item.fileId, idx.files.get(item.fileId)]))
        .filter(([, file]) => file)).values()],
      options, fileText,
      file => recordButton(idx.getAny(file.id), file.path, "Named by an imported test result", "Recorded evidence"),
      "No loaded result names an exact test file in this context." + remainingHistory)
    + '<p class="lens-caveat">These paths are discovered test candidates, not execution results.</p>'
    + listing("tests", "Test-file candidates", candidates, options, fileText,
      f => recordButton(idx.getAny(f.id), f.path, ids.has(f.id) ? "Contained in this context" : "Imports a file in this context", "Execution unknown"),
      "No candidate was found. Import a result from the test you run, or ask your coding agent to identify the behavior check.");
}

const evidenceText = link => [link.id, link.title, link.description, link.testCase, link.classification, link.disagreement, ...(link.ruleIds ?? [])].join(" ");

function guidanceList(view, links, options) {
  return listing("guidance", "Guidance and implementation", links, options, evidenceText,
    link => renderGuidanceCard(link, view), "No guidance passage is linked. Ask which current document governs this selection, then record the exact passage.");
}

function proseContent(view, idx, files, relevant, options, links) {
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
  return guidanceList(view, links, options) + listing("citations", "Referenced prose evidence", evidence, options,
    ({ record, ref }) => `${idx.files.get(ref.fileId)?.path} ${explanation(record)}`,
    ({ record, ref }) => `<article class="lens-card"><header>${badge("Source evidence", "teal")}${record.stale ? badge("Needs refresh", "amber") : ""}</header><p>${esc(explanation(record))}</p>${sourceLink(ref, view)}</article>`,
    "No submitted interpretation cites prose for this selection.")
    + listing("prose", "Documentation and guidance", files.filter(f => proseFile(f.path)), options, fileText,
      f => recordButton(idx.getAny(f.id), f.path, words(f.language), "Source"), "No prose file is present in this context.");
}

function focusedContent(view, idx, lens, row, options) {
  const { rule } = row.entry;
  if (lens === 'Codebase') return listing('governed', 'Scope in this selection', row.scope, options,
    s => [idx.files.get(s.fileId)?.path, s.status, s.reason].join(' '),
    s => recordButton(idx.getAny(s.fileId), idx.files.get(s.fileId)?.path ?? s.fileId, s.reason, words(s.status)),
    'No matching file in this selection.');
  if (!row.included.size) return '<p class="lens-caveat">The rule explicitly excludes this selection.</p>';
  const note = rule.categories.includes(lens) ? '' : '<p class="lens-caveat">This rule does not request this evidence category.</p>';
  if (lens === 'Static analysis') return note + listing('findings', 'Findings in governed files', row.findings, options,
    f => [f.message, f.sourcePath, f.status].join(' '),
    f => `<article class="lens-card"><strong>${esc(words(f.status))}</strong><p>${esc(f.message)}</p>${f.line ? sourceLink({fileId:f.fileId,startLine:f.line,endLine:f.line},view) : recordButton(idx.getAny(f.fileId), f.sourcePath || f.fileId, 'File evidence', '')}</article>`, 'No finding recorded in these files.')
    + listing('evaluated-files', 'File evaluations', row.evaluations, options, e => [e.path,e.reason,e.status].join(' '),
      e => recordButton(idx.getAny(e.fileId), e.path, e.reason, e.statusLabel || words(e.status)), 'No file evaluations recorded.');
  if (lens === 'Verification') return note + verificationContent(view, idx, [...row.included].map(id => idx.files.get(id)).filter(Boolean), [...row.included], false, options, row.assertions, row);
  return note + guidanceList(view, row.guidance, options)
    + listing('rule-citations', 'Citations from rule assessments', row.citations, options,
      ref => idx.files.get(ref.fileId)?.path ?? ref.fileId, ref => (ref.stale ? badge('Assessment needs refresh', 'amber') : '') + sourceLink(ref, view), 'No prose citation in a rule assessment.')
    + listing('declared-evidence', 'Evidence references in the rule file', rule.evidence ?? [], options,
      text => text, text => `<p>${esc(text)}</p>`, 'The rule file lists no evidence references.');
}

export function renderLens(view, lens, selection, idx, options = {}) {
  const repositoryWide = options.repositoryWide === true || !selection;
  const target = repositoryWide ? idx.root : selection;
  const { subjectFileIds, contextFileIds } = selectionFiles(target, idx.filesForNode, view.snapshot, view.agentAnalysis);
  const subjects = new Set(subjectFileIds);
  const files = contextFileIds.map(id => idx.files.get(id)).filter(Boolean);
  const relevant = record => recordRelevantToSelection(record, target, subjects, idx.filesForNode);
  const search = {
    query: (options.filter ?? "").trim().toLowerCase(),
    pages: options.pages,
    resolution: options.resolution,
    design: options.design,
  };
  const links = selectionEvidence(view, target, idx, subjectFileIds);
  const rows = potetoRows(view, target, idx, subjectFileIds, links);
  const focused = rows.find(row => row.entry.rule.id === options.ruleId);
  const rules = ruleCards(view, lens, subjectFileIds, search.query, focused);
  const content = focused ? focusedContent(view, idx, lens, focused, search)
    : lens === "Codebase" ? codebaseContent(view, idx, files, target, relevant, search)
    : lens === "Static analysis" ? staticContent(view, idx, files, target, relevant, search)
    : lens === "Verification" ? verificationContent(view, idx, files, subjectFileIds, repositoryWide, search, links.filter(link => link.kind === 'test-assertion'))
    : proseContent(view, idx, files, relevant, search, links.filter(link => link.kind === 'guidance'));
  const inherited = target.kind === "symbol" ? '<p class="lens-caveat">Rule scopes apply through the containing file.</p>' : "";
  const evidenceOnly = contextFileIds.length - subjects.size;
  return `<div class="lens-context panel"><div><span class="eyebrow">Current context</span><h2>${esc(selectionTitle(target, idx))}</h2>
    <p>${files.length} inventoried context ${files.length === 1 ? "file" : "files"}${evidenceOnly ? ` · ${evidenceOnly} cited outside the selection` : ""}${contextFileIds.length > files.length ? ` · ${contextFileIds.length - files.length} unavailable` : ""}</p></div>
    <div class="lens-context-actions">${repositoryWide ? button("Use map selection", "lens-context", "focus", "button", "selection") : button("Repository-wide results", "lens-context", "maximize-2", "button", "repository")}</div></div>
    ${renderPotetoSummary(focused ? [focused] : rows, target)}
    ${focused ? `<div class="rule-focus"><span>Rule filter · <strong>${esc(focused.entry.rule.title)}</strong></span>${button('Show all rules','clear-lens-rule','x','button')}</div>` : ''}
    <div class="lens-layout"><section class="panel lens-results"><header class="panel-head"><span>${icon("list-filter", 17)} ${esc(lens)} evidence</span><label class="lens-search">${icon("search", 14)}<input id="lens-search" aria-label="Filter ${esc(lens)} evidence" value="${esc(options.filter ?? "")}" placeholder="Filter current context…"></label></header>${content}</section>
    <aside class="panel lens-requirements"><header class="panel-head"><span>${icon("notebook-tabs", 17)} Requirements and assessments</span></header><div class="lens-rule-body">${inherited}${rules.html || "<p>No matching requirement in this lens covers the current context.</p>"}${button("New rule", "new-rule", "plus", "button")}</div></aside></div>`;
}
