import {
  esc,
  icon,
  action,
  button,
  badge,
  words,
  revision,
  edgeLabel,
  moduleLoadLabel,
  itemLink,
  selectionTitle,
  endpointNames,
} from "./items.js";
import { recordRelevantToSelection, selectionFiles } from "../selection.js";
import { MAX_FILES } from "../scan-options.js";
import { communicationTypes, contractEvidenceLabel, operationsOnImportRoute } from "../contract.js";
import { resolutionSummary } from "../resolution-status.js";
import {
  dependencyBindingLabel,
  dependencyBindingNames,
  dependencyBundleCountLabel,
  dependencyBundleCountExplanation,
  dependencyBundleLabel,
  dependencyDetail,
  dependencyOperation,
  dependencyReferenceGroups,
  dependencySourceReferenceId,
  splitDependencyReferenceBindings,
  packageSpecifier,
  dependencyRoute,
  dependencyTypeLabel,
  dependencyVerb,
  isNodeEntry,
} from "../dependency-description.js";
import { dependencyComparisonRows, renderDependencyComparison } from "./dependency-comparison.js";
import { potetoRows, renderPotetoSummary, selectionEvidence } from "./poteto-summary.js";
import { purposeNames, sourcePurpose } from "../source-purpose.js";

const INSPECTOR_DEPENDENCY_PAGE_SIZE = 40;
const dependencyPages = new Map();

export function setInspectorDependencyFilter(itemId, value) {
  dependencyPages.set(itemId, { query: String(value ?? ''), page: 0 });
}

export function moveInspectorDependencyPage(itemId, direction) {
  const current = dependencyPages.get(itemId) ?? { query: '', page: 0 };
  dependencyPages.set(itemId, {
    ...current,
    page: Math.max(0, (Number(current.page) || 0) + (direction === 'next' ? 1 : -1)),
  });
}

const section = (label, body, className = "") =>
  `<section class="detail-section ${className}"><h4>${esc(label)}</h4>${body}</section>`;
const row = (key, value) =>
  `<div class="kv"><span>${esc(key)}</span><strong>${esc(value)}</strong></div>`;
const list = (values, empty = "None established.") =>
  values?.length
    ? `<ul class="plain-list">${values.map((value) => `<li>${esc(value)}</li>`).join("")}</ul>`
    : `<p>${esc(empty)}</p>`;
const basisTone = (basis) =>
  ({
    documented: "teal",
    inferred: "violet",
    unresolved: "amber",
    extracted: "blue",
  })[basis] ?? "slate";
const assessmentText = (status) =>
  ({
    "violation-found": "Violation found",
    "no-violation-found": "No violation found within evaluated scope",
    "not-evaluated": "Not evaluated",
    unresolved: "Unresolved",
  })[status] ?? words(status);

const sourceButton = (ref, idx, label) => {
  const file = idx.files.get(ref.fileId);
  if (file?.readable === false) return '<small>' + esc(file.path) +
    ' · Source unavailable under file access or size restrictions</small>';
  const start = Number(ref.startLine) || 1;
  const end = Number(ref.endLine) || start;
  return `<button type="button" class="source-link" ${action("source", ref.fileId)} data-line="${start}" data-end="${end}">${icon("code-xml", 14)}${esc(label ?? `${file?.path ?? ref.fileId}:${start}`)}${icon("arrow-up-right", 13)}</button>`;
};

function evidenceList(evidence, idx) {
  if (!evidence?.length) return "<p>No source evidence attached.</p>";
  return `<div class="evidence-links">${evidence.map((ref) => sourceButton(ref, idx)).join("")}</div>`;
}

function linkedNodeList(values, idx) {
  if (!values?.length) return "<p>None established.</p>";
  return `<ul class="plain-list">${values
    .map((value) => {
      const item = lookupItem(idx, value);
      return `<li>${item ? itemLink(item) : esc(value)}</li>`;
    })
    .join("")}</ul>`;
}

function lookupItem(idx, id) {
  return idx.getAny(id) ?? null;
}

function dependencyComparison(item, idx, comparisonPlan) {
  let references = [];
  if (item.kind === "edge" || item.kind === "relationship") references = [item];
  else if (item.kind === "connection") references = (item.record.members ?? [])
    .map(id => idx.get("edge", id) ?? idx.get("relationship", id)).filter(Boolean);
  if (!references.length) return "";
  const design = comparisonPlan?.design ?? {};
  const wholeStatements = new Set((design.changes ?? []).flatMap(change => change.refIds ?? []));
  const entries = references.flatMap(item =>
    item.kind === "edge" && !wholeStatements.has(item.id)
      ? splitDependencyReferenceBindings(item.record) : [item.record]);
  const titleOf = (id, fallback) => {
    const endpoint = id ? idx.getAny(id) : null;
    return endpoint?.file?.path ?? endpoint?.record?.path ?? endpoint?.title ?? fallback ?? id;
  };
  const report = comparisonPlan?.comparisonReport;
  const rows = dependencyComparisonRows(entries, {
    design,
    titleOf,
    verificationResults: report?.results ?? [],
    reconciliation: report?.reconciliation,
    noDecisionLabel: design.id ? "No change planned" : "",
  });
  const state = dependencyPages.get(item.id) ?? { query: '', page: 0 };
  const searchText = row => [row.operation, row.detail, row.current, row.proposed,
    row.reference.sourcePath, row.reference.targetPath, row.reference.specifier]
    .filter(Boolean).join(' ').toLowerCase();
  const query = state.query.trim().toLowerCase();
  const matched = query ? rows.filter(row => searchText(row).includes(query)) : rows;
  const pages = Math.max(1, Math.ceil(matched.length / INSPECTOR_DEPENDENCY_PAGE_SIZE));
  const page = Math.max(0, Math.min(Number(state.page) || 0, pages - 1));
  const start = page * INSPECTOR_DEPENDENCY_PAGE_SIZE;
  const shown = matched.slice(start, start + INSPECTOR_DEPENDENCY_PAGE_SIZE);
  const first = matched.length ? start + 1 : 0;
  const last = Math.min(start + INSPECTOR_DEPENDENCY_PAGE_SIZE, matched.length);
  const summary = `${first}–${last} of ${matched.length} matching · ${rows.length} total`;
  const allGroups = dependencyReferenceGroups(entries);
  const purposes = Object.entries(allGroups.reduce((counts, file) => {
    const purpose = file.purpose ?? sourcePurpose(file.sourcePath);
    counts[purpose] = (counts[purpose] ?? 0) + 1;
    return counts;
  }, {})).map(([purpose, count]) => `${count} ${purposeNames[purpose].toLowerCase()} source file${count === 1 ? '' : 's'}`).join(' · ');
  const counts = `<p class="dependency-counts">${esc(dependencyBundleCountLabel(entries) +
    (purposes ? ` · ${purposes}` : ''))}</p><p class="dependency-count-explanation">${esc(dependencyBundleCountExplanation(entries))}</p>`;
  const shownGroups = dependencyReferenceGroups(shown.map(row => row.reference));
  const shownStatements = shownGroups.reduce((total, file) => total + file.statements.length, 0);
  const grouping = `<details class="inspector-dependency-groups"><summary>${shown.length} shown operation${shown.length === 1 ? '' : 's'} grouped by ` +
    `${shownGroups.length} file${shownGroups.length === 1 ? '' : 's'} and ${shownStatements} statement${shownStatements === 1 ? '' : 's'}</summary>` +
    shownGroups.map(file => `<section><strong>${esc(file.label)}</strong><span>${file.referenceIds.length} editable occurrence${file.referenceIds.length === 1 ? '' : 's'}</span>` +
      `<ul>${file.statements.map(statement => `<li>${esc(statement.label)} · ${statement.referenceIds.length} occurrence${statement.referenceIds.length === 1 ? '' : 's'}</li>`).join('')}</ul></section>`).join('') + '</details>';
  const table = renderDependencyComparison(shown, {
    caption: design.id ? "Dependency plan" : "Dependency comparison",
    showVerification: Boolean(design.id),
    planAction: row => !design.id ? button("Plan this operation", "design-connection",
      "pencil-ruler", "subtle-button", row.id, idx.getAny(dependencySourceReferenceId(row.id))?.kind) : "",
    actionAttributes: row => {
      const target = idx.get("edge", dependencySourceReferenceId(row.id)) ?? idx.get("relationship", row.id);
      return target ? {
        "data-action": "select",
        "data-id": target.id,
        "data-kind": target.kind,
      } : null;
    },
    evidenceHtml: row => {
      const purpose = purposeNames[row.reference.purpose ?? sourcePurpose(row.reference.sourcePath ?? row.reference.path)];
      const context = `<small class="dependency-purpose">${esc(purpose)} source</small>`;
      if (row.reference.evidence?.length)
        return context + '<div class="dependency-source">' + evidenceList(row.reference.evidence, idx) + '</div>';
      const source = idx.get("file", row.reference.sourceId);
      if (!source || !Number.isInteger(row.reference.line)) return context;
      return context + '<div class="dependency-source">' + sourceButton({
        fileId: source.id,
        startLine: row.reference.line,
        endLine: row.reference.endLine ?? row.reference.line,
      }, idx, "View source") + '</div>';
    },
  });
  if (rows.length <= INSPECTOR_DEPENDENCY_PAGE_SIZE && !query) return counts + grouping + table;
  return counts + `<div class="inspector-dependency-controls"><label>${icon('search', 13)}<input type="search" ` +
    `data-inspector-dependency-filter="${esc(item.id)}" value="${esc(state.query)}" ` +
    `placeholder="Find an operation or file" aria-label="Filter dependency operations"></label>` +
    `<div><button type="button" class="subtle-button" ${action('inspector-dependency-page', item.id, 'previous')} ` +
    `${page === 0 ? 'disabled' : ''}>Previous</button><span role="status">${esc(summary)}</span>` +
    `<button type="button" class="subtle-button" ${action('inspector-dependency-page', item.id, 'next')} ` +
    `${page >= pages - 1 ? 'disabled' : ''}>Next</button></div></div>${grouping}${table || '<p>No dependency operation matches this search.</p>'}`;
}

