import assert from 'node:assert/strict';
import test from 'node:test';

import { prepareAgentRequest } from '../src/web/agent-request.js';

const snapshot = { name: 'fixture', root: 'C:\\code\\fixture' };

test('onboarding requests target the current workspace and one representative workflow', () => {
  const prompt = prepareAgentRequest({ kind: 'repository', id: 'repository', title: 'Example' },
    { ...snapshot, revision: 'snapshot:one' }, { workspaceBase: "C:\\team's work\\analysis", cliPort: 4442, cliPath: 'C:\\tools\\Cthru\\src\\cli.js' });
  assert.ok(prompt.includes("node 'C:\\tools\\Cthru\\src\\cli.js'"));
  assert.match(prompt, /The commands below invoke this Cthru CLI directly/);
  assert.doesNotMatch(prompt, /you can invoke/);
  assert.match(prompt, /main applications and services.*one representative user action/);
  assert.ok(prompt.includes("$env:CTHRU_WORKSPACE='C:\\team''s work\\analysis'"));
  assert.ok(prompt.includes('$env:CTHRU_PORT="4442"'));
  assert.match(prompt, /snapshot:one/);
  assert.match(prompt, /node 'C:\\tools\\Cthru\\src\\cli\.js' context "repository"/);
  assert.match(prompt, /node 'C:\\tools\\Cthru\\src\\cli\.js' query nodes --kind package --limit 20/);
  assert.doesNotMatch(prompt, /^cthru (?:context|query)\b/m);
  assert.match(prompt, /contractSides\.source and contractSides\.target/);
  assert.match(prompt, /targetId: null/);
  const symbol = prepareAgentRequest({ kind: 'symbol', id: 'symbol:f', title: 'f' }, snapshot);
  assert.match(symbol, /why this declaration exists/);
  assert.doesNotMatch(symbol, /query nodes --kind package/);
});

test('quotes a POSIX host CLI path and uses it for each actionable command', () => {
  const cli = "node '/opt/team'\\''s Cthru/src/cli.js'";
  const prompt = prepareAgentRequest(
    { kind: 'repository', id: 'repository', title: 'Example' },
    { name: 'fixture', root: '/work/fixture', revision: 'snapshot:one' },
    {
      workspaceBase: "/tmp/team's analysis",
      cliPort: 4442,
      cliPath: "/opt/team's Cthru/src/cli.js",
    },
  );

  assert.ok(prompt.includes(`export CTHRU_WORKSPACE='/tmp/team'\\''s analysis'`));
  for (const command of [
    `${cli} context "repository"`,
    `${cli} query nodes --kind package --limit 20`,
    `${cli} source`,
    `${cli} template`,
    `${cli} submit`,
  ]) assert.ok(prompt.includes(command), command);
  assert.doesNotMatch(prompt, /^cthru\s/m);
});

test('verification handoff lists state-pinned runs and explains how to match selection scope', () => {
  const cli = "node 'C:\\team''s tools\\Cthru\\src\\cli.js'";
  const prompt = prepareAgentRequest(
    { kind: 'symbol', id: 'symbol:receipt', title: 'receipt' },
    { ...snapshot, revision: 'snapshot:one' },
    {
      workspaceBase: 'C:\\analysis',
      cliPort: 4442,
      cliPath: "C:\\team's tools\\Cthru\\src\\cli.js",
      stateRevision: 'state:current',
    },
    'verification',
  );

  assert.ok(prompt.includes(`${cli} context "symbol:receipt"`));
  assert.ok(prompt.includes(`${cli} verifications --limit 20 --state "state:current"`));
  assert.ok(prompt.includes(`${cli} verification-import run.json`));
  assert.match(prompt, /repository-wide, names the exact selection node, overlaps the selection's subject files, or explicitly names a relevant assertion evidence ID/);
  assert.match(prompt, /nextOffset.*--offset/);
  assert.doesNotMatch(prompt, /^cthru\s/m);
});

test('verification handoff keeps bare CLI commands when no viewer host is available', () => {
  const prompt = prepareAgentRequest(
    { kind: 'symbol', id: 'symbol:receipt', title: 'receipt' },
    { ...snapshot, revision: 'snapshot:one' },
    {},
    'verification',
  );

  assert.match(prompt, /^cthru context "symbol:receipt"$/m);
  assert.match(prompt, /^cthru verifications --limit 20$/m);
  assert.match(prompt, /with cthru verification-import run\.json/);
  assert.doesNotMatch(prompt, /--state|CTHRU_(?:PORT|WORKSPACE)/);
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
