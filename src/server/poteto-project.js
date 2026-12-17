import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import YAML from 'yaml';
import { scanSettings } from './scan-settings.js';

import {
  evaluateRule,
  normalizeRulePath,
  parseRule,
  POTETO_TASKS,
  createRulePathResolver,
  createPathConflictResolver,
  isCurrentEvaluation,
  validateRuleSelectors,
} from './rules.js';

const PROFILE_BYTES = 64 * 1024;
const RULE_BYTES = 64 * 1024;
const PROJECT_ID = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;
const AGENTS = new Set(['codex', 'claude']);
const CI_MODES = new Set(['advisory', 'new', 'all']);

export class PotetoProjectError extends Error {
  constructor(errors) {
    super(errors.join(' '));
    this.name = 'PotetoProjectError';
    this.errors = errors;
  }
}

/** Read scan policy before parsing the checkout. Invalid profiles stay visible to the viewer. */
export async function readProjectProfile(root) {
  const canonicalRoot = await realpath(path.resolve(root));
  const profilePath = path.join(canonicalRoot, '.poteto', 'project.yaml');
  let profileRaw = null;
  try {
    await assertLocalFile(canonicalRoot, profilePath, PROFILE_BYTES, 'Poteto profile');
    profileRaw = await readFile(profilePath, 'utf8');
    return { present: true, profilePath, profileRaw, profile: parsePotetoProfile(profileRaw), errors: [] };
  } catch (error) {
    const absent = error.code === 'ENOENT';
    return { present: !absent, profilePath, profileRaw, profile: null, errors: absent ? [] : messages(error) };
  }
}

/** Read a repository-owned Poteto profile and its authoritative rule definitions. */
export async function loadPotetoProject(root, snapshot, previous = null) {
  const header = await readProjectProfile(root);
  const { profilePath, profileRaw, profile, errors } = header;
  const canonicalRoot = path.dirname(path.dirname(profilePath));
  const rulesPath = path.join(canonicalRoot, '.poteto', 'rules');
  if (!header.present) return { ...header, rulesPath, rules: [] };
  if (!profile) return recoverPrevious({ previous, profilePath, rulesPath, profileRaw, errors });
  let authoritiesValid = true;
  const authorityTexts = new Map();
  const authorityDocuments = [];
  for (const authority of profile.authority) {
    const filename = path.join(canonicalRoot, ...authority.split('/'));
    try {
      const text = await readAuthorityFile(canonicalRoot, filename, authority);
      authorityTexts.set(authority, text);
      authorityDocuments.push({ path: authority, fingerprint: contentFingerprint(text) });
    } catch (error) {
      authoritiesValid = false;
      errors.push(error.message);
    }
  }

  const previousRules = previous?.rules ?? [];
  const rules = [];
  const names = await optionalRuleNames(rulesPath, errors);
  for (const name of names) {
    const projectPath = `.poteto/rules/${name}`;
    let diskRaw;
    try {
      const filename = path.join(rulesPath, name);
      await assertLocalFile(canonicalRoot, filename, RULE_BYTES, `Poteto rule ${projectPath}`);
      diskRaw = await readFile(filename, 'utf8');
      const rule = parseRule(diskRaw);
      const authorityReview = reviewRuleAuthority(rule, profile, authorityTexts);
      const reusable = authoritiesValid && previousRules.find(
        (entry) => entry.source === 'project' && entry.projectPath === projectPath &&
          entry.raw === diskRaw && !entry.stale && sameAuthorityReview(entry.authorityReview, authorityReview) &&
          isCurrentEvaluation(entry.evaluation, snapshot)
      );
      if (reusable) {
        if (rules.some((entry) => entry.rule.id === reusable.rule.id)) {
          throw new Error(`Duplicate rule ID ${reusable.rule.id}.`);
        }
        rules.push({ ...reusable, diskRaw, filename });
        continue;
      }
      validateRuleSelectors(snapshot, rule);
      if (rules.some((entry) => entry.rule.id === rule.id)) throw new Error(`Duplicate rule ID ${rule.id}.`);
      rules.push({
        name,
        raw: diskRaw,
        diskRaw,
        rule,
        stale: !authoritiesValid,
        source: 'project',
        readOnly: true,
        projectPath,
        filename,
        authorityReview,
        evaluation: evaluateRule(snapshot, rule),
      });
    } catch (error) {
      errors.push(`${projectPath} — ${error.message}`);
      const good = previousRules.find(
        (entry) => entry.source === 'project' && entry.projectPath === projectPath
      );
      if (good && !rules.some((entry) => entry.rule.id === good.rule.id)) {
        rules.push({
          ...good,
          diskRaw: diskRaw ?? good.diskRaw ?? null,
          stale: true,
          evaluation: evaluateRule(snapshot, good.rule),
        });
      }
    }
  }

  return {
    present: true,
    profile,
    profilePath,
    rulesPath,
    profileRaw,
    authorityDocuments,
    rules,
    errors,
  };
}

