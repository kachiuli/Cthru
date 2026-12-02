import "./lenses.css";
import {
  action,
  badge,
  button,
  esc,
  icon,
  proseFile,
  testFile,
  words,
} from "./items.js";

const kindOrder = [
  "repository",
  "group",
  "package",
  "component",
  "file",
  "symbol",
  "relationship",
  "edge",
];

function itemForId(idx, id) {
  for (const kind of kindOrder) {
    const item = idx.get(kind, id);
    if (item) return item;
  }
  return null;
}

function endpointFiles(id, view) {
  const file = view.snapshot.files.find((candidate) => candidate.id === id);
  if (file) return [file.id];
  const component = view.snapshot.components.find(
    (candidate) => candidate.id === id,
  );
  if (component) return component.fileIds;
  const pkg = view.snapshot.packages?.find((candidate) => candidate.id === id);
  if (pkg) return pkg.fileIds;
  const group = view.agentAnalysis?.groups?.find(
    (candidate) => candidate.id === id,
  );
  if (group) return group.fileIds;
  for (const candidate of view.snapshot.files) {
    if (candidate.symbols.some((symbol) => symbol.id === id))
      return [candidate.id];
  }
  return [];
}

export function selectionFileIds(selection, view) {
  if (!selection || selection.kind === "repository")
    return view.snapshot.files.map((file) => file.id);
  if (selection.kind === "group") return selection.record.fileIds ?? [];
  if (selection.kind === "directory") return selection.record.fileIds ?? [];
  if (selection.kind === "package") return selection.record.fileIds ?? [];
  if (selection.kind === "component") return selection.record.fileIds ?? [];
  if (selection.kind === "file" || selection.kind === "symbol")
    return selection.file ? [selection.file.id] : [];
  if (selection.kind === "relationship") {
    return [
      ...new Set([
        ...endpointFiles(selection.record.sourceId, view),
        ...endpointFiles(selection.record.targetId, view),
      ]),
    ];
  }
  if (selection.kind === "edge") {
    return [selection.record.sourceId, selection.record.targetId].filter(
      Boolean,
    );
  }
  if (selection.kind === "connection") {
    const endpointIds = [
      selection.record.source,
      selection.record.target,
    ].flatMap((id) => endpointFiles(id, view));
    const memberIds = (selection.record.members ?? []).flatMap((memberId) => {
      const edge = view.snapshot.edges.find(
        (candidate) => candidate.id === memberId,
      );
      if (edge) return [edge.sourceId, edge.targetId].filter(Boolean);
      const relationship = view.agentAnalysis?.relationships?.find(
        (candidate) => candidate.id === memberId,
      );
      return relationship
        ? [relationship.sourceId, relationship.targetId].flatMap((id) =>
            endpointFiles(id, view),
          )
        : [];
    });
    return [...new Set([...endpointIds, ...memberIds])];
  }
  return [];
}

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
  if (!item) return "";
  return `<button class="lens-record" ${action("locate", item.id, item.kind)}>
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

function ruleCards(view, category, fileIds) {
  const ids = new Set(fileIds);
  const rules = relevantRules(view, category, fileIds);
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

function codebaseContent(view, idx, fileIds, selection) {
  const ids = new Set(fileIds);
  const groups = (view.agentAnalysis?.groups ?? []).filter((group) =>
    group.fileIds?.some((fileId) => ids.has(fileId)),
  );
  const roles = (view.agentAnalysis?.roles ?? []).filter((role) =>
    selection?.kind === "symbol"
      ? role.nodeId === selection.id
      : endpointFiles(role.nodeId, view).some((fileId) => ids.has(fileId)),
  );
  const files = view.snapshot.files.filter((file) => ids.has(file.id));
  return `<div class="lens-section"><h3>Semantic features <small>${groups.length}</small></h3>
    ${groups.map((group) => recordButton(idx.get("group", group.id), group.title, `${group.fileIds.length} member files`, "Agent group", group.stale)).join("") || '<p class="empty">No semantic feature overlaps this selection.</p>'}</div>
    <div class="lens-section"><h3>Responsibilities <small>${roles.length}</small></h3>
    ${
      roles
        .map((role) => {
          const item = itemForId(idx, role.nodeId);
          return recordButton(
            item,
            role.title,
            role.responsibility,
            words(role.basis),
            role.stale,
          );
        })
        .join("") ||
      '<p class="empty">No coding-agent responsibility has been submitted for this selection.</p>'
    }</div>
    <div class="lens-section"><h3>${selection?.kind === "symbol" ? "Containing file context" : "Structural files"} <small>${files.length}</small></h3>
    ${files
      .slice(0, 80)
      .map((file) =>
        recordButton(
          idx.get("file", file.id),
          file.path,
          file.supported
            ? `${file.symbols.length} declarations`
            : "Inventory only",
          file.supported ? "Parsed" : "Unsupported",
        ),
      )
      .join("")}</div>`;
}

function staticContent(view, idx, fileIds, selection) {
  const ids = new Set(fileIds);
  const edges = view.snapshot.edges.filter(
    (edge) => ids.has(edge.sourceId) || ids.has(edge.targetId),
  );
  const relationships = (view.agentAnalysis?.relationships ?? []).filter(
    (relationship) =>
      selection?.kind === "symbol"
        ? relationship.sourceId === selection.id ||
          relationship.targetId === selection.id
        : [relationship.sourceId, relationship.targetId]
            .flatMap((id) => endpointFiles(id, view))
            .some((fileId) => ids.has(fileId)),
  );
  const inherited = selection?.kind === "symbol";
  return `<div class="lens-section"><h3>Investigated connections <small>${relationships.length}</small></h3>
    ${relationships.map((relationship) => recordButton(idx.get("relationship", relationship.id), relationship.operation || relationship.description, `${words(relationship.type)} · ${relationship.description}`, words(relationship.basis), relationship.stale)).join("") || '<p class="empty">No source-backed communication contract overlaps this selection.</p>'}</div>
    <div class="lens-section"><h3>${inherited ? "Containing-file dependencies" : "Extracted dependencies"} <small>${edges.length}</small></h3>
    ${inherited ? '<p class="lens-caveat">Imports are extracted at file level. They are context for this function, not proof that it makes a call.</p>' : ""}
    ${
      edges
        .slice(0, 100)
        .map((edge) =>
          recordButton(
            idx.get("edge", edge.id),
            edge.specifier,
            `${idx.files.get(edge.sourceId)?.path ?? edge.sourceId}:${edge.line}`,
            edge.typeOnly ? "Type-only" : words(edge.resolution),
          ),
        )
        .join("") ||
      '<p class="empty">No structural dependency touches this selection.</p>'
    }</div>`;
}

function verificationContent(view, idx, fileIds, selection) {
  const ids = new Set(fileIds);
  const relatedTests = new Set(
    view.snapshot.edges
      .filter(
        (edge) =>
          ids.has(edge.targetId) &&
          testFile(idx.files.get(edge.sourceId)?.path ?? ""),
      )
      .map((edge) => edge.sourceId),
  );
  const candidates = view.snapshot.files.filter(
    (file) =>
      testFile(file.path) && (ids.has(file.id) || relatedTests.has(file.id)),
  );
  return `<div class="lens-caveat">${icon("circle-help", 16)} Test paths are verification candidates. Cthru has no execution result for them.${selection?.kind === "symbol" ? " Results are inherited from the containing file; they are not function-level proof." : ""}</div>
    <div class="lens-section"><h3>Test-file candidates <small>${candidates.length}</small></h3>
    ${candidates.map((file) => recordButton(idx.get("file", file.id), file.path, relatedTests.has(file.id) && !ids.has(file.id) ? "Imports a file in this context" : "Contained in this context", "Execution unknown")).join("") || '<p class="empty">No likely test file is contained in or structurally linked to this selection.</p>'}</div>`;
}

function proseContent(view, idx, fileIds, selection) {
  const ids = new Set(fileIds);
  const prose = view.snapshot.files.filter(
    (file) => ids.has(file.id) && proseFile(file.path),
  );
  const records = [
    ...(view.agentAnalysis?.roles ?? []),
    ...(view.agentAnalysis?.relationships ?? []),
    ...(view.agentAnalysis?.assessments ?? []),
  ].filter((record) => {
    if (selection?.kind === "symbol") {
      if (record.nodeId) return record.nodeId === selection.id;
      if (record.sourceId)
        return (
          record.sourceId === selection.id || record.targetId === selection.id
        );
      return record.fileIds?.some((fileId) => ids.has(fileId));
    }
    if (record.nodeId)
      return endpointFiles(record.nodeId, view).some((fileId) =>
        ids.has(fileId),
      );
    if (record.sourceId) {
      return [record.sourceId, record.targetId]
        .flatMap((id) => endpointFiles(id, view))
        .some((fileId) => ids.has(fileId));
    }
    return record.fileIds?.some((fileId) => ids.has(fileId));
  });
  const evidence = records.flatMap((record) =>
    (record.evidence ?? [])
      .filter((ref) =>
        proseFile(
          view.snapshot.files.find((file) => file.id === ref.fileId)?.path ??
            "",
        ),
      )
      .map((ref) => ({ record, ref })),
  );
  return `<div class="lens-section"><h3>Referenced prose evidence <small>${evidence.length}</small></h3>
    ${evidence.map(({ record, ref }) => `<article class="lens-card ${record.stale ? "stale" : ""}"><header>${badge("Source evidence", "teal")}${record.stale ? badge("Needs refresh", "amber") : ""}</header><p>${esc(record.responsibility || record.description || record.reasoning || record.assessment)}</p>${sourceLink(ref, view)}</article>`).join("") || '<p class="empty">No submitted interpretation cites prose in this selection.</p>'}</div>
    <div class="lens-section"><h3>Documentation and guidance <small>${prose.length}</small></h3>
    ${prose.map((file) => recordButton(idx.get("file", file.id), file.path, words(file.language), "Source")).join("") || '<p class="empty">No prose file is contained in this selection.</p>'}</div>`;
}

/** A Poteto lens follows the architectural selection unless repositoryWide is explicitly chosen. */
export function renderLens(view, lens, selection, idx, options = {}) {
  const repositoryWide = options.repositoryWide === true || !selection;
  const target = repositoryWide ? idx.root : selection;
  const allIds = selectionFileIds(target, view);
  const query = String(options.filter ?? "")
    .trim()
    .toLocaleLowerCase();
  const fileIds = query
    ? allIds.filter((id) => {
        const file = idx.files.get(id);
        return `${file?.path ?? id} ${file?.symbols?.map((symbol) => symbol.name).join(" ") ?? ""}`
          .toLocaleLowerCase()
          .includes(query);
      })
    : allIds;
  const ruleResult = ruleCards(view, lens, allIds);
  const content =
    lens === "Codebase"
      ? codebaseContent(view, idx, fileIds, target)
      : lens === "Static analysis"
        ? staticContent(view, idx, fileIds, target)
        : lens === "Verification"
          ? verificationContent(view, idx, fileIds, target)
          : proseContent(view, idx, fileIds, target);
  const inheritedRuleContext =
    target?.kind === "symbol"
      ? '<p class="lens-caveat">Rule scopes resolve to files and packages. These requirements are inherited from the containing file.</p>'
      : "";
  return `<div class="lens-context panel">
      <div><span class="eyebrow">Current context</span><h2>${esc(repositoryWide ? view.snapshot.name : target.title)}</h2><p>${fileIds.length} of ${allIds.length} context files shown</p></div>
      <div class="lens-context-actions">${repositoryWide ? button("Use map selection", "lens-context", "focus", "button", "selection") : button("Repository-wide results", "lens-context", "maximize-2", "button", "repository")}</div>
    </div>
    <div class="lens-layout"><section class="panel lens-results"><header class="panel-head"><span>${icon("list-filter", 17)} ${esc(lens)} evidence</span><label class="lens-search">${icon("search", 14)}<input id="lens-search" value="${esc(options.filter ?? "")}" placeholder="Filter current context…"></label></header>${content}</section>
    <aside class="panel lens-requirements"><header class="panel-head"><span>${icon("notebook-tabs", 17)} Requirements and assessments</span></header><div class="lens-rule-body">${inheritedRuleContext}${ruleResult.html || "<p>No requirement in this lens covers the current context.</p>"}${button("New rule", "new-rule", "plus", "button")}</div></aside></div>`;
}
