const quoted = (value) => JSON.stringify(String(value));

const uniqueIds = (values) => [
  ...new Set((values ?? []).filter((value) => typeof value === 'string' && value)),
];

function aggregateRequest(item) {
  const record = item.record ?? {};
  const members = uniqueIds(record.members);
  const selected = members.slice(0, 6);
  const collection = record.origin === 'agent' ? 'relationships' : 'edges';
  const commands = selected.map((id) => `cthru context ${quoted(id)}`);
  const sourceId = record.source;
  const targetId = record.target;
  if (members.length > selected.length && sourceId) {
    const queryValue = record.origin === 'agent' ? record.type : null;
    const query = queryValue ? ` --query ${quoted(queryValue)}` : '';
    commands.push(
      `cthru query ${collection} --selection ${quoted(sourceId)}${query} --limit 25`
    );
  }
  if (!commands.length) commands.push(`cthru context ${quoted(sourceId || targetId || 'repository')}`);
  const route = sourceId && targetId ? ` from ${quoted(sourceId)} to ${quoted(targetId)}` : '';
  const overflow =
    members.length > selected.length
      ? ' The query returns additional candidates. Keep records in the same direction and of the same type whose endpoints are the displayed nodes or their members. Continue with --offset when nextOffset is returned.'
      : '';
  return {
    commands,
    detail: `This graph connection aggregates ${members.length} saved ${record.origin === 'agent' ? 'relationship' : 'edge'} ${members.length === 1 ? 'record' : 'records'}${route}.${overflow}`,
  };
}

export function prepareAgentRequest(item, snapshot) {
  const title = item?.title || snapshot.name;
  let commands;
  let detail = '';
  if (item?.kind === 'connection') {
    ({ commands, detail } = aggregateRequest(item));
  } else {
    const selectionId =
      ['external', 'unresolved'].includes(item?.kind) && item.record?.sourceId
        ? item.record.sourceId
        : item?.id || 'repository';
    commands = [`cthru context ${quoted(selectionId)}`];
  }
  return `Use Cthru to investigate ${title} in ${snapshot.root}. ${detail}\n\nRun these supported Cthru commands:\n${commands.join('\n')}\n\nRead the relevant source evidence, then submit source-backed groups, roles, relationships, contracts, or rule assessments with cthru submit. Refresh the structure first if the repository changed.`;
}
