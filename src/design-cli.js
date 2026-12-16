import { parseArgs } from 'node:util';
import { basename } from 'node:path';
import { open, writeFile } from 'node:fs/promises';
import { designFileText, MAX_DESIGN_BYTES, validateDesign } from './design/document.js';
import { validateDiagramDesign } from './design/diagram-document.js';
import { diagramChanges, diagramImplementationPrompt, diagramFollowUp } from './design/diagram-prompt.js';
import { buildDesignCatalog } from './server/design-context.js';
import { preparePotetoContext } from './server/poteto-program.js';
import { assessmentContextFingerprint, compareDesigns, designAction } from './server/design-review.js';
import { verificationCheckpoint } from './design/checkpoint.js';
const commands = {
  show: 'show FILE', validate: 'validate FILE', compare: 'compare FILE ALTERNATIVE',
  diff: 'diff FILE --repo CHECKOUT [--confirm-repository]', verify: 'verify FILE --repo CHECKOUT [--record NEW.cthru.json] [--confirm-repository]',
  prompt: 'prompt FILE --repo CHECKOUT [--purpose investigation|implementation|follow-up] [--text] [--confirm-repository]',
  attach: 'attach FILE RESULT.json --repo CHECKOUT --out NEW.cthru.json [--replace] [--confirm-repository]',
  'remove-result': 'remove-result FILE RESULT-ID --out NEW.cthru.json',
};
const bad = message => Object.assign(new Error(message), { code: 'DESIGN_INVALID', exitCode: 2 });

async function readJson(file) {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_DESIGN_BYTES) throw bad('Choose a regular JSON file under 2 MiB.');
    const buffer = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const result = await handle.read(buffer, count, buffer.length - count, count);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    if (count !== info.size) throw bad('The file changed during reading. Try again.');
    return JSON.parse(buffer.toString('utf8', 0, count).replace(/^\uFEFF/, ''));
  } finally { await handle.close(); }
}

async function saveCopy(file, doc) {
  if (!file?.toLowerCase().endsWith('.cthru.json')) throw bad('Supply a new .cthru.json output filename.');
  await writeFile(file, designFileText(doc), { flag:'wx' });
}

