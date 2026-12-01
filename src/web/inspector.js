import {
  esc,
  icon,
  action,
  button,
  badge,
  words,
  revision,
  edgeLabel,
  itemLink,
  memberIds,
} from "./items.js";
import "./inspector.css";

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
  const start = Number(ref.startLine) || 1;
  const end = Number(ref.endLine) || start;
  return `<button class="source-link" ${action("source", ref.fileId)} data-line="${start}" data-end="${end}">${icon("code-xml", 14)}${esc(label ?? `${file?.path ?? ref.fileId}:${start}`)}${icon("arrow-up-right", 13)}</button>`;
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
  if (!id) return null;
  for (const kind of [
    "repository",
    "group",
    "package",
    "component",
    "file",
    "symbol",
    "relationship",
    "edge",
  ]) {
    const item = idx.get(kind, id);
    if (item) return item;
  }
  return null;
}

function lookupNodeFiles(nodeId, snapshot, analysis = {}) {
  const file = snapshot.files.find((candidate) => candidate.id === nodeId);
  if (file) return [file.id];
  const component = snapshot.components.find(
    (candidate) => candidate.id === nodeId,
  );
  if (component) return component.fileIds;
  const pkg = snapshot.packages?.find((candidate) => candidate.id === nodeId);
  if (pkg) return pkg.fileIds;
  const group = analysis.groups?.find((candidate) => candidate.id === nodeId);
  if (group) return group.fileIds;
  for (const candidate of snapshot.files) {
    if (candidate.symbols.some((symbol) => symbol.id === nodeId))
      return [candidate.id];
  }
  return [];
}

function selectionFiles(item, view) {
  const snapshot = view.snapshot;
  if (["group", "component", "package"].includes(item.kind))
    return item.record.fileIds ?? [];
  if (item.kind === "relationship") {
    return [
      ...new Set([
        ...lookupNodeFiles(item.record.sourceId, snapshot, view.agentAnalysis),
        ...lookupNodeFiles(item.record.targetId, snapshot, view.agentAnalysis),
      ]),
    ];
  }
  if (item.kind === "connection") {
    const endpointIds = [item.record.source, item.record.target].flatMap((id) =>
      lookupNodeFiles(id, snapshot, view.agentAnalysis),
    );
    const ids = (item.record.members ?? []).flatMap((memberId) => {
      const edge = snapshot.edges.find(
        (candidate) => candidate.id === memberId,
      );
      if (edge) return [edge.sourceId, edge.targetId].filter(Boolean);
      const relationship = view.agentAnalysis?.relationships?.find(
        (candidate) => candidate.id === memberId,
      );
      return relationship
        ? [relationship.sourceId, relationship.targetId].flatMap((id) =>
            lookupNodeFiles(id, snapshot, view.agentAnalysis),
          )
        : [];
    });
    return [...new Set([...endpointIds, ...ids])];
  }
  return memberIds(item, snapshot);
}

