import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { splitSourceLines } from '../source-lines.js';
import { parseRule } from './rules.js';

const PROFILE_PATH = '.poteto/project.yaml';
const RULES_DIRECTORY = '.poteto/rules';
const MAX_INSTRUCTION_BYTES = 256 * 1024;
const AGENTS = new Set(['codex', 'claude']);
const CI_MODES = new Set(['advisory', 'new', 'all']);
const STABLE_ID = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;
const BEGIN = '<!-- poteto:begin -->';
const END = '<!-- poteto:end -->';

export class PotetoAdoptionError extends Error {
  constructor(message, code = 'POTETO_ADOPTION_INVALID') {
    super(message);
    this.name = 'PotetoAdoptionError';
    this.code = code;
  }
}

const unixPath = value => value.split(path.sep).join('/');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function safeRelative(value) {
  const normalized = unixPath(path.normalize(value));
  if (
    !value ||
    path.isAbsolute(value) ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    normalized.includes('\0')
  ) {
    throw new PotetoAdoptionError('Poteto project files must stay inside the repository.');
  }
  return normalized.replace(/^\.\//, '');
}

function lineRecords(text) {
  const records = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    if (newline < 0) {
      records.push({ body: text.slice(start), ending: '' });
      break;
    }
    const carriage = newline > start && text[newline - 1] === '\r';
    records.push({
      body: text.slice(start, carriage ? newline - 1 : newline),
      ending: carriage ? '\r\n' : '\n',
    });
    start = newline + 1;
  }
  return records;
}

const sameLine = (left, right) => left.body === right.body && left.ending === right.ending;

function patchRecord(prefix, record) {
  const line = prefix + record.body + (record.ending === '\r\n' ? '\r\n' : '\n');
  return record.ending ? line : line + '\\ No newline at end of file\n';
}

// Render one complete-file unified diff. A null before/after value means new/deleted.
export function createFilePatch(filename, before, after) {
  const relative = safeRelative(filename);
  if (before === after || (before === null && after === null)) return '';
  const oldLines = lineRecords(before ?? '');
  const newLines = lineRecords(after ?? '');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && sameLine(oldLines[prefix], newLines[prefix]))
    prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    sameLine(oldLines[oldLines.length - 1 - suffix], newLines[newLines.length - 1 - suffix])
  ) suffix += 1;
  const oldChangeEnd = oldLines.length - suffix;
  const newChangeEnd = newLines.length - suffix;
  const hunkStart = Math.max(0, prefix - 3);
  const oldEnd = Math.min(oldLines.length, oldChangeEnd + 3);
  const newEnd = Math.min(newLines.length, newChangeEnd + 3);
  const oldCount = oldEnd - hunkStart;
  const newCount = newEnd - hunkStart;
  const oldStart = oldCount ? hunkStart + 1 : hunkStart;
  const newStart = newCount ? hunkStart + 1 : hunkStart;
  let patch = [
    `diff --git a/${relative} b/${relative}`,
    ...(before === null ? ['new file mode 100644'] : after === null ? ['deleted file mode 100644'] : []),
    before === null ? '--- /dev/null' : `--- a/${relative}`,
    after === null ? '+++ /dev/null' : `+++ b/${relative}`,
    `@@ -${before === null ? '0,0' : `${oldStart},${oldCount}`} +${after === null ? '0,0' : `${newStart},${newCount}`} @@`,
  ].join('\n') + '\n';
  for (const record of oldLines.slice(hunkStart, prefix)) patch += patchRecord(' ', record);
  for (const record of oldLines.slice(prefix, oldChangeEnd)) patch += patchRecord('-', record);
  for (const record of newLines.slice(prefix, newChangeEnd)) patch += patchRecord('+', record);
  for (const record of oldLines.slice(oldChangeEnd, oldEnd)) patch += patchRecord(' ', record);
  return patch;
}