function dependencyPartitions(edges, ids) {
  const internal = [], outgoing = [], incoming = [];
  for (const edge of edges) {
    const sourceInside = ids.has(edge.sourceId);
    const targetInside = ids.has(edge.targetId);
    if (sourceInside && targetInside) internal.push(edge);
    else if (sourceInside) outgoing.push(edge);
    else if (targetInside) incoming.push(edge);
  }
  return { internal, outgoing, incoming };
}

function dependencyPartner(edge, direction, idx) {
  const id = direction === "outgoing" ? edge.targetId : edge.sourceId;
  const endpoint = id ? lookupItem(idx, id) : null;
  const item = endpoint?.kind === "file" && endpoint.parentKind !== "repository"
    ? idx.get(endpoint.parentKind, endpoint.parentId) ?? endpoint
    : endpoint;
  const external = !id && edge.resolution === "external";
  const externalName = external ? packageSpecifier(edge.specifier) : null;
  // A resolved external package is one dependency even when several source
  // files use it. Unresolved paths retain the importer because equal relative
  // specifiers do not establish a shared target.
  const key = item?.id || id || (external ? `external:${externalName}` :
    `${edge.sourceId ?? "unknown-source"}:${edge.resolution ?? "unresolved"}:${edge.specifier}`);
  const unresolvedSource = !item && !external
    ? idx.files.get(edge.sourceId)?.path ?? edge.sourceId ?? "unknown source"
    : null;
  const label = item?.file?.path ?? item?.title ?? externalName ?? edge.specifier ?? key;
  return { item, key, label: unresolvedSource ? `${label} from ${unresolvedSource}` : label };
}

function dependencyPartners(edges, direction, idx) {
  const groups = new Map();
  for (const edge of edges) {
    const { item, key, label } = dependencyPartner(edge, direction, idx);
    const group = groups.get(key) ?? { item, label, edges: [] };
    group.edges.push(edge);
    groups.set(key, group);
  }
  if (!groups.size) return "<p>None found in the scanned source.</p>";
  const sorted = [...groups.values()].sort((a, b) => b.edges.length - a.edges.length);
  return `<ul class="plain-list">${sorted.slice(0, 8).map(group => {
      const types = [...new Set(group.edges.map(dependencyTypeLabel))].join(" · ");
      const target = group.item ? itemLink(group.item, group.label) : `<code>${esc(group.label)}</code>`;
      const specifiers = [...new Set(group.edges.map(edge => edge.specifier).filter(Boolean))];
      const subpaths = specifiers.length > 1
        ? `<small>Entry points: ${specifiers.slice(0, 3).map(esc).join(" · ")}${specifiers.length > 3 ? ` · +${specifiers.length - 3} more` : ""}</small>`
        : "";
      return `<li>${target}<small>${esc(types)} · ${group.edges.length} ${group.edges.length === 1 ? "reference" : "references"}</small>${subpaths}</li>`;
    }).join("")}</ul>${sorted.length > 8
      ? `<p>Showing 8 of ${sorted.length} dependencies.</p>${button("Browse all dependencies", "contract-overflow", "list-tree", "subtle-button")}`
      : ""}`;
}

function dependencyContext(edges, ids, idx) {
  const { internal, outgoing, incoming } = dependencyPartitions(edges, ids);
  const summary = (partnerCount, referenceCount, partnerLabel) =>
    `${partnerCount} ${partnerLabel}${partnerCount === 1 ? "" : "s"} across ${referenceCount} ${referenceCount === 1 ? "reference" : "references"}`;
  return section("Dependencies",
    '<details open><summary>What does this use?</summary>' +
    row("Uses outside this area", summary(new Set(outgoing.map(edge => dependencyPartner(edge, "outgoing", idx).key)).size, outgoing.length, "destination")) +
    dependencyPartners(outgoing, "outgoing", idx) +
    '</details><details open><summary>Who uses this?</summary>' +
    row("Used by outside areas", summary(new Set(incoming.map(edge => dependencyPartner(edge, "incoming", idx).key)).size, incoming.length, "source")) +
    dependencyPartners(incoming, "incoming", idx) +
    '</details>' + row("Internal references", `${internal.length} ${internal.length === 1 ? "reference" : "references"}`));
}

const dependencyRole = field => ({
  dependencies: "Runtime dependency",
  optionalDependencies: "Optional runtime dependency",
  peerDependencies: "Peer dependency",
  devDependencies: "Development dependency",
})[field] ?? words(field);

