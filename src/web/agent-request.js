/** @typedef {{workspaceBase?: string, cliPort?: number, cliPath?: string, stateRevision?: string}} AgentViewer */
/** @typedef {{members?: readonly string[], origin?: string, type?: string, source?: string, target?: string, sourceId?: string}} AgentSelectionRecord */
/** @typedef {{id?: string, kind?: string, title?: string, record?: AgentSelectionRecord}} AgentSelection */
/** @typedef {{root: string, name: string, revision?: string}} AgentSnapshot */

/** @param {string} root */
export const isWindowsRepository = root => /^[A-Za-z]:|^\\\\/.test(root);

/** @param {unknown} value @param {boolean} windows */
export function shellLiteral(value, windows) {
  return "'" + String(value).replaceAll("'", windows ? "''" : "'\\''") + "'";
}

/** @param {unknown} value @param {boolean} windows */
function quoted(value, windows) {
  const text = String(value);
  if (/^[\w.:/%@+~-]+$/.test(text)) return JSON.stringify(text);
  return shellLiteral(text, windows);
}

/** @param {AgentViewer} viewer @param {boolean} windows */
export function cliCommand(viewer, windows) {
  return typeof viewer.cliPath === 'string' && viewer.cliPath
    ? `node ${shellLiteral(viewer.cliPath, windows)}`
    : 'cthru';
}

/** @param {readonly unknown[] | null | undefined} values */
const uniqueIds = (values) => [
  ...new Set((values ?? []).filter((value) => typeof value === 'string' && value)),
];

/** @param {string} root @param {AgentViewer} [viewer] */
export function agentWorkspaceInstructions(root, viewer = {}) {
  if (!viewer.workspaceBase || !Number.isInteger(viewer.cliPort)) return '';
  const windows = isWindowsRepository(root);
  const settings = { CTHRU_PORT: viewer.cliPort, CTHRU_WORKSPACE: viewer.workspaceBase };
  return ['Use the same viewer on the repository machine.',
    ...(typeof viewer.cliPath === 'string' && viewer.cliPath
      ? [`The commands below invoke this Cthru CLI directly: ${cliCommand(viewer, windows)}.`]
      : []),
    ...Object.entries(settings).map(([key, value]) =>
      `${windows ? '$env:' : 'export '}${key}=${quoted(value, windows)}`),
    '',
  ].join('\n');
}

/**
 * @param {AgentSelection | null | undefined} item
 * @param {(value: unknown) => string} quote
 * @param {string} cli
 */
function aggregateRequest(item, quote, cli) {
  const record = item?.record ?? {};
  const members = uniqueIds(record.members);
  const selected = members.slice(0, 6);
  const collection = record.origin === 'agent' ? 'relationships' : 'edges';
  const commands = selected.map((id) => `${cli} context ${quote(id)}`);
  const sourceId = record.source;
  const targetId = record.target;
  if (members.length > selected.length && sourceId) {
    const queryValue = record.origin === 'agent' ? record.type : null;
    const query = queryValue ? ` --query ${quote(queryValue)}` : '';
    commands.push(
      `${cli} query ${collection} --selection ${quote(sourceId)}${query} --limit 25`
    );
  }
  if (!commands.length) commands.push(`${cli} context ${quote(sourceId || targetId || 'repository')}`);
  const route = sourceId && targetId ? ` from ${quote(sourceId)} to ${quote(targetId)}` : '';
  const overflow =
    members.length > selected.length
      ? ' The query returns additional candidates. Keep records in the same direction and of the same type whose endpoints are the displayed nodes or their members. Continue with --offset when nextOffset is returned.'
      : '';
  return {
    commands,
    detail: `This graph connection aggregates ${members.length} saved ${record.origin === 'agent' ? 'relationship' : 'edge'} ${members.length === 1 ? 'record' : 'records'}${route}.${overflow}`,
  };
}