export function parsePotetoProfile(text) {
  if (typeof text !== 'string' || !text.trim()) throw new PotetoProjectError(['Poteto profile is empty.']);
  if (Buffer.byteLength(text, 'utf8') > PROFILE_BYTES)
    throw new PotetoProjectError(['Poteto profile is larger than 64 KiB.']);
  let value;
  try {
    value = YAML.parse(text, { maxAliasCount: 0, prettyErrors: true });
  } catch (error) {
    throw new PotetoProjectError([`Invalid Poteto profile YAML: ${error.message}`]);
  }
  if (!record(value)) throw new PotetoProjectError(['Poteto profile must be a YAML object.']);
  const errors = [];
  if (value.schemaVersion !== 1) errors.push('schemaVersion must be 1.');
  const projectId = required(value.projectId, 'projectId', errors);
  if (projectId && !PROJECT_ID.test(projectId))
    errors.push('projectId must be a stable lowercase ID.');
  const authority = localPaths(value.authority ?? [], 'authority', errors);
  const agents = strings(value.agents ?? [], 'agents', errors);
  for (const agent of agents) if (!AGENTS.has(agent)) errors.push(`Unsupported agent adapter "${agent}".`);
  const ci = value.ci ?? 'advisory';
  if (!CI_MODES.has(ci)) errors.push('ci must be advisory, new, or all.');
  let scan;
  if (value.scan !== undefined) {
    if (!record(value.scan) || !Object.keys(value.scan).length ||
        Object.keys(value.scan).some(key => !['budgetMiB', 'maxFiles', 'scope'].includes(key) || value.scan[key] == null)) {
      errors.push('scan must specify budgetMiB, maxFiles or scope.');
    } else {
      try {
        const normalized = scanSettings(value.scan);
        scan = Object.fromEntries(Object.keys(value.scan).sort().map(key => [key, normalized[key]]));
      } catch (error) {
        errors.push(error.message);
      }
    }
  }
  const unknown = Object.keys(value).filter(
    (field) => !['schemaVersion', 'projectId', 'authority', 'agents', 'ci', 'scan'].includes(field)
  );
  for (const field of unknown) errors.push(`Unknown profile field "${field}".`);
  if (errors.length) throw new PotetoProjectError(errors);
  return {
    schemaVersion: 1,
    projectId,
    authority: [...new Set(authority)],
    agents: [...new Set(agents)],
    ci,
    ...(scan && { scan }),
  };
}

/** Return task-specific rule delivery for an existing or prospective path. */
export function instructionsForPath(snapshot, ruleEntries, requestedPath, task) {
  return instructionsForPaths(snapshot, ruleEntries, [requestedPath], task)[0];
}

export const MAX_INSTRUCTION_PATHS = 32;

export function instructionsForPaths(snapshot, ruleEntries, requestedPaths, task) {
  if (!POTETO_TASKS.includes(task)) {
    throw new PotetoProjectError([`task must be one of ${POTETO_TASKS.join(', ')}.`]);
  }
  if (!Array.isArray(requestedPaths) || !requestedPaths.length || requestedPaths.length > MAX_INSTRUCTION_PATHS)
    throw new PotetoProjectError([`Request 1 to ${MAX_INSTRUCTION_PATHS} paths per batch.`]);
  const paths = [...new Set(requestedPaths.map(normalizeRulePath))];
  const resolve = createRulePathResolver(snapshot);
  const resolveConflicts = createPathConflictResolver(snapshot,
    ruleEntries.filter(entry => !entry.stale).map(entry => entry.rule ?? entry));
  return paths.map(path => resolveInstructions(ruleEntries, path, task, resolve, resolveConflicts));
}

function resolveInstructions(ruleEntries, selectedPath, task, resolve, resolveConflicts) {
  const result = { path: selectedPath, task, matches: [], excluded: [], uncertain: [], skippedTask: [], conflicts: [] };
  const applicable = new Set();
  let fileId;
  for (const entry of ruleEntries) {
    const scope = resolve(entry.rule ?? entry, selectedPath);
    const rule = entry.rule ?? entry;
    const stale = Boolean(entry.stale);
    if (scope.status === 'not-applicable') continue;
    if (scope.status === 'applies' && !stale) {
      applicable.add(rule.id);
      fileId = scope.existingFileId;
    }
    const item = {
      ruleId: rule.id,
      title: rule.title,
      status: scope.status,
      reason: scope.reason,
      instruction: scope.status === 'applies' && !stale ? rule.instructions?.[task] ?? null : null,
      evidenceReferences: rule.evidence ?? [],
      authorityReview: entry.authorityReview ?? [],
      source: entry.source ?? 'unknown',
      stale,
      matchedBy: scope.matchedBy,
      excludedBy: scope.excludedBy,
    };
    if (stale) result.uncertain.push({ ...item, status: 'uncertain', reason: 'The last valid rule is stale and is advisory until its project file is repaired.' });
    else if (scope.status === 'excluded') result.excluded.push(item);
    else if (scope.status === 'uncertain') result.uncertain.push(item);
    else if (scope.status === 'applies' && item.instruction) result.matches.push(item);
    else if (scope.status === 'applies') result.skippedTask.push(item);
  }
  result.conflicts = resolveConflicts(applicable, fileId);
  for (const item of [...result.matches, ...result.skippedTask]) {
    const relevant = result.conflicts.filter(conflict => conflict.ruleIds.includes(item.ruleId));
    const otherIds = conflict => conflict.ruleIds.filter(id => id !== item.ruleId);
    item.conflictingRuleIds = relevant.filter(conflict => conflict.status !== 'potential').flatMap(otherIds);
    item.potentiallyConflictingRuleIds = relevant.filter(conflict => conflict.status === 'potential').flatMap(otherIds);
  }
  return result;
}