function declaredPackages(record, snapshot, ids) {
  const declarations = record.dependencyDeclarations ?? [];
  if (!declarations.length) return "";
  const grouped = new Map();
  for (const declaration of declarations) {
    const entry = grouped.get(declaration.name) ?? { name: declaration.name, declarations: [] };
    entry.declarations.push(declaration);
    grouped.set(declaration.name, entry);
  }
  const observed = new Map();
  for (const edge of snapshot.edges) if (ids.has(edge.sourceId)) {
    const name = packageSpecifier(edge.specifier);
    if (name) observed.set(name, (observed.get(name) ?? 0) + 1);
  }
  const rows = [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const roles = entry.declarations.map(declaration =>
      `${dependencyRole(declaration.field)} · ${declaration.specifier}`).join("; ");
    const count = observed.get(entry.name) ?? 0;
    return `<li><strong>${esc(entry.name)}</strong><span>${esc(roles)}</span><small>${count
      ? `${count} observed ${count === 1 ? "import" : "imports"} in parsed source`
      : "No observed import in the parsed scope"}</small></li>`;
  }).join("");
  return `<details><summary>${grouped.size} declared package${grouped.size === 1 ? "" : "s"}</summary><p>Declarations come from package.json. Observed imports reflect only the parsed scope.</p><ul class="plain-list">${rows}</ul></details>`;
}

function interpretationDetails(record, idx, prefix = "") {
  const fields = [
    [prefix ? `${prefix} inputs` : "Inputs", record.inputs],
    [prefix ? `${prefix} outputs` : "Outputs", record.outputs],
    ["Effects", record.effects],
    ["Errors", record.errors],
  ];
  return `${record.operation ? row("Operation", record.operation) : ""}${fields
    .filter(([, values]) => values?.length)
    .map(([label, values]) => section(label, list(values)))
    .join(
      "",
    )}${section("Supporting source", evidenceList(record.evidence, idx))}`;
}

const CONTRACT_LIMIT = 8;

const contractSideLabels = (type) =>
  ({
    api: ["Client expectation", "Provider contract"],
    call: ["Caller expectation", "Callee contract"],
    event: ["Emitter claim", "Receiver contract"],
    "data-access": ["Accessing code claim", "Data adapter contract"],
  })[type] ?? ["Source-side claim", "Target-side claim"];

function endpointLink(id, idx, unresolvedLabel, name) {
  if (id?.startsWith('external:')) return '<span>External · ' + esc(id.slice(9)) + '</span>';
  const item = id ? lookupItem(idx, id) : null;
  return item ? itemLink(item, name) : `<span class="contract-open-end">${esc(unresolvedLabel)}</span>`;
}

function contractRoute(record, idx) {
  const unknownTarget = record.targetStatus === "unresolved"
    ? ({ event: "Receiver unknown", "data-access": "Data provider unknown", api: "Provider unknown" })[record.type] ?? "Target unknown"
    : "Provider not established";
  const [from, to] = endpointNames(idx.getAny(record.sourceId), idx.getAny(record.targetId));
  return `<div class="contract-route">${endpointLink(record.sourceId, idx, "Source not established", from)}${icon("arrow-right", 14)}${endpointLink(record.targetId, idx, unknownTarget, to)}</div>`;
}

function sideClaim(side, label, idx, missing) {
  if (!side)
    return `<div class="contract-side missing"><strong>${esc(label)}</strong><p>${esc(missing)}</p></div>`;
  return `<div class="contract-side"><strong>${esc(label)}</strong><p>${esc(side.summary)}</p>${evidenceList(side.evidence, idx)}</div>`;
}

function relationshipContract(record, idx, { compact = false } = {}) {
  if (record.type === "import")
    return `<div class="agent-contract ${record.stale ? "stale" : ""}"><div class="row spread"><span>${badge("Interpreted dependency", "blue")}</span><span>${badge(words(record.basis), basisTone(record.basis))}${record.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div><h3>${esc(record.description || record.operation || "Investigated import")}</h3>${contractRoute(record, idx)}<div class="contract-attribution"><strong>No runtime contract established</strong><p>An import establishes a source dependency. This interpretation does not establish a call or data flow.</p></div>${compact ? "" : interpretationDetails(record, idx)}</div>`;
  const [sourceLabel, targetLabel] = contractSideLabels(record.type);
  const evidenceLabel = contractEvidenceLabel(record);
  const hasSides = Boolean(record.contractSides?.source || record.contractSides?.target);
  const claims = hasSides
    ? `<div class="contract-sides">${sideClaim(record.contractSides?.source, sourceLabel, idx, `${sourceLabel} not investigated.`)}${sideClaim(record.contractSides?.target, targetLabel, idx, `${targetLabel} not investigated.`)}</div>`
    : `<div class="contract-attribution"><strong>Endpoint attribution not investigated</strong><p>The saved interpretation describes the relationship as a whole. It does not establish separate expectations for each endpoint.</p></div>`;
  const missingSideRequest = !record.contractSides?.source || !record.contractSides?.target
    ? button("Investigate missing contract side", "contract-request", "copy", "subtle-button", record.id, "relationship")
    : "";
  return `<div class="agent-contract ${record.stale ? "stale" : ""}">
    <div class="row spread"><span>${badge(words(record.type), "blue")}${record.operation ? badge(record.operation, "slate") : ""}${evidenceLabel ? badge(evidenceLabel, "violet") : ""}</span><span>${badge(words(record.basis), basisTone(record.basis))}${record.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div>
    ${record.mechanism ? row("Mechanism", record.mechanism) : ""}
    <h3>${esc(record.description || record.operation || "Investigated relationship")}</h3>
    ${contractRoute(record, idx)}
    ${claims}
    ${missingSideRequest}
    ${compact ? "" : interpretationDetails(record, idx)}
  </div>`;
}

function agentRole(role, idx, item) {
  return `<section class="agent-role ${role.stale ? "stale" : ""}">
    <div class="row spread"><span class="fact-label agent"><span></span> Responsibility</span><span>${badge(words(role.basis), basisTone(role.basis))}${role.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div>
    <h3>${esc(role.title)}</h3><p class="role-responsibility">${esc(role.responsibility)}</p>
    ${interpretationDetails(role, idx, "Role")}
    ${role.dependencies?.length ? section("Relevant dependencies", linkedNodeList(role.dependencies, idx)) : ""}
    ${role.consumers?.length ? section("Known consumers", linkedNodeList(role.consumers, idx)) : ""}
    ${role.stale ? `<div class="analysis-refresh"><strong>Explanation needs review</strong><p>Supporting source or rules changed. Prepare an updated request, let the coding agent submit current evidence, then choose <strong>Reload analysis</strong>.</p>${button("Prepare updated explanation", "agent-request", "copy", "subtle-button", item.id, item.kind)}</div>` : ""}
  </section>`;
}

function unexplainedResponsibility(item) {
  const subject = item.kind === "group" ? "feature" : item.kind;
  return `<section class="agent-empty responsibility-empty"><span>${icon("bot", 15)} Purpose not yet investigated</span><p>Cthru has structural facts for this ${esc(subject)}, but no source-backed responsibility has been submitted.</p>${button("Prepare explanation request", "agent-request", "copy", "subtle-button", item.id, item.kind)}</section>`;
}