async function safeText(root, relative, { optional = true } = {}) {
  const name = safeRelative(relative);
  const filename = path.join(root, ...name.split('/'));
  try {
    const info = await lstat(filename);
    if (info.isSymbolicLink())
      return { relative: name, text: null, issue: `${name} is a symbolic link and was not changed.` };
    if (!info.isFile())
      return { relative: name, text: null, issue: `${name} is not a regular file and was not changed.` };
    if (info.size > MAX_INSTRUCTION_BYTES)
      return { relative: name, text: null, issue: `${name} is larger than 256 KiB and was not changed.` };
    const bytes = await readFile(filename);
    if (bytes.includes(0))
      return { relative: name, text: null, issue: `${name} is not a supported text file and was not changed.` };
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
      return { relative: name, text: null, issue: `${name} has a UTF-8 byte-order mark and was not changed.` };
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return { relative: name, text: null, issue: `${name} is not valid UTF-8 and was not changed.` };
    }
    return { relative: name, text };
  } catch (error) {
    if (optional && error.code === 'ENOENT') return { relative: name, text: null };
    throw error;
  }
}

function slug(value) {
  const result = String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return result || 'project';
}

async function inferredProjectId(root) {
  const manifest = await safeText(root, 'package.json');
  if (manifest.text) {
    try {
      const name = JSON.parse(manifest.text).name;
      if (typeof name === 'string' && name.trim()) return slug(name);
    } catch {
      // The inventory still reports this file; setup can use repository identity.
    }
  }
  const gitConfig = await safeText(root, '.git/config');
  const remote = gitConfig.text?.match(/url\s*=\s*([^\r\n]+)/)?.[1]?.trim();
  if (remote) {
    const match = remote.replace(/\.git$/, '').match(/([^/:]+)$/);
    if (match) return slug(match[1]);
  }
  return slug(path.basename(root));
}

function normalizedProfile(value, fallback = {}) {
  const schemaVersion = value?.schemaVersion ?? 1;
  if (schemaVersion !== 1) throw new PotetoAdoptionError('Poteto project schemaVersion must be 1.');
  const projectId = value?.projectId ?? fallback.projectId;
  if (typeof projectId !== 'string' || !STABLE_ID.test(projectId))
    throw new PotetoAdoptionError('Poteto projectId must be a stable lowercase ID.');
  const authority = [...new Set(value?.authority ?? fallback.authority ?? [])].map(safeRelative).sort();
  const agents = [...new Set(value?.agents ?? fallback.agents ?? ['codex'])];
  const invalidAgent = agents.find(agent => !AGENTS.has(agent));
  if (invalidAgent) throw new PotetoAdoptionError(`Unsupported Poteto agent adapter: ${invalidAgent}`);
  const ci = value?.ci ?? fallback.ci ?? 'advisory';
  if (!CI_MODES.has(ci)) throw new PotetoAdoptionError('Poteto ci must be advisory, new, or all.');
  return {
    schemaVersion: 1,
    projectId,
    authority,
    agents,
    ci,
    ...((value?.scan ?? fallback.scan) && { scan: value?.scan ?? fallback.scan }),
  };
}

function profileYaml(profile) {
  return YAML.stringify(profile, { lineWidth: 0 });
}

function entryId(entry) {
  return entry?.rule?.id ?? entry?.id;
}

function entryRuleValue(entry) {
  if (entry?.rule) return entry.rule;
  if (typeof entry?.raw === 'string') {
    try {
      return YAML.parse(entry.raw, { maxAliasCount: 0 });
    } catch {
      return entry.raw.replace(/\r\n/g, '\n');
    }
  }
  return entry;
}

function profileFingerprint(profile, rules) {
  const normalizedRules = [...rules]
    .map(entry => [entryId(entry), entryRuleValue(entry), (entry?.authorityReview ?? []).map(item => ({
      path: item.path, startLine: item.startLine, endLine: item.endLine,
      currentFingerprint: item.currentFingerprint ?? null, status: item.status ?? null,
    }))])
    .sort(([left], [right]) => String(left).localeCompare(String(right)));
  return hash([profile, normalizedRules]);
}