export async function runDesignCli(argv) {
  const [command, ...args] = argv;
  if (!command || ['help','--help'].includes(command) || args.includes('--help'))
    return { commands, scanOptions: ['--budget-mib 1..512','--scope GLOB (repeatable)'],
      diagrams:'.diagram.cthru.json supports show, validate, diff, verify and prompt (implementation or follow-up). Checks are read-only.' };
  if (!Object.hasOwn(commands,command)) throw bad('Unknown design command. Use design help.');
  const { values, positionals } = parseArgs({ args, allowPositionals:true, options:{
    repo:{type:'string'}, purpose:{type:'string'}, text:{type:'boolean'}, record:{type:'string'},
    out:{type:'string'}, 'budget-mib':{type:'string'}, scope:{type:'string',multiple:true},
    'confirm-repository':{type:'boolean'}, replace:{type:'boolean'},
  }});
  if (positionals.length !== (['compare','attach','remove-result'].includes(command) ? 2 : 1)) throw bad(commands[command]);
  const input = await readJson(positionals[0]);
  const diagram = input?.format === 'cthru-diagram';
  const doc = diagram ? validateDiagramDesign(input) : validateDesign(input);
  if (command === 'validate') return {valid:true, id:doc.id, revision:doc.revision, status:doc.status};
  if (command === 'show') return doc;
  if (diagram && (values.record || !['diff','verify','prompt'].includes(command) ||
      (values.purpose && !['implementation','follow-up'].includes(values.purpose))))
    throw bad('For diagram files, use show, validate, diff, verify or prompt with implementation or follow-up. Verification leaves the file unchanged.');
  if (command === 'compare') return compareDesigns(doc, await readJson(positionals[1]));
  if (command === 'remove-result') {
    const before = doc.agentResults.length;
    doc.agentResults = doc.agentResults.filter(item => item.id !== positionals[1]);
    if (doc.agentResults.length === before) throw bad('The design does not contain that agent result ID.');
    doc.updatedAt = new Date().toISOString();
    await saveCopy(values.out, doc);
    return { saved:values.out, designId:doc.id, removedResultId:positionals[1] };
  }
  const context = await preparePotetoContext('design', values.repo || '.', {
    ...(values['budget-mib'] && {budgetMiB:Number(values['budget-mib'])}), ...(values.scope && {scope:values.scope}),
  });
  if (diagram) {
    const {verifyDiagram} = await import('./server/diagram-review.js');
    const report = await verifyDiagram(doc,context,{confirmRepository:values['confirm-repository']});
    if (command === 'diff') return {...report,differences:diagramChanges(doc)};
    if (command === 'verify') return report;
    const prompt = values.purpose === 'follow-up' ? diagramFollowUp(doc,report) : diagramImplementationPrompt(doc,report);
    return values.text ? prompt + '\n' : {...report,prompt};
  }
  const catalog = await buildDesignCatalog(context);
  const report = designAction(doc, catalog, command === 'prompt' ? values.purpose || 'implementation' : null,
    basename(positionals[0]), { confirmRepository: values['confirm-repository'] === true });
  if (command === 'diff') return {
    ...report,
    differences: {
      proposedModules: doc.modules,
      requestedChanges: doc.changes,
      originalReferences: doc.baseline.refs,
    },
  };
  if (command === 'prompt') return values.text ? report.prompt + '\n' : report;
  if (command === 'attach') {
    const result = await readJson(positionals[1]);
    if (result.designId !== doc.id || result.designRevision !== doc.revision ||
      result.designFingerprint !== report.designFingerprint || result.snapshotRevision !== catalog.snapshotRevision ||
      (catalog.stateRevision != null && result.stateRevision !== catalog.stateRevision))
      throw bad('The agent response belongs to a different design revision or source snapshot. Generate a fresh request.');
    if (!report.reconciliation.compatible) throw bad('The repository does not match the design.');
    const existingIndex = doc.agentResults.findIndex(item => item.id === result.id);
    if (existingIndex >= 0 && !values.replace) throw bad('This agent result ID already exists. Use --replace to supersede it.');
    const { designId, ...entry } = result;
    for (const key of ['stateRevision', 'designFingerprint', 'purpose', 'source', 'author', 'summary'])
      if (entry[key] == null) delete entry[key];
    if (entry.requirementId && !report.results.some(item => item.id === entry.requirementId))
      throw bad('The agent result names an unknown requirement.');
    if (entry.kind === 'assessment' && (!entry.requirementId || !entry.evidence?.length))
      throw bad('An assessment needs a requirement ID and supporting source ranges.');
    if (entry.kind === 'assessment') {
      entry.ruleIds ??= [];
      if (!Array.isArray(entry.ruleIds) || entry.ruleIds.some(id => typeof id !== 'string'))
        throw bad('Assessment ruleIds must be an array of Poteto rule IDs.');
      const availableRules = new Set((catalog.rules ?? []).map(rule => rule.id));
      const missingRule = entry.ruleIds.find(id => !availableRules.has(id));
      if (missingRule) throw bad(`The assessment relies on unavailable Poteto rule ${missingRule}.`);
    }
    for (const ref of entry.evidence || []) {
      const file = context.snapshot.files.find(f => f.id === ref.fileId);
      if (!Number.isInteger(file?.lineCount) || ref.endLine > file.lineCount || !Number.isSafeInteger(ref.startLine) ||
        !Number.isSafeInteger(ref.endLine) || ref.startLine < 1 || ref.endLine < ref.startLine)
        throw bad('Agent evidence must refer to a source range in the current snapshot.');
    }
    if (entry.kind === 'assessment')
      entry.assessmentFingerprint = assessmentContextFingerprint(doc, entry, catalog);
    if (existingIndex >= 0) doc.agentResults.splice(existingIndex, 1, entry);
    else doc.agentResults.push(entry);
    doc.updatedAt = new Date().toISOString();
    await saveCopy(values.out, doc);
    return { saved:values.out, designId, resultId:entry.id };
  }
  if (command === 'verify' && values.record) {
    if (!report.reconciliation.compatible) throw bad('The repository does not match the design.');
    doc.verification = verificationCheckpoint(doc, report);
    doc.updatedAt = new Date().toISOString();
    await saveCopy(values.record, doc);
  }
  return report;
}