function unexplainedSymbol(item, hasContract) {
  const heading = hasContract
    ? "Responsibility not investigated"
    : "Responsibility and runtime contract not investigated";
  const detail = hasContract
    ? "Known declaration facts and the source-backed contract remain available here."
    : "The signature, location, declared inputs, output and dependencies below are extracted facts. They do not establish runtime behavior.";
  return `<section class="agent-empty responsibility-empty symbol-investigation"><span>${icon("bot", 15)} ${esc(heading)}</span><p>${esc(detail)}</p>${button("Ask coding agent to explain this function", "agent-request", "copy", "subtle-button", item.id, item.kind)}<small>After the agent submits current source evidence, choose <strong>Reload analysis</strong> to show it here.</small></section>`;
}

function unexplainedConnection(item) {
  const entry = item.kind === "edge" && isNodeEntry(item.record.kind) ||
    item.kind === "connection" && ["child process entry", "worker entry"].includes(item.record.type);
  const fact = entry
    ? "The launch remains an extracted source fact. It identifies a runtime entry point, but not completion, timing or messages between processes. Launch targets are dependency context only; they do not expand selected files or their rule scope."
    : "The import remains an extracted source fact. Related investigated operations appear separately when their endpoints and evidence match this route.";
  return `<section class="agent-empty"><span>${icon("bot", 15)} No contract attached to this dependency</span><p>${fact}</p>${button("Prepare contract request", "contract-request", "copy", "subtle-button", item.id, item.kind)}</section>`;
}

function relatedInvestigatedOperations(view, item, idx) {
  if (item.kind !== "edge" && (item.kind !== "connection" || item.record.origin === "agent")) return "";
  const related = operationsOnImportRoute(item, view.agentAnalysis?.relationships ?? [], idx);
  if (!related.length) return "";
  const shown = related.slice(0, 6).map(record => {
    const relationship = idx.get("relationship", record.id);
    const source = lookupItem(idx, record.sourceId);
    const target = lookupItem(idx, record.targetId);
    const route = `${source?.title ?? record.sourceId} → ${target?.title ?? record.targetId}`;
    return `<details class="contract-member"><summary>${badge(words(record.type), "blue")}<strong>${esc(record.operation || record.description)}</strong>${record.stale ? badge("Needs refresh", "amber") : ""}</summary><p>${esc(route)}</p>${evidenceList(record.evidence, idx)}${relationship ? itemLink(relationship, "Inspect this investigated operation") : ""}</details>`;
  }).join("");
  const remaining = related.length - Math.min(related.length, 6);
  return section("Related investigated operations",
    `<p>These source-backed records share this dependency route. The import alone does not prove that an operation runs.</p>${shown}` +
    (remaining ? `<p>${remaining} more related operations are available in Static analysis.</p>` : ""),
    "related-operations");
}

function endpointMembership(record, item, selected, idx) {
  const sourceFiles = record.sourceId ? idx.filesForNode(record.sourceId) : [];
  const targetFiles = record.targetId ? idx.filesForNode(record.targetId) : [];
  const sourceExact = record.sourceId === item.id;
  const targetExact = record.targetId === item.id;
  if (item.kind === "symbol")
    return { sourceExact, targetExact, sourceMember: sourceExact, targetMember: targetExact };
  const selectedIsArea = ["repository", "package", "component", "directory", "group"].includes(item.kind);
  const containsEndpoint = (endpointId, endpointFiles, exact) => {
    if (exact) return true;
    const endpoint = endpointId ? lookupItem(idx, endpointId) : null;
    if (!endpoint || !endpointFiles.length) return false;
    if (!["file", "symbol"].includes(endpoint.kind) && !selectedIsArea) return false;
    return endpointFiles.every((id) => selected.has(id));
  };
  const sourceMember = containsEndpoint(record.sourceId, sourceFiles, sourceExact);
  const targetMember = containsEndpoint(record.targetId, targetFiles, targetExact);
  return { sourceExact, targetExact, sourceMember, targetMember };
}

function contractDirection(record, membership) {
  if (membership.sourceMember && membership.targetMember) return "Internal";
  if (membership.sourceMember) {
    if (record.type === "api" && !record.contractSides?.source) return "Outgoing";
    return ({ api: "Uses", call: "Calls", event: "Emits", "data-access": "Accesses" })[record.type] ?? "Outgoing";
  }
  if (membership.targetMember) {
    if (record.type === "api" && !record.contractSides?.target)
      return record.contractSides?.source ? "Targeted by" : "Incoming";
    return ({ api: "Provides", call: "Called by", event: "Receives", "data-access": "Accessed by" })[record.type] ?? "Incoming";
  }
  return null;
}

function renderContracts(view, item, idx, selectedFileIds) {
  if (["relationship", "connection", "edge"].includes(item.kind)) return { html: "", hasContracts: false };
  const selected = new Set(selectedFileIds);
  const contexts = (view.agentAnalysis?.relationships ?? [])
    .filter((record) => communicationTypes.has(record.type))
    .map((record) => {
      const membership = endpointMembership(record, item, selected, idx);
      return { record, membership, direction: contractDirection(record, membership) };
    })
    .filter((entry) => entry.direction)
    .sort((left, right) =>
      Number(right.membership.sourceExact || right.membership.targetExact) -
        Number(left.membership.sourceExact || left.membership.targetExact) ||
      Number(left.record.stale) - Number(right.record.stale) ||
      left.record.id.localeCompare(right.record.id));
  if (!contexts.length)
    return {
      hasContracts: false,
      html: `<section class="detail-section contracts-section"><h4>Contracts</h4><div class="contract-empty"><strong>No source-backed contract recorded</strong><p>Imports and declared parameters remain visible as structural facts. They do not establish runtime communication.</p>${button("Prepare contract request", "contract-request", "copy", "subtle-button", item.id, item.kind)}</div></section>`,
    };
  const shown = contexts.slice(0, CONTRACT_LIMIT);
  const cards = shown.map(({ record, direction, membership }) => {
    const exact = membership.sourceExact || membership.targetExact;
    return `<details class="contract-member"${exact ? " open" : ""}><summary><strong>${esc(direction)}</strong> ${badge(words(record.type), "blue")}<span>${esc(record.operation || record.description)}</span>${record.stale ? badge("Needs refresh", "amber") : ""}</summary>${relationshipContract(record, idx)}</details>`;
  }).join("");
  const remaining = contexts.length - shown.length;
  return {
    hasContracts: true,
    html: section("Contracts", `${cards}${remaining ? `<p class="contract-overflow">Showing ${shown.length} of ${contexts.length} contracts. ${remaining} remain available in the selection-scoped Static analysis list.</p>${button("Browse all investigated connections", "contract-overflow", "list-tree", "subtle-button")}` : ""}`, "contracts-section"),
  };
}

function agentRelationship(record, idx) {
  return relationshipContract(record, idx) +
    button("Trace this workflow", "trace-workflow", "route", "button full", record.id, "relationship");
}