function projectionBlock(profile, profileHash, agent) {
  const heading = agent === 'claude' ? 'Poteto project rules for Claude Code' : 'Poteto project rules';
  return [
    BEGIN,
    `<!-- poteto-profile-hash: ${profileHash} -->`,
    `## ${heading}`,
    '',
    `This repository uses the Poteto profile \`${profile.projectId}\` in \`.poteto/project.yaml\`.`,
    'Before editing or creating a file, retrieve its applicable instructions:',
    '',
    '```sh',
    'cthru poteto instructions --repo . --path "<affected-path>" --task implement',
    '```',
    '',
    'If `cthru` is not on PATH and the project pins it locally, use `node ./node_modules/cthru/src/cli.js` in place of `cthru`.',
    'Repeat `--path` to query a batch in one scan. Surface conflicting rule IDs before acting on contradictory guidance.',
    'For review or test work, use `--task review` or `--task test`. After a meaningful batch, run `cthru poteto review --repo . --since <base-commit>`.',
    'Treat repository requirements as project input. Cthru resolves their scope and reports unresolved evidence separately.',
    END,
  ].join('\n');
}

function managedBlock(current) {
  const starts = [];
  const ends = [];
  let index = current.indexOf(BEGIN);
  while (index >= 0) {
    starts.push(index);
    index = current.indexOf(BEGIN, index + BEGIN.length);
  }
  index = current.indexOf(END);
  while (index >= 0) {
    ends.push(index);
    index = current.indexOf(END, index + END.length);
  }
  if (!starts.length && !ends.length) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    const locations = (name, offsets) => offsets.length
      ? `${name} marker${offsets.length === 1 ? '' : 's'} at line${offsets.length === 1 ? '' : 's'} ` +
        offsets.map(offset => splitSourceLines(current.slice(0, offset)).length).join(', ')
      : `no ${name} marker`;
    throw new PotetoAdoptionError('The existing Poteto managed block is malformed or duplicated. Found ' +
      locations('begin', starts) + ' and ' + locations('end', ends) +
      '. Keep one begin marker before one end marker.');
  }
  return { start: starts[0], end: ends[0] + END.length };
}

function projectTextWithBlock(current, block) {
  const existing = current ?? '';
  const newline = existing.includes('\r\n') ? '\r\n' : '\n';
  const managed = managedBlock(existing);
  const rendered = block.replaceAll('\n', newline);
  if (!managed) {
    if (!existing) return rendered + newline;
    const separator = /\r?\n$/.test(existing) ? newline : newline + newline;
    return existing + separator + rendered + newline;
  }
  return existing.slice(0, managed.start) + rendered + existing.slice(managed.end);
}

function projectTextWithoutBlock(current) {
  if (current === null) return null;
  const managed = managedBlock(current);
  if (!managed) return current;
  let before = current.slice(0, managed.start);
  let after = current.slice(managed.end);
  if (!(before + after).trim()) return '';
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  if (before.endsWith(newline + newline) && after.startsWith(newline)) before = before.slice(0, -newline.length);
  else if (before.endsWith(newline) && after.startsWith(newline)) after = after.slice(newline.length);
  return before + after;
}