function contractDetails(record, idx) {
  const fields = [
    ["Inputs", record.inputs],
    ["Outputs", record.outputs],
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

function agentRole(role, idx) {
  return `<section class="agent-role ${role.stale ? "stale" : ""}">
    <div class="row spread"><span class="fact-label agent"><span></span> Agent interpretation</span><span>${badge(words(role.basis), basisTone(role.basis))}${role.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div>
    <h3>${esc(role.title)}</h3><p class="role-responsibility">${esc(role.responsibility)}</p>
    ${contractDetails(role, idx)}
    ${role.dependencies?.length ? section("Relevant dependencies", linkedNodeList(role.dependencies, idx)) : ""}
    ${role.consumers?.length ? section("Known consumers", linkedNodeList(role.consumers, idx)) : ""}
  </section>`;
}

function agentGroup(group, idx) {
  return `<section class="agent-role ${group.stale ? "stale" : ""}">
    <div class="row spread"><span class="fact-label agent"><span></span> Agent-defined feature</span>${group.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</div>
    <h3>${esc(group.title)}</h3><p class="role-responsibility">This semantic boundary groups ${group.fileIds.length} source ${group.fileIds.length === 1 ? "file" : "files"} without replacing the extracted structure.</p>
    ${section("Supporting source", evidenceList(group.evidence, idx))}
  </section>`;
}

function agentRelationship(record, idx) {
  const source = lookupItem(idx, record.sourceId);
  const target = lookupItem(idx, record.targetId);
  return `<div class="agent-contract ${record.stale ? "stale" : ""}">
    <div class="row spread"><span>${badge(words(record.type), "blue")}${record.operation ? badge(record.operation, "slate") : ""}</span><span>${badge(words(record.basis), basisTone(record.basis))}${record.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div>
    <h3>${esc(record.description || record.operation || "Investigated relationship")}</h3>
    <div class="contract-route">${source ? itemLink(source) : `<code>${esc(record.sourceId)}</code>`}${icon("arrow-right", 14)}${target ? itemLink(target) : `<code>${esc(record.targetId)}</code>`}</div>
    ${contractDetails(record, idx)}
  </div>`;
}

function agentConnection(record, idx) {
  const source = lookupItem(idx, record.source);
  const target = lookupItem(idx, record.target);
  const members = (record.members ?? [])
    .map((id) => idx.get("relationship", id))
    .filter(Boolean);
  return `<section class="agent-role ${record.stale ? "stale" : ""}">
    <div class="row spread"><span class="fact-label agent"><span></span> Agent relationship aggregate</span><span>${badge(words(record.basis), basisTone(record.basis))}${record.stale ? badge("Needs refresh", "amber") : badge("Current", "teal")}</span></div>
    <h3>${esc(record.operation || words(record.type))}</h3>
    <div class="contract-route">${source ? itemLink(source) : `<code>${esc(record.source)}</code>`}${icon("arrow-right", 14)}${target ? itemLink(target) : `<code>${esc(record.target)}</code>`}</div>
    ${row("Submitted contracts", record.count)}
    ${members.length ? section("Underlying contracts", members.map((member) => itemLink(member, member.record.operation || member.record.description)).join("")) : ""}
  </section>`;
}

function structuralFacts(item, idx, view) {
  const snapshot = view.snapshot;
  const file = item.file;
  const record = item.record;
  const ids = new Set(selectionFiles(item, view));
  const incoming = snapshot.edges.filter((edge) => ids.has(edge.targetId));
  const outgoing = snapshot.edges.filter((edge) => ids.has(edge.sourceId));
  let html = "";

  if (item.kind === "repository") {
    html += `<p class="intro">${snapshot.components.length} structural components across ${snapshot.files.length} scanned files.</p>`;
    html += section(
      "Snapshot",
      row("Fingerprint", revision(snapshot.revision)) +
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
    html += section(
      "Source directory",
      `<div class="path-box">${icon("folder-open", 15)}<code>${esc(snapshot.root)}</code></div>`,
    );
  }

  if (item.kind === "group") {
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
    html += section(
      "Structural context",
      row("Imports from feature", outgoing.length) +
        row("Imports into feature", incoming.length),
    );
  }

  if (item.kind === "component" || item.kind === "package") {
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
          (candidate) => candidate.supported && ids.has(candidate.id),
        ).length,
      ) +
        row("Imports from here", outgoing.length) +
        row("Imports into here", incoming.length),
    );
  }

  if (item.kind === "file") {
    html += `<div class="path-box"><code>${esc(file.path)}</code></div>`;
    html += section(
      "File structure",
      row("Analysis", file.supported ? "Parsed source" : "Inventory only") +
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
    html += documented
      ? `<p class="intro">${esc(record.documentation)}</p>${badge("Documented declaration", "teal")}`
      : badge("No documented responsibility", "slate");
    html += section(
      "Declaration",
      `<pre class="signature">${esc(record.signature)}</pre>` +
        row("Technical name", record.qualifiedName || record.name),
    );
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
      `<p>${esc(record.returnType || "Return type undeclared.")}</p>`,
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
    html += `<p class="intro">${record.typeOnly ? "The source module references types from this target." : `The source module references this target through ${esc(edgeLabel(record))} syntax.`}</p>`;
    html += section(
      "Extracted dependency",
      row("Kind", edgeLabel(record)) +
        row("Resolution", record.resolution) +
        `<p>From ${itemLink(idx.get("file", record.sourceId), file?.path)}</p><p>To ${target ? itemLink(target, target.file.path) : esc(record.specifier)}</p>`,
    );
    html += section(
      "Imported interface",
      list(
        record.bindings?.map((binding) =>
          typeof binding === "string"
            ? binding
            : `${binding.imported || binding.name || binding.local || binding.exported || "binding"}${binding.typeOnly ? " (type)" : ""}`,
        ),
        "No named bindings on this reference.",
      ),
    );
    html +=
      "<p>An import establishes a source dependency. It does not establish a function call.</p>";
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
    const originLabel =
      record.origin === "agent"
        ? record.count === 1
          ? "investigated relationship"
          : "investigated relationships"
        : record.count === 1
          ? "extracted reference"
          : "extracted references";
    html += `<p class="intro">${record.count} ${originLabel} aggregated at this architectural level.</p>`;
    html += `<div class="contract-route">${source ? itemLink(source) : `<code>${esc(record.source)}</code>`}${icon("arrow-right", 14)}${target ? itemLink(target) : `<code>${esc(record.target)}</code>`}</div>`;
    html += section(
      "Directed dependency",
      row("Relationship", words(record.type)) +
        row(
          "Evidence kind",
          record.origin === "agent"
            ? "Agent interpretation"
            : "Extracted source",
        ) +
        row("References", record.count) +
        (record.operation ? row("Operation", record.operation) : "") +
        (record.basis ? row("Basis", words(record.basis)) : "") +
        (record.stale ? row("Currency", "Needs refresh") : ""),
    );
    const members = (record.members ?? [])
      .map(
        (memberId) =>
          idx.get("edge", memberId) ?? idx.get("relationship", memberId),
      )
      .filter(Boolean)
      .map((edge) =>
        itemLink(
          edge,
          edge.kind === "relationship"
            ? edge.record.operation || edge.record.description
            : `${edge.file?.path ?? edge.record.sourceId}:${edge.record.line}`,
        ),
      )
      .join("");
    html += section(
      "Underlying references",
      members || "<p>No individual references are available.</p>",
    );
  }

  if (item.kind === "external" || item.kind === "unresolved") {
    html += `<p class="intro">${item.kind === "unresolved" ? "This reference could not be resolved against the current snapshot." : "This dependency resolves outside the scanned repository."}</p>`;
    html += section(
      "Reference",
      row("Specifier", item.title) + row("State", words(item.kind)),
    );
    const source = idx.get("file", record.sourceId);
    if (source) {
      html += section(
        "Source dependency",
        `<p>Referenced from ${itemLink(source, source.file.path)}.</p>${sourceButton({ fileId: record.sourceId, startLine: record.line, endLine: record.line }, idx)}`,
      );
    }
    html += `<p>External and unresolved targets are dependency context, not additional rule subjects.</p>`;
  }

  return html;
}

function relevantAgentRecords(view, item, fileIds) {
  const analysis = view.agentAnalysis ?? {};
  const ids = new Set(fileIds);
  const role = (analysis.roles ?? []).find(
    (candidate) => candidate.nodeId === item.id,
  );
  const groups = (analysis.groups ?? []).filter(
    (group) =>
      group.id === item.id || group.fileIds?.some((fileId) => ids.has(fileId)),
  );
  const relationships = (analysis.relationships ?? []).filter(
    (relationship) => {
      if (item.kind === "connection")
        return item.record.members?.includes(relationship.id) ?? false;
      if (item.kind === "edge")
        return (
          relationship.sourceId === item.record.sourceId &&
          relationship.targetId === item.record.targetId
        );
      if (
        relationship.id === item.id ||
        relationship.sourceId === item.id ||
        relationship.targetId === item.id
      )
        return true;
      if (item.kind === "symbol") return false;
      const endpoints = [relationship.sourceId, relationship.targetId].flatMap(
        (id) => lookupNodeFiles(id, view.snapshot, view.agentAnalysis),
      );
      return endpoints.some((id) => ids.has(id));
    },
  );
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
export function inspector(view, item, idx) {
  const fileIds = selectionFiles(item, view);
  const { role, groups, relationships } = relevantAgentRecords(
    view,
    item,
    fileIds,
  );
  const facts = structuralFacts(item, idx, view);
  const primaryAnalysis = role
    ? agentRole(role, idx)
    : item.kind === "relationship"
      ? agentRelationship(item.record, idx)
      : item.kind === "connection" && item.record.origin === "agent"
        ? agentConnection(item.record, idx)
        : item.kind === "group"
          ? agentGroup(item.record, idx)
          : "";
  const groupContent = groups
    .filter((group) => group.id !== item.id)
    .map((group) => itemLink(idx.get("group", group.id), group.title))
    .join("");
  const relationshipContent = relationships
    .filter((relationship) => relationship.id !== item.id)
    .map(
      (relationship) =>
        `<button class="relationship-link" ${action("select", relationship.id, "relationship")}>${badge(words(relationship.type), "blue")}<span>${esc(relationship.operation || relationship.description)}</span>${relationship.stale ? badge("Stale", "amber") : ""}</button>`,
    )
    .join("");

  return `<aside class="inspector panel"><header class="panel-head"><span>${icon("panel-right")} Inspector</span></header>
    <div class="inspector-body">
      <div class="inspect-kind"><b class="tile ${item.color}">${icon(item.icon, 20)}</b><span>${esc(item.kind)}</span></div>
      <h2>${esc(item.kind === "symbol" ? words(item.title.split(".").at(-1)) : item.title)}</h2>
      ${primaryAnalysis || `<div class="agent-empty"><span>${icon("bot", 15)} ${item.kind === "connection" || item.kind === "edge" ? "No submitted connection contract" : "No current agent role"}</span><p>Ask your coding agent to investigate this selection and submit source-backed analysis.</p>${button("Prepare agent request", "agent-request", "copy", "subtle-button", item.id, item.kind)}</div>`}
      <div class="fact-label"><span></span> Extracted structure</div>${facts || `<p>${item.kind === "relationship" ? "This submitted relationship remains separate from extracted import facts." : "No extracted structural detail is available for this item."}</p>`}
      ${groupContent ? section(item.kind === "symbol" ? "Semantic feature membership (via file)" : "Semantic feature membership", groupContent) : ""}
      ${relationshipContent ? section("Investigated connections", relationshipContent, "related-contracts") : ""}
      ${section(item.kind === "symbol" ? "Applicable rules (via containing file)" : "Applicable rules", ruleContent(view, fileIds, idx))}
    </div>
  </aside>`;
}