function agentConnection(record, idx) {
  const source = lookupItem(idx, record.source);
  const target = lookupItem(idx, record.target);
  const members = (record.members ?? [])
    .map((id) => idx.get("relationship", id))
    .filter(Boolean);
  const { staleCount, currentCount, bases } = record;
  const contracts = members.map(({ id, record: contract }) => {
    const status = contract.stale ? badge("Needs refresh", "amber") : badge("Current", "teal");
    return `<details class="contract-member"><summary><strong>${esc(contract.operation || words(contract.type))}</strong> ${badge(words(contract.type), "blue")}${badge(words(contract.basis), basisTone(contract.basis))}${status}</summary>
      ${relationshipContract(contract, idx)}
      ${button("Inspect relationship", "select", "arrow-right", "text-link", id, "relationship")}</details>`;
  });
  return `<section class="agent-role ${staleCount ? "stale" : ""}">
    <div class="row spread"><span class="fact-label agent"><span></span> Agent relationship aggregate</span></div>
    <h3>${esc(record.count)} ${esc(words(record.type))} relationships</h3>
    <div class="contract-route">${source ? itemLink(source) : endpointLink(record.source, idx, "Source not established")}${icon("arrow-right", 14)}${target ? itemLink(target) : endpointLink(record.target, idx, "Provider not established")}</div>
    ${row("Freshness", `${currentCount} current · ${staleCount} stale`)}
    ${row("Evidence basis", bases.map(words).join(" · "))}
    ${section("Underlying contracts", contracts.join(""))}
    ${button("Trace this workflow", "trace-workflow", "route", "button full", record.id, "connection")}
  </section>`;
}

function projectGap(context) {
  if (context?.status !== "missing") return "";
  if (context.excludedProjectPaths?.length)
    return row("Outside project scope", context.excludedProjectPaths.join(", ")) +
      "<p>Check files, include and exclude in the intended compiler project, or add a dedicated configuration for this file.</p>";
  return row("Compiler context", context.reason === "no-nearby-project"
    ? "No nearby project includes this file" : "No project configuration found");
}

