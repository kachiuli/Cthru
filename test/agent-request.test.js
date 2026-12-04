import assert from 'node:assert/strict';
import test from 'node:test';

import { prepareAgentRequest } from '../src/web/agent-request.js';

const snapshot = { name: 'fixture', root: 'C:\\code\\fixture' };

test('onboarding requests target the current workspace and one representative workflow', () => {
  const prompt = prepareAgentRequest({ kind: 'repository', id: 'repository', title: 'Example' },
    { ...snapshot, revision: 'snapshot:one' }, { workspaceBase: "C:\\team's work\\analysis", cliPort: 4442, cliPath: 'C:\\tools\\Cthru\\src\\cli.js' });
  assert.ok(prompt.includes("node 'C:\\tools\\Cthru\\src\\cli.js'"));
  assert.match(prompt, /main applications and services.*one representative user action/);
  assert.ok(prompt.includes("$env:CTHRU_WORKSPACE='C:\\team''s work\\analysis'"));
  assert.ok(prompt.includes('$env:CTHRU_PORT="4442"'));
  assert.match(prompt, /snapshot:one/);
  assert.match(prompt, /cthru query nodes --kind package --limit 20/);
  assert.match(prompt, /contractSides\.source and contractSides\.target/);
  assert.match(prompt, /targetId: null/);
  const symbol = prepareAgentRequest({ kind: 'symbol', id: 'symbol:f', title: 'f' }, snapshot);
  assert.match(symbol, /why this declaration exists/);
  assert.doesNotMatch(symbol, /query nodes --kind package/);
});

test('prepares bounded aggregate investigation commands from real relationship IDs', () => {
  const members = Array.from({ length: 8 }, (_, index) => `relationship:request-${index}`);
  const prompt = prepareAgentRequest(
    {
      id: 'connection:synthetic-graph-id',
      kind: 'connection',
      title: 'API requests',
      record: {
        source: 'group:frontend',
        target: 'component:backend',
        type: 'api',
        origin: 'agent',
        members,
      },
    },
    snapshot
  );

  assert.doesNotMatch(prompt, /cthru context "connection:synthetic-graph-id"/);
  for (const id of members.slice(0, 6)) assert.match(prompt, new RegExp(`cthru context "${id}"`));
  assert.doesNotMatch(prompt, new RegExp(`cthru context "${members[6]}"`));
  assert.match(
    prompt,
    /cthru query relationships --selection "group:frontend" --query "api" --limit 25/
  );
  assert.match(prompt, /from "group:frontend" to "component:backend"/);
  assert.match(prompt, /endpoints are the displayed nodes or their members/);
});

test('uses the referencing file instead of an unsupported external graph ID', () => {
  const prompt = prepareAgentRequest(
    {
      id: 'external:react',
      kind: 'external',
      title: 'react',
      record: { sourceId: 'file:src%2Fapp.tsx' },
    },
    snapshot
  );

  assert.match(prompt, /cthru context "file:src%2Fapp.tsx"/);
  assert.doesNotMatch(prompt, /cthru context "external:react"/);
});

test('pages extracted aggregates without assuming every member has the aggregate label', () => {
  const prompt = prepareAgentRequest(
    {
      id: 'connection:imports',
      kind: 'connection',
      title: 'Imports',
      record: {
        source: 'directory:src%2Fclient',
        target: 'directory:src%2Fserver',
        type: 'import',
        origin: 'extracted',
        members: Array.from({ length: 7 }, (_, index) => `edge:${index}`),
      },
    },
    snapshot
  );

  assert.match(
    prompt,
    /cthru query edges --selection "directory:src%2Fclient" --limit 25/
  );
  assert.doesNotMatch(prompt, /cthru query edges .* --query/);
});