function recoverPrevious({ previous, profilePath, rulesPath, profileRaw, errors }) {
  if (!previous?.profile) {
    return { present: true, profile: null, profilePath, rulesPath, profileRaw, rules: [], errors };
  }
  return {
    present: true,
    profile: previous.profile,
    retained: true,
    profilePath,
    rulesPath,
    profileRaw,
    rules: (previous.rules ?? []).filter((entry) => entry.source === 'project').map((entry) => ({
      ...entry,
      stale: true,
    })),
    errors,
  };
}

async function optionalRuleNames(directory, errors) {
  try {
    const resolved = await realpath(directory);
    if (path.resolve(resolved) !== path.resolve(directory))
      throw new Error('Poteto rules directory must not be a symbolic link.');
    const names = await readdir(directory);
    for (const name of names.filter((item) => /\.ya?ml$/i.test(item) && !/^[a-zA-Z0-9_.-]+\.ya?ml$/i.test(item))) {
      errors.push(`.poteto/rules/${name} — Rule filename contains unsupported characters.`);
    }
    return names.filter((name) => /^[a-zA-Z0-9_.-]+\.ya?ml$/i.test(name)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    errors.push(`.poteto/rules — ${error.message}`);
    return [];
  }
}

async function assertLocalFile(root, filename, maxBytes, label) {
  const resolved = await realpath(filename);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error(`${label} must be a regular file inside the repository.`);
  }
  if (path.resolve(resolved) !== path.resolve(filename)) throw new Error(`${label} must not be a symbolic link.`);
  const info = await stat(filename);
  if (!info.isFile() || info.size > maxBytes) throw new Error(`${label} exceeds its supported size.`);
}

async function readAuthorityFile(root, filename, authority) {
  const label = `Authority document ${authority}`;
  await assertLocalFile(root, filename, 2 * 1024 * 1024, label);
  const bytes = await readFile(filename);
  if (bytes.includes(0)) throw new Error(`${label} is not a supported text file.`);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8 text.`);
  }
}

function contentFingerprint(text) {
  return `sha256:${createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex')}`;
}

export function authorityPassageFingerprint(text, startLine, endLine = startLine) {
  const lines = String(text).replaceAll('\r\n', '\n').split('\n');
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine)
    throw new TypeError('Authority passage lines are invalid.');
  if (startLine > lines.length || endLine > lines.length) return null;
  return contentFingerprint(lines.slice(startLine - 1, endLine).join('\n'));
}

function reviewRuleAuthority(rule, profile, texts) {
  return (rule.authority ?? []).map(citation => {
    const declared = profile.authority.includes(citation.path);
    const text = texts.get(citation.path);
    const currentFingerprint = typeof text === 'string'
      ? authorityPassageFingerprint(text, citation.startLine, citation.endLine)
      : null;
    const status = !declared ? 'undeclared' : !currentFingerprint ? 'missing' :
      currentFingerprint === citation.fingerprint ? 'current' : 'changed';
    return { ...citation, currentFingerprint, status };
  });
}

// Use the same declared documents and passage statuses for local and project rules.
export async function workspaceAuthorityReview(root, rule, profile, texts = new Map()) {
  const declared = profile ?? { authority: [] };
  for (const citation of rule.authority ?? []) {
    if (texts.has(citation.path) || !declared.authority.includes(citation.path)) continue;
    const filename = path.join(root, ...citation.path.split('/'));
    try {
      texts.set(citation.path, await readAuthorityFile(root, filename, citation.path));
    } catch {
      texts.set(citation.path, null);
    }
  }
  return reviewRuleAuthority(rule, declared, texts);
}

function sameAuthorityReview(left = [], right = []) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function messages(error) {
  return error instanceof PotetoProjectError ? error.errors : [error.message];
}

function required(value, field, errors) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${field} must be a non-empty string.`);
    return '';
  }
  return value.trim();
}

function strings(value, field, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${field} must be an array.`);
    return [];
  }
  return value.flatMap((item, index) => {
    if (typeof item !== 'string' || !item.trim()) {
      errors.push(`${field}[${index}] must be a non-empty string.`);
      return [];
    }
    return [item.trim()];
  });
}

function localPaths(value, field, errors) {
  return strings(value, field, errors).filter((item) => {
    const normalized = item.replaceAll('\\', '/');
    const safe = normalized === item && !path.posix.isAbsolute(item) &&
      !item.split('/').some((part) => part === '..' || part === '') && !/^[a-zA-Z]:/.test(item);
    if (!safe) errors.push(`${field} contains an unsafe repository-relative path: ${item}`);
    return safe;
  });
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