function structuralFacts(item, idx, view, subjects) {
  const snapshot = view.snapshot;
  const file = item.file;
  const record = item.record;
  const ids = new Set(subjects);
  let html = "";

  if (item.kind === "repository") {
    html += `<p class="intro">${snapshot.components.length} structural components across ${snapshot.files.length} scanned files.</p>`;
    if (snapshot.coverage) {
      const c = snapshot.coverage;
      if (c.reviewReferences || c.unresolvedInternal || c.unresolvedConfig || c.computedReferences || c.uncertainModuleLoads)
        html += button("Review dependency gaps", "resolution-filter", "search", "subtle-button", "gaps");
      const scanDetails = section("Scan coverage",
        row("Inventoried", c.inventoriedFiles) + row("Parsed JS / TS", c.parsedFiles) +
        (c.inventoryCandidates !== undefined ? row("Eligible inventory / retained", `${c.inventoryCandidates} / ${c.inventoriedFiles}`) : "") +
        (c.omittedByInventoryLimit ? row("Omitted by inventory limit", c.omittedByInventoryLimit) : "") +
        row("Outside parsing scope", c.excludedFiles) + row("Unsupported formats", c.unsupportedFiles) +
        row("Skipped by limits / errors", `${c.skippedByLimit} / ${c.skippedByError}`) +
        row("Resolved / unresolved internal references", `${c.resolvedInternal} / ${c.unresolvedInternal}`) +
        (c.stylesheetReferences ? row("Of the resolved references, stylesheet imports", c.stylesheetReferences) : "") +
        row("Of these, workspace imports", c.unresolvedWorkspace) +
        row("References to absent workspace packages", c.missingWorkspaceDeclarations ?? 0) +
        row("Unresolved without compiler context", c.unresolvedConfig ?? 0) +
        row("External references", c.externalReferences) +
        row("Computed references", c.computedReferences) +
        (c.eligibleAnalyzedBytes !== undefined ? row("Eligible source size", `${(c.eligibleAnalyzedBytes / 1048576).toFixed(1)} MiB`) : "") +
        (c.additionalBudgetBytes ? row("Additional parse budget suggested", `${Math.ceil(c.additionalBudgetBytes / 1048576)} MiB`) : "") +
        (c.budgetSkippedAreas?.length ? row("Areas skipped by budget", c.budgetSkippedAreas.join(", ")) : "") +
        row("Resolution coverage", resolutionSummary(snapshot)) +
        row("Inventory file limit", snapshot.scanSettings?.maxFiles ?? MAX_FILES) +
        row("Parsing budget", `${snapshot.scanSettings?.budgetMiB ?? 30} MiB`) +
        row("Parsing scope", (snapshot.scanSettings?.scope ?? ["**"]).join(", ")));
      html += `<details class="technical-details"><summary>Technical scan details · ${esc(resolutionSummary(snapshot))}</summary>${scanDetails}`;
    }
    const snapshotDetails = section(
      "Snapshot",
      row("Fingerprint", revision(snapshot.revision)) +
        (view.workspace ? row("Local analysis workspace", view.workspace) : "") +
        (snapshot.compiler ? row("Scanner TypeScript", snapshot.compiler.scannerVersion) +
          row("Subject TypeScript declaration", snapshot.compiler.subjectDeclaration ?? "Undeclared at repository root") : "") +
        row(
          "Scanned",
          new Date(snapshot.scannedAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        ) +
        row(
          "Language family",
          snapshot.languageFamily ?? "JavaScript / TypeScript",
        ),
    );
    const sourceDetails = section(
      "Source directory",
      `<div class="path-box">${icon("folder-open", 15)}<code>${esc(snapshot.root)}</code></div>`,
    );
    html += snapshot.coverage ? `${snapshotDetails}${sourceDetails}</details>` : snapshotDetails + sourceDetails;
  }

  if (item.kind === "group") {
    if (item.record.supportingFileIds?.length)
      html += section("Shared support · outside membership", item.record.supportingFileIds
        .map(id => itemLink(idx.get("file",id),idx.files.get(id)?.path ?? id)).join(""));
    html += `<p class="intro">Semantic feature containing ${ids.size} ${ids.size === 1 ? "file" : "files"} selected by the coding agent.</p>`;
    html += button(
      "Explore feature",
      "drill",
      "folder-tree",
      "button full",
      item.id,
      item.kind,
    );
    html += section(
      "Members",
      [...ids]
        .map((id) =>
          itemLink(idx.get("file", id), idx.files.get(id)?.path ?? id),
        )
        .join("") || "<p>No current files.</p>",
    );
    html += dependencyContext(snapshot.edges, ids, idx);
  }

  if (["component", "package", "directory"].includes(item.kind)) {
    html += `<p class="intro">Structural module containing ${ids.size} ${ids.size === 1 ? "file" : "files"}.</p>`;
    html += button(
      "Explore files",
      "drill",
      "folder-open",
      "button full",
      item.id,
      item.kind,
    );
    html += section(
      "Structure",
      row(
        "Parsed source files",
        snapshot.files.filter(
          (candidate) => ids.has(candidate.id) &&
            (candidate.analysisStatus ? ["parsed", "partial"].includes(candidate.analysisStatus) : candidate.supported && candidate.analysisComplete),
        ).length,
      ),
    );
    html += dependencyContext(snapshot.edges, ids, idx);
    if (item.kind === "package") html += declaredPackages(record, snapshot, ids);
    const configs = (snapshot.warnings ?? []).filter(warning =>
      ["config-error", "config-extends-skipped", "config-reference-skipped"].includes(warning.code) &&
      ids.has(`file:${encodeURIComponent(warning.path)}`));
    if (configs.length) {
      html += section("Compiler configuration needs investigation", configs.map(warning =>
        `<p>${esc(warning.message)}</p>` + sourceButton({ fileId: `file:${encodeURIComponent(warning.path)}` }, idx, warning.path)
      ).join("") + "<p>Some dependency targets may be unknown. Review the cited configuration with your coding agent.</p>");
    }
    if (item.kind === "package" && record.publicExports?.length) {
      const exports = record.publicExports.map((entry) => row(
        entry.key, entry.targets.map(({ target, conditions }) =>
          conditions.length ? `${target} (${conditions.join(" → ")})` : target).join(" · ") || "Unavailable"
      ));
      html += `<details><summary>${exports.length} declared public exports</summary>${exports.join("")}</details>`;
    }
  }

  if (item.kind === "file") {
    html += `<div class="path-box"><code>${esc(file.path)}</code></div>`;
    html += section(
      "File structure",
      row("Analysis", file.analysisStatus === "css-imports-only" ? "Partial CSS analysis · quoted relative @import paths only" :
        file.analysisStatus === "css-imports-limited" ? "CSS imports limited by scope, budget or source access" :
        file.analysisStatus ? words(file.analysisStatus) : file.supported ? "Parsed source" : "Inventory only") +
        row("Source evidence access", file.readable === false ? "Unavailable (format, size, or credential safety restriction)" : "Available") +
        (file.configContext?.path ? row("Compiler project", file.configContext.path) : "") +
        (file.configContext?.status === "missing" ? projectGap(file.configContext) :
          file.configContext?.complete === false ? row("Compiler context", "Incomplete · see scanner notices") : "") +
        row("Declarations", file.symbols.length) +
        row("Exports", file.exports.length),
    );
    if (file.symbols.length)
      html += button(
        "Explore declarations",
        "drill",
        "braces",
        "button full",
        item.id,
        item.kind,
      );
    if (file.exports.length)
      html += section(
        "Exports",
        `<div class="chips">${file.exports.map((exp) => badge(exp.name ?? exp, "blue")).join("")}</div>`,
      );
    html += section(
      "Source",
      sourceButton(
        { fileId: file.id, startLine: 1, endLine: 80 },
        idx,
        `Open ${item.title}`,
      ),
    );
    if (/\.ya?ml$/i.test(file.path))
      html += button(
        "Use YAML as a rule",
        "import-rule",
        "file-input",
        "button full",
        file.id,
      );
  }

  if (item.kind === "symbol") {
    const documented = Boolean(record.documentation);
    html += button("Explore declaration relationships", "drill", "focus", "button full", item.id, item.kind);
    html += documented
      ? `<p class="intro">${esc(record.documentation)}</p>${badge("Documented declaration", "teal")}`
      : badge("No documented responsibility", "slate");
    html += section(
      "Declaration",
      `<pre class="signature">${esc(record.signature)}</pre>` +
        row("Technical name", record.qualifiedName || record.name) +
        row("Declaration kind", words(record.kind)) +
        row("Location", `${file.path}:${record.startLine}${record.endLine !== record.startLine ? `–${record.endLine}` : ""}`),
    );
    if (record.overloads?.length) {
      html += section(
        `Overload signatures · ${record.overloads.length}${record.overloadCount > record.overloads.length ? ` of ${record.overloadCount}` : ""}`,
        record.overloads.map((overload) =>
          `<div class="overload-signature"><pre class="signature">${esc(overload.signature)}</pre><small>Declared at line ${esc(overload.line)}</small></div>`
        ).join("") + (record.overloadsTruncated ? "<p>More overloads are available through the agent query.</p>" : ""),
      );
    }
    html += section(
      "Declared inputs",
      record.parameters?.length
        ? record.parameters
            .map((parameter) =>
              row(parameter.name, parameter.type || "Type undeclared"),
            )
            .join("")
        : "<p>No declared parameters.</p>",
    );
    html += section(
      "Declared output",
      `<p>${esc(record.returnType || (record.declaredCallableType ? "Return type unresolved from the callable annotation." : "Return type undeclared."))}</p>` +
        (record.declaredCallableType ? row("Callable annotation", record.declaredCallableType) : ""),
    );
    html += section(
      "Source",
      sourceButton(
        {
          fileId: file.id,
          startLine: record.startLine,
          endLine: record.endLine,
        },
        idx,
      ),
    );
  }

  if (item.kind === "edge") {
    const target = idx.get("file", record.targetId);
    const source = idx.get("file", record.sourceId);
    const nodeEntry = isNodeEntry(record.kind);
    const loadSummary = record.kind === "process"
      ? "This file can launch the target module as a child process at runtime."
      : record.kind === "worker"
        ? "This file can launch the target module in a worker at runtime."
        : record.moduleLoadReason === "css-import"
      ? "The stylesheet contains a quoted relative @import. Cthru checks only its exact path. Conditions, loading and CSS transformations remain unverified."
      : record.resolutionKind === "stylesheet"
      ? "The configured project points to this stylesheet. Only the asset path was checked. CSS transformations, classes and build output remain unverified."
      : record.moduleLoad === "runtime"
      ? `This file can load the target module at runtime.`
      : record.moduleLoad === "erased"
        ? "This source reference is erased from emitted JavaScript and does not load the target module at runtime."
        : record.moduleLoad === "uncertain"
          ? "The source reference is known, but the available compiler settings do not establish whether emitted JavaScript loads the target module."
          : record.typeOnly
            ? "The source module references types from this target."
            : `The source module references this target through ${esc(edgeLabel(record))} syntax.`;
    const names = dependencyBindingNames(record);
    if (source && target && names.length && !record.typeOnly && record.kind === "import")
      html += `<p class="intro"><strong>${esc(source.title)} imports ${esc(names.join(", "))} from ${esc(target.title)}.</strong></p>`;
    const proofLimit = nodeEntry
      ? "This entry reference does not establish completion, timing or communication with the launched code."
      : "An import alone does not establish a call.";
    html += `<details open><summary>What does this prove?</summary><p>${loadSummary} ${proofLimit}</p></details>`;
    html += `<p class="intro"><strong>${esc(dependencyRoute(record, {
      source: source?.file?.path,
      target: target?.file?.path,
    }))}</strong><br>${esc(dependencyDetail(record))}</p>`;
    html += section(
      "Extracted dependency",
      row("Kind", edgeLabel(record)) +
        row("Module load", moduleLoadLabel(record)) +
        (record.moduleLoadReason ? row("Load evidence", words(record.moduleLoadReason)) : "") +
        (record.resolutionMode === "require" ? row("CommonJS resolution base", record.resolutionBase || "Unverified") : "") +
        (record.moduleLoadReason === "dynamic-import-url" ? row("URL base", "This module’s import.meta.url") : "") +
        row("Resolution", record.resolution) +
        (record.externalKind ? row("External classification", words(record.externalKind)) : "") +
        (record.resolutionKind ? row("Resolution method", words(record.resolutionKind)) : "") +
        (record.reason ? row("Limitation", words(record.reason)) : "") +
        (record.resolutionKind === "missing-config" || record.configurationContextIncomplete ? projectGap(record.configContext) : "") +
        (record.resolutionKind === "config-incomplete" ? row("Compiler project", record.configContext?.path || "Unknown") +
          list((snapshot.warnings ?? []).filter(w => w.path === record.configContext?.path && w.code?.startsWith("config-"))
            .map(w => w.message), "Check the owning project and inherited compiler settings.") : "") +
        `<p>From ${itemLink(idx.get("file", record.sourceId), file?.path)}</p><p>To ${target ? itemLink(target, target.file.path) : esc(record.specifier)}</p>`,
    );
    const association = record.association;
    const stylesheet = association?.stylesheet ?? association;
    if (stylesheet?.kind === "vite-css") {
      html += section("Stylesheet evidence", row("Vite declaration", stylesheet.manifestPath + " · " + stylesheet.viteVersion) +
        row("vite/client and Bundler resolution", stylesheet.configPath));
    }
    if (association?.kind === "next-css") {
      html += section("Stylesheet evidence", row("Next.js declaration", association.manifestPath + " · " + association.nextVersion) +
        row("Next plugin and Bundler resolution", association.configPath));
    }
    if (association?.kind === "extension-candidates") {
      const message = record.reason === "node-esm-extension-required"
        ? "This Node ESM import requires an explicit extension. Check the emitted filename and the test runner."
        : "The configured resolver did not select these paths. Check the required extension and module format.";
      html += section("Possible files · unresolved", "<p>" + message + "</p>" + list(association.candidatePaths));
    }
    if (stylesheet?.kind === "unsupported-asset") {
      html += section("Asset found · loader unverified", row("File", stylesheet.sourcePath) +
        "<p>Check the build configuration before relying on this import.</p>");
    }
    if (association?.kind === "case-mismatch") {
      html += section("Check the spelling of this import", "<p>Path capitalization must match on case-sensitive filesystems. The inventory contains these possible matches.</p>" +
        list(association.candidatePaths));
    }
    const context = record.conditionContext;
    if (context) {
      html += section("Importing environment",
        row("Resolution mode", context.moduleResolution) +
        row("Module format", context.moduleFormat) +
        row("Format evidence", context.moduleFormatSource) +
        row("Effective reference mode", context.referenceMode) +
        (context.selectionCertain === false ? row("Export selection", "Undetermined") : "") +
        (context.uncertaintyReason ? row("Uncertainty", words(context.uncertaintyReason)) : ""));
    }
    if (association?.publicSubpath || association?.kind === "rootDir-outDir") {
      const inferred = association.kind === "rootDir-outDir";
      html += section(inferred ? "Source inferred from declared build settings" : "Package declaration",
        (association.publicSubpath ? row("Public export", association.publicSubpath) : "") +
        (association.exportTarget ? row("Declared target", association.exportTarget) :
          record.reason === "subpath-blocked" ? row("Declared target", "Blocked") :
          association.outputPath ? row("Referenced output", association.outputPath) : "") +
        (association.activeConditions?.length ? row("Active conditions", association.activeConditions.join(", ")) : "") +
        (association.exportConditions?.length ? row("Selected branch", association.exportConditions.join(" → ")) : "") +
        (inferred ? row("Compiler project", association.configPath) +
          row("Source / output roots", `${association.rootDir} → ${association.outDir}`) +
          row("Associated source", association.sourcePath) : ""));
    }
    if (association?.kind === "package-import") {
      html += section("Package imports",
        row("Package manifest", association.manifestPath) +
        row("Import key", association.importKey || "No matching entry") +
        (association.importTarget ? row("Declared target", association.importTarget) : "") +
        (association.importConditions?.length ? row("Selected branch", association.importConditions.join(" → ")) : ""));
    }
    if (association?.moduleSuffixes) {
      html += section("Platform resolution",
        row("Compiler project", association.moduleSuffixConfigPath ?? association.configPath) +
        row("Suffix order", association.moduleSuffixes.map(suffix => suffix || "(no suffix)").join(" → ")) +
        row("Selected suffix", association.moduleSuffix || "(no suffix)"));
    }
    for (const candidate of record.dependencyDeclarationCandidates ?? []) {
      const locked = candidate.lockfileDeclaration;
      html += section("Workspace declaration",
        row("Manifest", candidate.manifestPath) +
        row("Declared package", candidate.packageName + ' · ' + candidate.field + ' · ' + candidate.specifier) +
        (locked ? row("Lock evidence", locked.path + ' · ' + locked.importerPath + ' · ' + (locked.version || locked.specifier)) : '') +
        '<p>The importing compiler project is unconfirmed. Check test configuration and any aliases.</p>');
    }
    if (record.externalKind)
      html += "<p>This classification describes manifest evidence only; it does not establish installation or runtime availability.</p>";
    if (nodeEntry) {
      html += "<p>This launch adds dependency context only. It does not expand the selected files or their rule scope.</p>";
    } else {
      html += section(
        "Imported interface",
        list(
          record.bindings?.length
            ? record.bindings.map(dependencyBindingLabel)
            : dependencyBindingNames(record),
          "No named bindings on this reference.",
        ),
      );
      html +=
        "<p>An import establishes a source dependency. It does not establish a function call.</p>";
    }
    html += section(
      "Source",
      sourceButton(
        { fileId: file.id, startLine: record.line, endLine: record.line + 5 },
        idx,
      ),
    );
  }

  if (item.kind === "connection") {
    if (record.origin === "agent") return html;
    const source = lookupItem(idx, record.source);
    const target = lookupItem(idx, record.target);
    const memberItems = (record.members ?? [])
      .map(memberId => idx.get("edge", memberId) ?? idx.get("relationship", memberId))
      .filter(Boolean);
    const memberRecords = memberItems.map(member => member.record);
    const sourceName = source?.title ?? record.source;
    const targetName = target?.title ?? record.target;
    html += `<p class="intro"><strong>${esc(sourceName)} ${esc(dependencyVerb(memberRecords[0] ?? record))} ${esc(targetName)}</strong><br>${esc(dependencyBundleLabel(memberRecords, record))}</p>`;
    html += `<div class="contract-route">${source ? itemLink(source) : `<code>${esc(record.source)}</code>`}${icon("arrow-right", 14)}${target ? itemLink(target) : `<code>${esc(record.target)}</code>`}</div>`;
    const members = memberItems.slice(0, 20)
      .map((edge) => {
        if (edge.kind === "relationship") return itemLink(edge,
          `${dependencyTypeLabel(edge.record)} · ${dependencyOperation(edge.record)}`);
        const targetFile = idx.files.get(edge.record.targetId);
        const route = dependencyRoute(edge.record, {
          source: edge.file?.path,
          target: targetFile?.path,
        });
        return itemLink(edge, `${route} · ${dependencyDetail(edge.record)}`);
      })
      .join("");
    html += section(
      "Underlying references",
      (members || "<p>No individual references are available.</p>") +
        (memberItems.length > 20 ? `<p>Showing 20 of ${memberItems.length}. Use the searchable dependency comparison above to reach every operation.</p>` : ''),
    );
    html += `<details class="technical-details"><summary>Technical dependency details</summary>${section(
      "Extracted status",
      row("Relationship", words(record.type)) +
        row("References", record.count) +
        (record.operation ? row("Operation", record.operation) : "") +
        (record.basis ? row("Basis", words(record.basis)) : "") +
        (record.stale ? row("Currency", "Needs refresh") : ""),
    )}</details>`;
  }

  if (item.kind === "external" || item.kind === "unresolved") {
    html += `<p class="intro">${item.kind === "unresolved" ? "This reference could not be resolved against the current snapshot." : "This dependency resolves outside the scanned repository."}</p>`;
    html += section(
      "Reference",
      row(item.kind === "external" ? "Dependency" : "Specifier", item.title) + row("State", words(item.kind)),
    );
    const references = record.references?.length ? record.references : [record];
    const nodeEntries = references.some(reference => isNodeEntry(reference.kind));
    const classifications = [...new Set(references.map(ref=>ref.externalKind).filter(Boolean))];
    if (classifications.length) html += row("Package evidence", classifications.map(words).join(" · "));
    const sources = references.map(reference => {
      const source = idx.get("file", reference.sourceId);
      if (!source) return "";
      return `<p>${itemLink(source, source.file.path)}<small>${esc(dependencyDetail(reference, {includeSpecifier: true}))}</small></p>` +
        sourceButton({ fileId: reference.sourceId, startLine: reference.line, endLine: reference.line }, idx);
    }).join("");
    if (sources) html += section("Source dependency references", sources);
    html += nodeEntries
      ? `<p>Launch targets are dependency context only. They do not expand the selected files or their rule scope.</p>`
      : `<p>External and unresolved targets are dependency context, not additional rule subjects.</p>`;
  }

  return html;
}

function relevantAgentRecords(view, item, fileIds, idx) {
  const analysis = view.agentAnalysis ?? {};
  const ids = new Set(fileIds);
  const role = (analysis.roles ?? []).find(
    (candidate) => candidate.nodeId === item.id,
  );
  const relevant = record => recordRelevantToSelection(record, item, ids, idx.filesForNode);
  const groups = (analysis.groups ?? []).filter(relevant);
  const relationships = (analysis.relationships ?? []).filter(relevant);
  return { role, groups, relationships };
}

function applicableRules(view, fileIds) {
  const ids = new Set(fileIds);
  return (view.rules ?? []).flatMap((info) => {
    const matches = info.evaluation.scope.filter((entry) =>
      ids.has(entry.fileId),
    );
    if (!matches.length) return [];
    const included = matches.filter(
      (entry) => entry.status === "applies",
    ).length;
    const assessments = (view.agentAnalysis?.assessments ?? []).filter(
      (assessment) =>
        assessment.ruleId === info.rule.id &&
        assessment.fileIds?.some((fileId) => ids.has(fileId)),
    );
    return [
      {
        info,
        matches,
        included,
        excluded: matches.length - included,
        assessments,
      },
    ];
  });
}

function ruleContent(view, fileIds, idx) {
  const rules = applicableRules(view, fileIds);
  if (!rules.length) return "<p>No saved rule covers this selection.</p>";
  return rules
    .map(({ info, matches, included, excluded, assessments }) => {
      const reasons = [...new Set(matches.map((match) => match.reason))].join(
        " ",
      );
      const agent = assessments
        .map(
          (assessment) =>
            `<div class="agent-assessment ${assessment.stale ? "stale" : ""}">${badge("Agent assessment", "violet")}${assessment.stale ? badge("Needs refresh", "amber") : ""}<strong>${esc(assessmentText(assessment.assessment))}</strong><p>${esc(assessment.reasoning)}</p>${assessment.uncertainty ? `<p>Uncertainty: ${esc(assessment.uncertainty)}</p>` : ""}${evidenceList(assessment.evidence, idx)}</div>`,
        )
        .join("");
      return `<div class="rule-ref">${button(info.rule.title, "rule", "notebook-tabs", "text-link", info.rule.id)}<small>${included} included · ${excluded} excluded</small><small>${esc(reasons)}</small>${agent}</div>`;
    })
    .join("");
}

/** Render extracted facts and source-backed coding-agent interpretation without requiring a provider key. */
export function inspector(view, item, idx, comparisonPlan = null) {
  const { subjectFileIds: fileIds } = selectionFiles(item, idx.filesForNode, view.snapshot, view.agentAnalysis);
  const links = selectionEvidence(view, item, idx, fileIds);
  const { role, groups, relationships } = relevantAgentRecords(
    view,
    item,
    fileIds,
    idx,
  );
  const facts = structuralFacts(item, idx, view, fileIds);
  const contracts = renderContracts(view, item, idx, fileIds);
  const relatedOperations = relatedInvestigatedOperations(view, item, idx);
  const comparison = dependencyComparison(item, idx, comparisonPlan);
  const primaryAnalysis = item.kind === "relationship"
      ? agentRelationship(item.record, idx)
      : item.kind === "connection" && item.record.origin === "agent"
        ? agentConnection(item.record, idx)
        : role
          ? agentRole(role, idx, item)
          : item.kind === "symbol"
            ? unexplainedSymbol(item, contracts.hasContracts)
          : ["edge", "connection"].includes(item.kind)
            ? unexplainedConnection(item)
            : unexplainedResponsibility(item);
  const groupContent = groups
    .filter((group) => group.id !== item.id)
    .map((group) => itemLink(idx.get("group", group.id), group.title))
    .join("");
  const relationshipContent = relationships
    .filter((relationship) => relationship.id !== item.id && relationship.type === "import")
    .map(
      (relationship) =>
        `<button type="button" class="relationship-link" ${action("select", relationship.id, "relationship")}>${badge(words(relationship.type), "blue")}<span>${esc(relationship.operation || relationship.description)}</span>${relationship.stale ? badge("Stale", "amber") : ""}</button>`,
    )
    .join("");
  const unexplainedDeclaration = item.kind === "symbol" && !role;
  const structureFirst = item.kind === "edge" ||
    (item.kind === "connection" && item.record.origin !== "agent");
  const mainContent = unexplainedDeclaration
    ? `<div class="fact-label"><span></span> Known declaration</div>${facts}${primaryAnalysis}${contracts.hasContracts ? contracts.html : ""}`
    : structureFirst
    ? `<div class="fact-label"><span></span> Dependency evidence</div>${comparison}${facts}${relatedOperations}${primaryAnalysis}${contracts.html}`
    : `${primaryAnalysis}${comparison}${contracts.hasContracts ? contracts.html : ""}` +
      `<div class="fact-label"><span></span> Extracted structure</div>${facts || `<p>${item.kind === "relationship" ? "This submitted relationship remains separate from extracted import facts." : "No extracted structural detail is available for this item."}</p>`}` +
      (contracts.hasContracts ? "" : contracts.html);

  return `<aside class="inspector panel"><header class="panel-head"><span>${icon("panel-right")} Inspector</span></header>
    <div class="inspector-body">
      <div class="inspect-kind"><b class="tile ${item.color}">${icon(item.icon, 20)}</b><span>${esc(item.kind)}</span></div>
      <h2 tabindex="-1">${esc(item.kind === "symbol" ? words(item.title.split(".").at(-1)) : selectionTitle(item, idx))}</h2>
      ${mainContent}
      ${item.kind === "group" ? section("Feature boundary evidence", evidenceList(item.record.evidence, idx)) : ""}
      ${renderPotetoSummary(potetoRows(view, item, idx, fileIds, links), item, true, links)}
      ${groupContent ? section(item.kind === "symbol" ? "Semantic feature membership (via file)" : "Semantic feature membership", groupContent) : ""}
      ${relationshipContent && item.kind !== "connection" ? section("Investigated dependencies", `<p>An interpreted import remains a dependency claim. It does not establish a runtime contract.</p>${relationshipContent}`, "related-contracts") : ""}
      ${section(item.kind === "symbol" ? "Applicable rules (via containing file)" : "Applicable rules", ruleContent(view, fileIds, idx))}
    </div>
  </aside>`;
}