/**
 * @param {AgentSelection | null | undefined} item
 * @param {AgentSnapshot} snapshot
 * @param {AgentViewer} [viewer]
 * @param {string} [goal]
 */
export function prepareAgentRequest(item, snapshot, viewer = {}, goal = 'explanation') {
  const windows = isWindowsRepository(snapshot.root);
  /** @param {unknown} value */
  const quote = value => quoted(value, windows);
  const cli = cliCommand(viewer, windows);
  const kind = item?.kind || 'repository';
  let commands;
  let detail = '';
  if (kind === 'connection') {
    ({ commands, detail } = aggregateRequest(item, quote, cli));
  } else {
    const selectionId =
      ['external', 'unresolved'].includes(kind) && item?.record?.sourceId
        ? item.record.sourceId
        : item?.id || 'repository';
    commands = [`${cli} context ${quote(selectionId)}`];
    if (kind === 'repository') commands.push(`${cli} query nodes --kind package --limit 20`);
  }
  const investigatingConnection = ['edge', 'connection', 'relationship', 'external', 'unresolved'].includes(kind);
  const task = goal === 'contract' || investigatingConnection
    ? 'Trace one communication operation in this selection. Establish what each endpoint actually sends, expects, handles or returns. Attribute each observation to its file or function. An import alone establishes a source dependency.'
    : kind === 'repository'
    ? 'Orient a newcomer. Explain the main applications and services, then trace one representative user action through its concrete handlers. Leave other areas for later investigation.'
    : kind === 'symbol'
      ? 'Explain why this declaration exists, who uses it, what it receives and returns, and any supported effects. Investigate one relevant boundary if it helps explain the responsibility.'
      : 'Explain what this area owns and trace one useful workflow across its boundary. Attribute each hop to the file or function that actually performs it.';
  const settings = agentWorkspaceInstructions(snapshot.root, viewer);
  if (goal === 'verification') {
    const state = typeof viewer.stateRevision === 'string' && viewer.stateRevision
      ? ` --state ${quote(viewer.stateRevision)}`
      : '';
    const verificationCommands = [
      ...commands,
      `${cli} verifications --limit 20${state}`,
    ];
    return `Use Cthru to check the recorded test evidence for ${item?.title || snapshot.name} in ${JSON.stringify(snapshot.root)}.
${settings}
${verificationCommands.join('\n')}
Compare the active snapshot with ${snapshot.revision}. Inspect relevant assertions and actual test results. Treat a run as matching only when its scope is repository-wide, names the exact selection node, overlaps the selection's subject files, or explicitly names a relevant assertion evidence ID. If the result returns nextOffset, page with ${cli} verifications --limit 20 --offset N${state}, replacing N with that value. Use only already authorized test commands or matching recorded runs. If no run is available, state that limitation. Follow “Record an execution result” in AGENT-GUIDE.md to import the actual outcome with ${cli} verification-import run.json. Preserve failures and skipped tests. Never infer a passing result from a test definition. Do not edit the subject code.`;
  }
  return `Use Cthru to investigate ${item?.title || snapshot.name} in ${JSON.stringify(snapshot.root)}. ${task}
${settings}${snapshot.revision ? 'Requested snapshot ' + snapshot.revision + '. Compare it with the current template and re-read changed source before submitting.\n' : ''}${detail}
${commands.join('\n')}

Read the supporting ranges with ${cli} source. Start from ${cli} template. Reuse current record IDs and add roles only where an explanation helps. For each communication hop, submit one relationship with the actual endpoints. Put the source and target observations in contractSides.source and contractSides.target, each with a summary and its own citations also listed in evidence. A client request supports a client expectation. Leave unsupported sides open; use targetId: null for an API request whose provider is unknown. For a one-sided event or data access, use targetStatus "unresolved", targetId null and a cited source side only. Keep calls, HTTP, events and data access distinct. Use mechanism for more detail. Submit with ${cli} submit and choose Reload analysis in the browser.`;
}