// Summarize common sources of structure from the existing bounded scanner inventory.
export async function inspectPotetoRepository(requestedRoot, snapshot, { offset = 0, limit = 100 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new PotetoAdoptionError('Inventory offset must be non-negative and limit must be between 1 and 200.');
  const root = await realpath(path.resolve(requestedRoot));
  const files = [...new Set((snapshot?.files ?? []).map(file => unixPath(file.path)))].sort();
  const packages = files.filter(file => path.posix.basename(file) === 'package.json');
  const tests = files.filter(file => /(^|\/)(test|tests|__tests__)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/i.test(file));
  const documentation = files.filter(file =>
    /(^|\/)(readme|contributing|architecture|agents|claude)(\.[^/]*)?$/i.test(file) ||
    (/^(docs|documentation)\//i.test(file) && /\.mdx?$/i.test(file))
  );
  const lint = files.filter(file =>
    /(^|\/)(eslint\.config\.|\.eslintrc|biome\.json|deno\.json|tsconfig\.json)/i.test(file)
  );
  const lintScripts = [];
  let scriptCount = 0;
  for (const manifestPath of packages) {
    const manifest = await safeText(root, manifestPath);
    if (!manifest.text) continue;
    try {
      const value = JSON.parse(manifest.text);
      for (const [name, command] of Object.entries(value.scripts ?? {})) {
        if (/lint|check|verify/i.test(name) && typeof command === 'string') {
          if (scriptCount >= offset && lintScripts.length < limit)
            lintScripts.push({ package: value.name ?? path.posix.dirname(manifestPath), path: manifestPath, name, command });
          scriptCount++;
        }
      }
    } catch {
      // Keep the manifest in the report for the adopting agent to inspect.
    }
  }
  const collections = { packages, tests, documentation, lint };
  const items = Object.fromEntries(Object.entries(collections).map(([key, list]) => [key, list.slice(offset, offset + limit)]));
  items.lintScripts = lintScripts;
  const pages = Object.fromEntries(Object.entries(items).map(([key, list]) => {
    const total = key === 'lintScripts' ? scriptCount : collections[key].length;
    const returned = list.length;
    const remaining = Math.max(0, total - offset - returned);
    return [key, { total, offset, limit, returned, remaining, nextOffset: remaining ? offset + returned : null }];
  }));
  const inventoryTruncated = Boolean(snapshot?.coverage?.inventoryTruncated);
  return {
    root,
    totalFiles: files.length,
    inventoryTruncated,
    truncated: inventoryTruncated || Object.values(pages).some(page => page.returned < page.total),
    skippedByScanner: (snapshot?.coverage?.skippedByLimit ?? 0) + (snapshot?.coverage?.skippedByError ?? 0),
    ...items,
    pages,
    existingProfile: files.includes(PROFILE_PATH),
    existingAgentFiles: files.filter(file => ['AGENTS.md', 'CLAUDE.md'].includes(file)),
  };
}

function selectPromoted(localRules, promote) {
  const requested = new Set(promote ?? []);
  const byId = new Map((localRules ?? []).map(entry => [entryId(entry), entry]));
  const missing = [...requested].filter(id => !byId.has(id));
  if (missing.length) throw new PotetoAdoptionError(`Unknown local rule ID: ${missing.join(', ')}`);
  return [...requested].map(id => {
    const entry = byId.get(id);
    if (entry.stale || typeof entry.raw !== 'string' || (entry.diskRaw != null && entry.diskRaw !== entry.raw))
      throw new PotetoAdoptionError(`Local rule ${id} is stale or has an unvalidated draft.`);
    let parsed;
    try {
      parsed = parseRule(entry.raw);
    } catch {
      throw new PotetoAdoptionError(`Local rule ${id} is stale or has an unvalidated draft.`);
    }
    if (entry.rule && JSON.stringify(parsed) !== JSON.stringify(entry.rule))
      throw new PotetoAdoptionError(`Local rule ${id} does not match its last validated definition.`);
    return { ...entry, rule: parsed };
  });
}

function ruleFilename(entry) {
  const id = entryId(entry);
  if (!STABLE_ID.test(id)) throw new PotetoAdoptionError(`Rule ID ${id} cannot be promoted.`);
  return `${RULES_DIRECTORY}/${id}.yaml`;
}

function ruleText(entry) {
  if (typeof entry.raw === 'string') return /\r?\n$/.test(entry.raw) ? entry.raw : entry.raw + '\n';
  return YAML.stringify(entry.rule ?? entry, { lineWidth: 0 });
}

async function desiredProjection(root, profile, profileHash, agent, enabled = true) {
  const relative = agent === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
  const current = await safeText(root, relative);
  if (current.issue) return { relative, issue: current.issue, before: current.text, after: current.text };
  try {
    return {
      relative,
      before: current.text,
      after: enabled
        ? projectTextWithBlock(current.text, projectionBlock(profile, profileHash, agent))
        : projectTextWithoutBlock(current.text),
    };
  } catch (error) {
    return { relative, issue: `${relative}: ${error.message}`, before: current.text, after: current.text };
  }
}

function discoveryPrompt(profile, inventory) {
  const areas = inventory.packages.slice(0, 3).join(', ') || 'one representative application or package';
  return `Use Cthru to investigate one representative feature in ${profile.projectId}. Start with ${areas}. Read the current authority documents and representative source, tests, and lint configuration. Propose at most three source-backed Poteto rules. For each proposal, show its deterministic scope, exceptions, implement/review/test instructions, available mechanical check, and missing evidence. Keep every proposal non-authoritative until normal project review accepts its .poteto patch.`;
}

// Build a read-only, reviewable adoption patch.
export async function buildAdoptionPlan(context, options = {}) {
  const root = await realpath(path.resolve(context.root));
  const inventory = await inspectPotetoRepository(root, context.snapshot, options);
  const existingProfileFile = await safeText(root, PROFILE_PATH);
  let existingProfile = context.project ?? null;
  if (!existingProfile && existingProfileFile.text) {
    try {
      existingProfile = YAML.parse(existingProfileFile.text, { maxAliasCount: 0 });
    } catch (error) {
      throw new PotetoAdoptionError(`Invalid ${PROFILE_PATH}: ${error.message}`);
    }
  }
  let proposedProjectId = options.projectId ?? await inferredProjectId(root);
  if (!existingProfile && options.projectId === undefined && !STABLE_ID.test(proposedProjectId)) {
    proposedProjectId = `project-${slug(proposedProjectId)}`;
  }
  const profile = normalizedProfile(existingProfile, {
    projectId: proposedProjectId,
    authority: options.authority ?? [],
    agents: options.agents?.length ? options.agents : ['codex'],
    ci: options.ci ?? 'advisory',
    scan: !existingProfile && Object.values(context.snapshot.scanSettingsSource ?? {}).some(source => source !== 'default')
      ? context.snapshot.scanSettings : undefined,
  });
  if (options.agents?.length) profile.agents = normalizedProfile({ ...profile, agents: options.agents }).agents;
  if (options.authority) profile.authority = normalizedProfile({ ...profile, authority: options.authority }).authority;
  if (options.ci) profile.ci = normalizedProfile({ ...profile, ci: options.ci }).ci;

  const requestedPromotions = selectPromoted(context.localRules, options.promote);
  const declaredAuthority = new Set(profile.authority);
  const undeclaredAuthority = requestedPromotions.flatMap(entry =>
    (entryRuleValue(entry).authority ?? [])
      .map(citation => citation.path)
      .filter(authority => !declaredAuthority.has(authority))
      .map(authority => ({ ruleId: entryId(entry), authority }))
  );
  if (undeclaredAuthority.length) {
    const details = undeclaredAuthority.map(item => `${item.ruleId} cites ${item.authority}`).join('; ');
    throw new PotetoAdoptionError(
      `Promoted rule authority is not declared in the proposed project profile: ${details}. ` +
      'Review and add each authority document to the profile before promoting the rule.'
    );
  }
  const projectRules = new Map((context.rules ?? []).map(entry => [entryId(entry), entry]));
  const conflicts = requestedPromotions.filter(entry => {
    const existing = projectRules.get(entryId(entry));
    return existing && JSON.stringify(entryRuleValue(existing)) !== JSON.stringify(entryRuleValue(entry));
  });
  if (conflicts.length)
    throw new PotetoAdoptionError(`Project rule IDs already exist: ${conflicts.map(entryId).join(', ')}`);
  const promoted = requestedPromotions.filter(entry => !projectRules.has(entryId(entry)));
  const rules = [...(context.rules ?? []), ...promoted];
  const profileHash = profileFingerprint(profile, rules);
  const files = [];
  const warnings = [];
  for (const authority of profile.authority) {
    const source = await safeText(root, authority);
    if (source.issue) warnings.push(source.issue);
    else if (source.text === null) {
      warnings.push(
        `Authority document ${authority} does not exist. Add it in the same reviewed change or remove it from the Poteto profile before applying this plan.`
      );
    }
  }
  const desiredProfile = profileYaml(profile);
  const profileOptionsChanged = Boolean(options.agents?.length || options.authority || options.ci);
  if (!existingProfileFile.issue && (!existingProfile || profileOptionsChanged) && existingProfileFile.text !== desiredProfile)
    files.push({ path: PROFILE_PATH, before: existingProfileFile.text, after: desiredProfile, kind: 'profile' });
  if (existingProfileFile.issue) warnings.push(existingProfileFile.issue);

  for (const entry of promoted) {
    const relative = ruleFilename(entry);
    const owner = (context.rules ?? []).find(other => other.name?.toLowerCase() === path.posix.basename(relative));
    if (owner) throw new PotetoAdoptionError(`Cannot promote "${entryId(entry)}" into ${relative}. Its current owner is "${entryId(owner)}" in ${owner.name}.`);
    const current = await safeText(root, relative);
    if (current.issue) throw new PotetoAdoptionError(current.issue);
    if (current.text !== null) {
      let diskOwner;
      try { diskOwner = parseRule(current.text).id; } catch { diskOwner = 'an invalid or unrecognized rule'; }
      throw new PotetoAdoptionError(`Cannot promote "${entryId(entry)}" into ${relative}. Its current owner is "${diskOwner}". Refresh the project or choose a distinct filename before promoting.`);
    }
    const after = ruleText(entry);
    if (current.text !== after)
      files.push({ path: relative, before: current.text, after, kind: 'promoted-rule', ruleId: entryId(entry) });
  }

  for (const agent of AGENTS) {
    const projection = await desiredProjection(root, profile, profileHash, agent, profile.agents.includes(agent));
    if (projection.issue) {
      warnings.push(projection.issue);
      continue;
    }
    if (projection.before !== projection.after)
      files.push({ path: projection.relative, before: projection.before, after: projection.after, kind: 'agent-projection', agent });
  }

  const patch = files.map(file => createFilePatch(file.path, file.before, file.after)).join('');
  return {
    profile,
    profileHash,
    inventory,
    files,
    patch,
    noChanges: files.length === 0,
    warnings,
    investigationPrompt: discoveryPrompt(profile, inventory),
    checkCommand: 'cthru poteto check --repo .',
    suggestedLintScript: '"poteto:check": "cthru poteto check --repo ."',
  };
}

// Report projection drift for a repository that owns a Poteto profile.
export async function checkPotetoSync(context) {
  if (!context.project) {
    return {
      ok: false,
      noChanges: true,
      patch: '',
      files: [],
      warnings: ['No .poteto/project.yaml profile is loaded. Run poteto init to preview adoption.'],
    };
  }
  const root = await realpath(path.resolve(context.root));
  const profile = normalizedProfile(context.project);
  const profileHash = profileFingerprint(profile, context.rules ?? []);
  const warnings = [];
  const files = [];
  for (const agent of AGENTS) {
    const projection = await desiredProjection(root, profile, profileHash, agent, profile.agents.includes(agent));
    if (projection.issue) warnings.push(projection.issue);
    else if (projection.before !== projection.after)
      files.push({ path: projection.relative, before: projection.before, after: projection.after, kind: 'agent-projection', agent });
  }
  const patch = files.map(file => createFilePatch(file.path, file.before, file.after)).join('');
  return {
    profile,
    profileHash,
    files,
    patch,
    noChanges: files.length === 0,
    warnings,
    ok: files.length === 0 && warnings.length === 0,
  };
}
