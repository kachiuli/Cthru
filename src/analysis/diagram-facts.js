import { createHash } from 'node:crypto';
import path from 'node:path';
import ts from 'typescript';
import YAML from 'yaml';

const MAX_SOURCE_LENGTH = 2 * 1024 * 1024;
const MAX_NODES = 160;
const MAX_EDGES = 240;
const MAX_AST_VISITS = 50_000;
const MAX_ACTIVITY_DEPTH = 24;
const MAX_DIAGRAMS = 40;

function scriptKind(filename) {
  const extension = path.extname(filename).toLowerCase();
  return extension === '.tsx' ? ts.ScriptKind.TSX
    : extension === '.jsx' ? ts.ScriptKind.JSX
      : extension === '.js' || extension === '.mjs' || extension === '.cjs' ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
}

function parsedSource(file, text) {
  return ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true, scriptKind(file.path));
}

function lines(source, node) {
  return {
    fileId: source.file.id,
    startLine: source.ast.getLineAndCharacterOfPosition(node.getStart(source.ast)).line + 1,
    endLine: source.ast.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
  };
}

function stablePart(value) {
  const text = String(value);
  const encoded = encodeURIComponent(text);
  // A long common path can consume the entire prefix before the function name.
  return encoded.length <= 180 ? encoded : 'sha256-' + createHash('sha256').update(text).digest('hex');
}

function symbolFor(source, node, name, kinds = []) {
  const location = lines(source, node);
  const candidates = (source.symbolsByLine.get(location.startLine) ?? []).filter(symbol =>
    !source.claimedSymbols.has(symbol.id) &&
    (!kinds.length || kinds.includes(symbol.kind))
  );
  const symbol = candidates.find(symbol => symbol.name === name && symbol.endLine === location.endLine)
    ?? candidates.find(symbol => symbol.name === name);
  if (symbol) source.claimedSymbols.add(symbol.id);
  return symbol;
}

function diagram(source, kind, id, title, nodes, edges, notes = []) {
  if (!nodes.length || nodes.length > MAX_NODES || edges.length > MAX_EDGES) return null;
  return {
    id: `diagram:${kind}:${stablePart(source.file.path)}:${stablePart(id)}`,
    title,
    kind,
    nodes,
    edges,
    notes,
  };
}

function memberLabel(member, sourceFile) {
  const has = kind => member.modifiers?.some(modifier => modifier.kind === kind);
  const isPrivate = has(ts.SyntaxKind.PrivateKeyword) || (member.name && ts.isPrivateIdentifier(member.name));
  const parts = [isPrivate ? '-' : has(ts.SyntaxKind.ProtectedKeyword) ? '#' : '+'];
  if (has(ts.SyntaxKind.StaticKeyword)) parts.push('static');
  if (has(ts.SyntaxKind.ReadonlyKeyword)) parts.push('readonly');
  if (has(ts.SyntaxKind.AccessorKeyword)) parts.push('accessor');
  if (ts.isGetAccessorDeclaration(member)) parts.push('get');
  if (ts.isSetAccessorDeclaration(member)) parts.push('set');

  let name = member.name ? safeNodeText(member.name, sourceFile) : '';
  if (ts.isConstructorDeclaration(member)) name = 'constructor';
  if (ts.isConstructSignatureDeclaration(member)) name = 'new ';
  if (!name && !member.parameters) return '';
  if (member.questionToken) name += '?';
  if (member.typeParameters)
    name += '<' + member.typeParameters.map(type => safeNodeText(type, sourceFile)).join(', ') + '>';
  if (member.parameters) {
    const parameters = member.parameters.map(p => safeParameterText(p, sourceFile)).join(', ');
    name += ts.isIndexSignatureDeclaration(member) ? `[${parameters}]` : `(${parameters})`;
  }
  if (member.type) name += ': ' + safeNodeText(member.type, sourceFile);
  return [...parts, name].join(' ');
}

function classDiagrams(source) {
  const declarations = source.ast.statements.filter(statement =>
    ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
  );
  if (!declarations.length || declarations.length > MAX_NODES / 2) return [];
  const nodes = [];
  const edges = [];
  const byName = new Map();
  for (const [index, declaration] of declarations.entries()) {
    const name = declaration.name?.text ?? 'default';
    const id = `type:${stablePart(name)}:${index}`;
    const symbol = symbolFor(source, declaration, name, [ts.isClassDeclaration(declaration) ? 'class' : 'interface']);
    const members = declaration.members.slice(0, 80).map(member => memberLabel(member, source.ast)).filter(Boolean);
    nodes.push({
      id,
      label: name,
      kind: ts.isClassDeclaration(declaration) ? 'class' : 'interface',
      members,
      ...(declaration.members.length > 80 && {detail:`${declaration.members.length - 80} more members omitted`}),
      ...(symbol && {refId:symbol.id}),
      evidence: [lines(source, declaration)],
    });
    byName.set(name, id);
  }
  const external = new Map();
  const endpoint = (name, evidenceNode) => {
    if (byName.has(name)) return byName.get(name);
    if (!external.has(name)) {
      const id = `external:${stablePart(name)}`;
      external.set(name, id);
      nodes.push({
        id,
        label:name,
        kind:'external-type',
        detail:'Referenced here. Its declaration kind has not been verified in this file.',
        evidence:[lines(source, evidenceNode)],
      });
    }
    return external.get(name);
  };
  for (const [index, declaration] of declarations.entries()) {
    for (const clause of declaration.heritageClauses ?? []) {
      for (const [heritageIndex, type] of clause.types.entries()) {
        const targetName = safeNodeText(type.expression,source.ast);
        const label = clause.token === ts.SyntaxKind.ImplementsKeyword ? 'implements' : 'extends';
        edges.push({
          id:`heritage:${index}:${label}:${heritageIndex}`,
          source:nodes[index].id,
          target:endpoint(targetName, type),
          label,
          kind:label,
          evidence:[lines(source, type)],
        });
      }
    }
  }
  const result = diagram(source, 'class', 'file', `Classes in ${source.file.path}`, nodes, edges, [
    'Shows declarations and explicit inheritance in this file. Types declared elsewhere are context nodes.',
    'Member types do not establish runtime object relationships.',
  ]);
  return result ? [result] : [];
}

const handlerMethods = new Set([
  'get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'use',
  'on', 'once', 'subscribe', 'handle', 'addEventListener',
]);

// The scanner and diagram picker must agree on which callbacks are handlers.
// Source lines alone cannot distinguish two different arrows on the same line.
export function handlerName(node) {
  const call = node.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(node)) return null;
  const method = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text :
    ts.isIdentifier(call.expression) ? call.expression.text : '';
  if (!handlerMethods.has(method)) return null;
  const first = call.arguments[0];
  const operation = ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : '';
  return method + (operation ? ' ' + operation : '') + ' handler';
}

function functionEntries(source) {
  const result = [];
  const pending = [source.ast];
  let visits = 0;
  while (pending.length && visits++ < MAX_AST_VISITS) {
    const node = pending.pop();
    let body = null;
    let name = '';
    let kinds = [];
    if (ts.isFunctionDeclaration(node) && node.body) {
      body = node.body;
      name = node.name?.text ?? 'default';
      kinds = ['function'];
    } else if (ts.isMethodDeclaration(node) && node.body) {
      body = node.body;
      name = safeNodeText(node.name,source.ast);
      kinds = ['method'];
    } else if (ts.isConstructorDeclaration(node) && node.body) {
      body = node.body;
      name = 'constructor';
      kinds = ['constructor'];
    } else if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) ||
        ts.isPropertyAssignment(node) || ts.isExportAssignment(node)) {
      const value = ts.isExportAssignment(node) ? node.expression : node.initializer;
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
        body = value.body;
        name = ts.isExportAssignment(node) ? (node.isExportEquals ? 'export=' : 'default') : safeNodeText(node.name,source.ast);
        kinds = [ts.isArrowFunction(value) ? 'arrow' : 'function'];
      }
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      name = handlerName(node);
      if (name) {
        body = node.body;
        kinds = ['handler'];
      }
    }
    if (body) {
      const symbol = symbolFor(source, node, name, kinds);
      result.push({node, body, name, symbol});
    }
    const children = [];
    ts.forEachChild(node, child => { children.push(child); });
    pending.push(...children.reverse());
  }
  return result;
}

function redactSourceText(value) {
  return value
    .replace(/https?:\/\/[^\s'"`)]+/gi, '[url]')
    .replace(/\b(password|passwd|secret|token|api[_-]?key|authorization)\b\s*[:=]\s*(['"`])[^'"`]*\2/gi,
      '$1 = [redacted]');
}

function privateLiteral(node) {
  // Keep ordinary numeric comparisons and arithmetic legible in flowcharts.
  if (ts.isNumericLiteral(node) && ts.isBinaryExpression(node.parent) && node.text.length <= 4) {
    const op = node.parent.operatorToken.kind;
    if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) return false;
  }
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) || node.kind === ts.SyntaxKind.JsxText;
}

// Diagram files and SVG exports are portable. Keep useful identifiers and
// operators while hiding strings, argument values and initializer data.
function safeNodeText(node, sourceFile) {
  const parts = [];
  let cursor = node.getStart(sourceFile);
  function visit(current) {
    if (privateLiteral(current)) {
      parts.push(sourceFile.text.slice(cursor,current.getStart(sourceFile)), '[value]');
      cursor = current.getEnd();
      return;
    }
    ts.forEachChild(current, visit);
  }
  visit(node);
  parts.push(sourceFile.text.slice(cursor,node.getEnd()));
  return redactSourceText(parts.join('').replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' '));
}

function safeParameterText(parameter, sourceFile) {
  const modifiers = (parameter.modifiers ?? []).map(modifier => safeNodeText(modifier,sourceFile)).join(' ');
  const name = (parameter.dotDotDotToken ? '...' : '') + safeNodeText(parameter.name,sourceFile);
  return [modifiers,name].filter(Boolean).join(' ') +
    (parameter.questionToken ? '?' : '') +
    (parameter.type ? ': ' + safeNodeText(parameter.type,sourceFile) : '') +
    (parameter.initializer ? ' = [default]' : '');
}

function statementLabel(statement, sourceFile) {
  if (ts.isExpressionStatement(statement)) return safeNodeText(statement.expression,sourceFile);
  if (ts.isVariableStatement(statement)) return safeNodeText(statement.declarationList,sourceFile);
  if (ts.isThrowStatement(statement)) return `Throw ${safeNodeText(statement.expression,sourceFile)}`;
  if (ts.isReturnStatement(statement)) return statement.expression
    ? `Return ${safeNodeText(statement.expression,sourceFile)}` : 'Return';
  if (ts.isBreakStatement(statement)) return 'Break';
  return ts.SyntaxKind[statement.kind].replace(/Statement$/, '');
}

// A break in a nested loop or switch belongs to that construct. Comments
// and string literals mentioning jumps have no effect on control flow.
function canExpandLoop(body) {
  const pending = [body];
  let visits = 0;
  while (pending.length) {
    const node = pending.pop();
    if (++visits > MAX_AST_VISITS || ts.isBreakStatement(node) ||
        (ts.isContinueStatement(node) && node.label)) return false;
    if (ts.isFunctionLike(node) || ts.isIterationStatement(node, false) || ts.isSwitchStatement(node)) continue;
    ts.forEachChild(node, child => { pending.push(child); });
  }
  return true;
}

// Keep compound steps compact. Only remove the successor when every entry
// into the statement must leave the function, including through finally.
function compactCompletion(statement, depth = 0) {
  if (depth > MAX_ACTIVITY_DEPTH) return 'uncertain';
  const child = node => compactCompletion(node, depth + 1);
  function sequence(statements) {
    let fallthrough = 'next';
    for (const item of statements) {
      const outcome = child(item);
      if (outcome === 'exit' || outcome === 'uncertain') return outcome;
      if (outcome === 'conditional') fallthrough = 'conditional';
    }
    return fallthrough;
  }
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return 'exit';
  if (ts.isBlock(statement)) return sequence(statement.statements);
  if (ts.isIfStatement(statement)) {
    const yes = child(statement.thenStatement);
    const no = statement.elseStatement ? child(statement.elseStatement) : 'next';
    if (yes === no) return yes;
    // A conditional return or throw cannot cancel a pending exit in finally.
    return yes === 'uncertain' || no === 'uncertain' ? 'uncertain' : 'conditional';
  }
  if (ts.isSwitchStatement(statement)) {
    const clauses = statement.caseBlock.clauses;
    if (!clauses.some(ts.isDefaultClause)) return 'uncertain';
    // A case can also reach a later case's guaranteed exit by falling through.
    for (let i = clauses.length - 1; i >= 0; i--) {
      const outcome = sequence(clauses[i].statements);
      if (outcome === 'uncertain' || (i === clauses.length - 1 && outcome !== 'exit')) return 'uncertain';
    }
    return 'exit';
  }
  if (ts.isTryStatement(statement)) {
    const cleanup = statement.finallyBlock ? child(statement.finallyBlock) : 'next';
    if (cleanup === 'exit' || cleanup === 'uncertain') return cleanup;
    const body = child(statement.tryBlock);
    if (statement.catchClause && child(statement.catchClause.block) !== body) return 'uncertain';
    return body === 'next' ? cleanup : body;
  }
  if (ts.isDoStatement(statement) && child(statement.statement) === 'exit') return 'exit';
  if (ts.isIterationStatement(statement, false) || ts.isBreakStatement(statement) ||
      ts.isContinueStatement(statement) || ts.isLabeledStatement(statement) || ts.isWithStatement(statement))
    return 'uncertain';
  return 'next';
}

function activityDiagram(source, entry) {
  const nodes = [];
  const edges = [];
  let sequence = 0;
  let truncated = false;
  let collapsedLoop = false;
  const nextId = prefix => `${prefix}:${sequence++}`;
  const start = nextId('start');
  const end = nextId('end');
  const evidence = [lines(source, entry.node)];
  nodes.push({id:start,label:'Start',kind:'start',refId:entry.symbol?.id,evidence});
  nodes.push({id:end,label:'End',kind:'end',refId:entry.symbol?.id,evidence});
  const connect = (sources, target, label = '') => {
    for (const sourceId of sources) {
      if (edges.length >= MAX_EDGES) {
        truncated = true;
        break;
      }
      edges.push({
        id:nextId('flow'), source:sourceId, target, label, kind:'flow',
        evidence:nodes.find(node => node.id === target)?.evidence ?? evidence,
      });
    }
  };
  function walk(statements, incoming, incomingLabel = '', depth = 0, loopId) {
    let current = incoming.map((id, index) => ({id, label:index === 0 ? incomingLabel : ''}));
    if (depth > MAX_ACTIVITY_DEPTH) {
      truncated = true;
      return current;
    }
    for (const statement of statements) {
      if (!current.length) break;
      if (nodes.length >= MAX_NODES - 1 || edges.length >= MAX_EDGES - 2) {
        truncated = true;
        break;
      }
      if (ts.isContinueStatement(statement) && loopId && !statement.label) {
        for (const item of current) connect([item.id], loopId, item.label || 'Next iteration');
        return [];
      }
      if (ts.isIfStatement(statement)) {
        const id = nextId('decision');
        nodes.push({
          id, label:safeNodeText(statement.expression,source.ast), kind:'decision',
          refId:entry.symbol?.id, evidence:[lines(source, statement.expression)],
        });
        for (const item of current) connect([item.id], id, item.label);
        const thenStatements = ts.isBlock(statement.thenStatement)
          ? [...statement.thenStatement.statements] : [statement.thenStatement];
        const thenEnds = walk(thenStatements, [id], 'Yes', depth + 1, loopId);
        const elseStatements = statement.elseStatement
          ? ts.isBlock(statement.elseStatement) ? [...statement.elseStatement.statements] : [statement.elseStatement]
          : [];
        const elseEnds = elseStatements.length ? walk(elseStatements, [id], 'No', depth + 1, loopId) : [{id,label:'No'}];
        current = [...thenEnds, ...elseEnds];
        continue;
      }
      const loop = ts.isIterationStatement(statement, false) && !ts.isDoStatement(statement);
      if (loop && canExpandLoop(statement.statement)) {
        const iterable = ts.isForOfStatement(statement) || ts.isForInStatement(statement);
        const test = ts.isForStatement(statement) ? statement.condition : statement.expression;
        const unconditional = !iterable && (!test || ts.skipParentheses(test).kind === ts.SyntaxKind.TrueKeyword);
        let expression = test ? safeNodeText(test, source.ast) : 'for (;;)';
        if (iterable) {
          const mode = statement.awaitModifier ? 'for await' : 'for';
          const operator = ts.isForOfStatement(statement) ? 'of' : 'in';
          expression = `${mode} (${safeNodeText(statement.initializer, source.ast)} ${operator} ${expression})`;
        }
        const id = nextId('decision');
        nodes.push({id,label:expression,kind:'decision',refId:entry.symbol?.id,evidence:[lines(source, statement)]});
        for (const item of current) connect([item.id], id, item.label);
        const body = ts.isBlock(statement.statement) ? [...statement.statement.statements] : [statement.statement];
        const bodyEnds = walk(body, [id], 'Repeat', depth + 1, id);
        for (const item of bodyEnds) connect([item.id], id, item.label || 'Next iteration');
        current = unconditional ? [] : [{id,label:'Done'}];
        continue;
      }
      if (loop) collapsedLoop = true;
      const id = nextId('step');
      nodes.push({
        id,
        label:statementLabel(statement, source.ast).slice(0, 240),
        kind:'activity',
        refId:entry.symbol?.id,
        evidence:[lines(source, statement)],
      });
      for (const item of current) connect([item.id], id, item.label);
      const completion = compactCompletion(statement);
      if (completion === 'exit') {
        const label = ts.isThrowStatement(statement) ? 'Error' : ts.isReturnStatement(statement) ? '' : 'Exit';
        connect([id], end, label);
        current = [];
      } else {
        current = [{id,label:completion === 'next' ? '' : 'May continue'}];
      }
    }
    return current;
  }
  const fallthrough = ts.isBlock(entry.body) ? walk(entry.body.statements, [start]) : [];
  if (!ts.isBlock(entry.body)) {
    const id = nextId('step');
    nodes.push({id, label:'Return ' + safeNodeText(entry.body,source.ast).slice(0,240),
      kind:'step', refId:entry.symbol?.id, evidence:[lines(source,entry.body)]});
    connect([start],id);
    connect([id],end);
  }
  for (const item of fallthrough) connect([item.id], end, item.label);
  const visible = edges.some(edge => edge.target === end) ? nodes : nodes.filter(node => node.id !== end);
  const identity = entry.symbol?.id ?? `${entry.name}:${lines(source, entry.node).startLine}`;
  const result = diagram(source, 'activity', identity, `Activity · ${entry.name}`, visible, edges, [
    'Control flow is derived from this function body. Calls are steps, without assuming what another function does.',
    'If/else and common loops are expanded. Other compound statements remain source-linked steps.',
    ...(collapsedLoop ? ['Some loops remain single steps. Check the source for jumps and possible exits.'] : []),
    'Exceptions raised inside called functions and asynchronous scheduling are outside this diagram.',
    ...(truncated ? ['The diagram stopped at its control-flow size or nesting limit.'] : []),
  ]);
  return result;
}

function activityDiagrams(source, symbolId) {
  const entries = functionEntries(source).filter(entry => !symbolId || entry.symbol?.id === symbolId);
  const limited = entries.length > MAX_DIAGRAMS;
  const diagrams = entries.slice(0, MAX_DIAGRAMS)
    .map(entry => activityDiagram(source, entry))
    .filter(Boolean);
  if (limited) {
    for (const item of diagrams)
      item.notes.push(`Only the first ${MAX_DIAGRAMS} functions are shown. Select a function for its exact diagram.`);
  }
  return diagrams;
}

function literalValue(node) {
  const value = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isNumericLiteral(node) ? node.text
    : node.kind === ts.SyntaxKind.TrueKeyword ? 'true'
      : node.kind === ts.SyntaxKind.FalseKeyword ? 'false' : null;
  if (value === null || value.length > 80 || /^https?:\/\//i.test(value)) return null;
  return value;
}

function stateTypeDeclarations(sourceFile) {
  const declarations = new Map();
  for (const statement of sourceFile.statements.slice(0, MAX_AST_VISITS)) {
    if (!ts.isTypeAliasDeclaration(statement) && !ts.isInterfaceDeclaration(statement)) continue;
    const name = statement.name.text;
    declarations.set(name, declarations.has(name) ? null : statement);
  }
  return declarations;
}

function stateKey(node) {
  const value = literalValue(node);
  if (value === null) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return 'string:' + value;
  if (ts.isNumericLiteral(node)) return 'number:' + value;
  return 'boolean:' + value;
}

// Only expose directly exported literal unions. A reference to another
// name in the imported module must never bind to a type in the caller.
function importedStateEvidence(declarations, sources) {
  const evidence = new Map();
  for (const {file, text, bindings} of sources) {
    const ast = parsedSource(file, text);
    if (ast.parseDiagnostics.length) continue;
    const types = stateTypeDeclarations(ast);
    for (const {local, imported} of bindings) {
      const alias = types.get(imported);
      if (!alias || declarations.has(local) || !ts.isTypeAliasDeclaration(alias) ||
          !alias.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
          !ts.isUnionTypeNode(alias.type) || !alias.type.types.every(ts.isLiteralTypeNode)) continue;
      declarations.set(local,alias);
      evidence.set(alias,lines({file,ast},alias));
    }
  }
  return evidence;
}

// Closed input and output types can rule out a return-shaped transition.
// Unresolved, recursive or open types leave the existing heuristic in place.
function closedStateDomain(type, field, owner, declarations, imported) {
  const values = new Set();
  const evidence = new Set();
  let visits = 0;
  function collect(type, field, depth = 0) {
    if (!type || depth > 12 || ++visits > MAX_NODES * 4) return false;
    if (ts.isParenthesizedTypeNode(type)) return collect(type.type, field, depth + 1);
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const name = type.typeName.text;
      const declaration = declarations.get(name);
      if (!declaration || declaration.typeParameters || type.typeArguments ||
          owner.typeParameters?.some(p => p.name.text === name)) return false;
      if (imported.has(declaration)) evidence.add(imported.get(declaration));
      const target = ts.isTypeAliasDeclaration(declaration) ? declaration.type : declaration;
      return collect(target, field, depth + 1);
    }
    if (field !== undefined) {
      if (!ts.isTypeLiteralNode(type) && !ts.isInterfaceDeclaration(type)) return false;
      const matches = type.members.filter(m => ts.isPropertySignature(m) &&
        (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text === field);
      return matches.length === 1 && collect(matches[0].type, undefined, depth + 1);
    }
    if (ts.isUnionTypeNode(type)) return type.types.every(t => collect(t, undefined, depth + 1));
    if (!ts.isLiteralTypeNode(type)) return false;
    const key = stateKey(type.literal);
    if (key === null) return false;
    values.add(key);
    return values.size <= MAX_NODES;
  }
  return collect(type, field) ? {values, evidence:[...evidence]} : null;
}

function stateSwitchDomain(expression, owner, declarations, imported) {
  const value = ts.skipParentheses(expression);
  const property = ts.isPropertyAccessExpression(value) ? value.name.text : undefined;
  const subject = property === undefined ? value : value.expression;
  if (!ts.isIdentifier(subject)) return null;
  const parameter = owner.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === subject.text);
  return closedStateDomain(parameter?.type, property, owner, declarations, imported);
}

function* stateCaseStatements(statements, depth = 0) {
  for (const statement of statements) {
    if (ts.isBlock(statement) && depth < 12) yield* stateCaseStatements(statement.statements, depth + 1);
    else yield statement;
  }
}

function stateSwitchNodes(entry) {
  const switches = [];
  const pending = [entry.body];
  let visits = 0;
  while (pending.length && visits++ < MAX_AST_VISITS) {
    const node = pending.pop();
    if (ts.isFunctionLike(node)) continue;
    if (ts.isSwitchStatement(node)) {
      switches.push(node);
      continue;
    }
    const children = [];
    ts.forEachChild(node, child => { children.push(child); });
    pending.push(...children.reverse());
  }
  return switches;
}

function statePattern(node, owner, typeDeclarations, imported) {
  const expression = node.expression.getText();
  const selected = expression.trim().split('.').at(-1) ?? '';
  // A formatter can switch on event.type or event.kind and return any text.
  // Only a state-specific name supports a return to a previously unseen state.
  const stateCue = /^(?:state|status|phase|stage|step|mode|lifecycle)$/i.test(selected) ||
    /(?:State|Status|Phase|Stage|Step|Mode|Lifecycle)$/.test(selected);
  const discriminator = /^(?:kind|type|discriminant)$/i.test(selected) ||
    /(?:Kind|Type|Discriminant)$/.test(selected);
  const clauses = node.caseBlock.clauses.filter(ts.isCaseClause);
  if (clauses.length > MAX_NODES) return null;
  const switchDomain = stateSwitchDomain(node.expression, owner, typeDeclarations, imported);
  const returnDomain = closedStateDomain(owner.type, undefined, owner, typeDeclarations, imported);
  const returnCompatible = !switchDomain || !returnDomain ||
    [...returnDomain.values].every(value => switchDomain.values.has(value));
  const caseLabels = new Set(clauses
    .map(clause => stateKey(clause.expression))
    .filter(value => value !== null));

  function* steps(clause) {
    for (const statement of stateCaseStatements(clause.statements)) {
      if (ts.isThrowStatement(statement) || ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) return;
      if (ts.isReturnStatement(statement)) {
        if (!returnCompatible || !statement.expression) return;
        const key = stateKey(statement.expression);
        if (key === null) return;
        const returnEvidence = caseLabels.has(key) ? 'observed'
          : stateCue && switchDomain?.values.has(key) ? 'domain'
          : stateCue && !switchDomain ? 'unknown' : '';
        if (returnEvidence) yield {statement, value:statement.expression, returnEvidence};
        return;
      }
      if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
      const {left, operatorToken, right} = statement.expression;
      if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || left.getText() !== expression) continue;
      const key = stateKey(right);
      if (key === null || !(stateCue || discriminator || caseLabels.has(key))) return;
      yield {statement, value:right, returnEvidence:''};
    }
  }
  return {clauses, switchDomain, steps};
}

// Reuse the on-demand transition rules, stopping at the first drawable
// step. Imported types are checked later, during snapshot-aware source reads.
export function stateSourceFilter(ast) {
  let declarations;
  const imported = new Map();
  return node => {
    const owner = ts.findAncestor(node, ts.isFunctionLike);
    if (!owner || /(?:password|passwd|secret|token|api[_-]?key|authorization)/i.test(node.expression.getText())) return false;
    declarations ??= stateTypeDeclarations(ast);
    const pattern = statePattern(node, owner, declarations, imported);
    return pattern?.clauses.some(clause => stateKey(clause.expression) !== null && !pattern.steps(clause).next().done);
  };
}

function stateDiagrams(source, symbolId, typeSources) {
  const diagrams = [];
  let truncated = false;
  const typeDeclarations = stateTypeDeclarations(source.ast);
  const imported = importedStateEvidence(typeDeclarations, typeSources);
  entryLoop: for (const entry of functionEntries(source).filter(item => !symbolId || item.symbol?.id === symbolId)) {
    const identity = entry.symbol?.id ?? `${entry.name}:${lines(source, entry.node).startLine}`;
    const switches = stateSwitchNodes(entry).map(node => {
      const expression = node.expression.getText(source.ast);
      const startLine = lines(source, node).startLine;
      return {node, expression, baseIdentity:`${identity}:${expression}:${startLine}`};
    }).filter(item => !/(?:password|passwd|secret|token|api[_-]?key|authorization)/i.test(item.expression));
    const titleCounts = new Map(), identityCounts = new Map(), titleOccurrences = new Map();
    for (const item of switches) {
      titleCounts.set(item.expression, (titleCounts.get(item.expression) ?? 0) + 1);
      identityCounts.set(item.baseIdentity, (identityCounts.get(item.baseIdentity) ?? 0) + 1);
    }
    for (const {node, expression, baseIdentity} of switches) {
      const occurrence = (titleOccurrences.get(expression) ?? 0) + 1;
      titleOccurrences.set(expression, occurrence);
      const titleCount = titleCounts.get(expression);
      const titleQualifier = titleCount > 1 ? ` · switch ${occurrence} of ${titleCount}` : '';
      const diagramIdentity = identityCounts.get(baseIdentity) > 1
        ? `switch:${node.getStart(source.ast)}:${baseIdentity}` : baseIdentity;
      const pattern = statePattern(node, entry.body.parent, typeDeclarations, imported);
      if (!pattern) continue;
      const {clauses, switchDomain, steps} = pattern;
      const states = new Map();
      const stateKeysByLabel = new Map();
      const transitions = [];
      let inferredReturns = false;
      let uncertainReturns = false;
      const stateLabel = (key, label) => {
        if ((stateKeysByLabel.get(label)?.size ?? 0) < 2) return label;
        const kind = key.slice(0, key.indexOf(':'));
        return kind === 'string' ? `${JSON.stringify(label)} (string)` : `${label} (${kind})`;
      };
      const getState = (key, label, evidenceNode, detail = '') => {
        if (!stateKeysByLabel.has(label)) stateKeysByLabel.set(label, new Set());
        const matching = stateKeysByLabel.get(label);
        matching.add(key);
        if (matching.size > 1) {
          for (const [existingKey, existing] of states) {
            if (existing.rawLabel === label) existing.label = stateLabel(existingKey, label);
          }
        }
        if (!states.has(key)) states.set(key, {
          id:key.startsWith('string:') ? `state:${stablePart(label)}`
            : `state:${key.slice(0, key.indexOf(':'))}:${stablePart(label)}`,
          label:stateLabel(key, label), rawLabel:label, kind:'state', ...(detail && {detail}),
          refId:entry.symbol?.id, evidence:evidenceNode ? [lines(source, evidenceNode)] : [],
        });
        return states.get(key).id;
      };
      for (const clause of clauses) {
        const from = literalValue(clause.expression);
        if (from === null) continue;
        const fromKey = stateKey(clause.expression);
        let currentSourceId = getState(fromKey, from, clause.expression);
        for (const {statement, value, returnEvidence} of steps(clause)) {
          const basis = returnEvidence ? 'inferred' : 'extracted';
          if (returnEvidence) inferredReturns = true;
          if (returnEvidence === 'unknown') uncertainReturns = true;
          const targetId = getState(stateKey(value), literalValue(value), statement,
            returnEvidence === 'unknown'
              ? 'Possible return projection; switch state domain is unknown'
              : basis === 'inferred' ? 'Inferred from a return value' : 'Explicit assignment');
          transitions.push({
            id:`transition:${transitions.length}`,
            source:currentSourceId,
            target:targetId,
            label:returnEvidence === 'unknown' ? 'may transition to' : 'transitions to',
            kind:'transition',
            basis,
            detail:returnEvidence === 'observed' ? 'Returned value matches an observed switch case'
              : returnEvidence === 'domain' ? 'Returned value matches the closed switch state domain'
                : returnEvidence === 'unknown'
                  ? 'Return projection is uncertain because the switch state domain is unknown'
                  : 'Explicit assignment',
            refId:entry.symbol?.id,
            evidence:[lines(source, statement), ...(returnEvidence === 'domain' ? switchDomain.evidence : [])],
          });
          currentSourceId = targetId;
        }
      }
      if (!transitions.length) continue;
      const result = diagram(source, 'state', diagramIdentity,
        `State machine · ${entry.name} · ${expression}${titleQualifier}`,
        [...states.values()].map(({rawLabel, ...state}) => state), transitions, [
          'Assignments to the value being switched on are shown as explicit transitions.',
          ...(inferredReturns ? ['Returns matching observed cases or a closed state domain are shown as inferred transitions.'] : []),
          ...(uncertainReturns ? [
            'Returns outside observed cases are possible projections when the switch state domain cannot be verified in this file.',
          ] : []),
          'Fallthrough, indirect mutations and side effects do not become inferred transitions.',
        ]);
      if (result && inferredReturns) result.basis = 'inferred';
      if (result && diagrams.length >= MAX_DIAGRAMS) {
        truncated = true;
        break entryLoop;
      }
      if (result) diagrams.push(result);
    }
  }
  if (truncated) {
    for (const item of diagrams) item.notes.push(
      `Only the first ${MAX_DIAGRAMS} state diagrams are shown for this request. Select a function to apply the budget to that function.`
    );
  }
  return diagrams;
}

// Quoted arguments have already been masked. Consume whole arguments so an
// incomplete or duplicate key cannot create a false relationship.
function relationColumns(suffix) {
  const args = /@relation\s*\(([^)]*)\)/.exec(suffix)?.[1];
  if (!args) return null;
  const argument = /\s*(?:""|(\w+)\s*:\s*(""|\w+|\[[^\]]*\]))\s*(?:,|$)/y;
  const names = new Set();
  const keys = new Map();
  while (argument.lastIndex < args.length) {
    const match = argument.exec(args);
    if (!match) return null;
    const [, name, value] = match;
    if (names.has(name)) return null;
    names.add(name);
    if (name !== 'fields' && name !== 'references') continue;
    if (!value.startsWith('[')) return null;
    const columns = value.slice(1,-1).split(',').map(item => item.trim());
    if (columns.length > 32 || columns.some(item => !/^[A-Za-z_]\w*$/.test(item))) return null;
    keys.set(name, columns);
  }
  const fields = keys.get('fields'), references = keys.get('references');
  if (!fields || fields.length !== references?.length) return null;
  return fields.join(', ') + ' → ' + references.join(', ');
}

function prismaDiagrams(source) {
  if (!/\.prisma$/i.test(source.file.path)) return [];
  // Keep line evidence and the presence of a quoted relation name, never its
  // contents. One pass prevents comment markers in strings consuming code.
  const ignored = /"(?:\\[\s\S]|[^"\\])*(?:"|$)|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
  const rows = source.text.replace(ignored, token =>
    (token.startsWith('"') ? '""' : ' ') + token.replace(/[^\r\n]+/g, '')
  ).split(/\r?\n/);
  const models = [];
  let fieldsOmitted = 0;
  for (let index = 0; index < rows.length; index++) {
    const match = /^\s*model\s+([A-Za-z_][\w]*)\s*\{/.exec(rows[index]);
    if (!match) continue;
    const fields = [];
    const relations = [];
    const start = index;
    for (index++; index < rows.length && !/^\s*\}/.test(rows[index]); index++) {
      const field = /^\s*([A-Za-z_][\w]*)\s+([^\s]+)(.*)$/.exec(rows[index]);
      if (!field || field[1].startsWith('@@')) continue;
      const suffix = field[3] ?? '';
      if (fields.length < 80)
        fields.push(`${field[1]}: ${field[2]}${/@id\b/.test(suffix) ? ' [PK]' : ''}`);
      else fieldsOmitted++;
      const label = relationColumns(suffix);
      if (label) relations.push({
        target:field[2].replace(/[?\[\]]/g, ''),
        label,
        line:index + 1,
      });
    }
    models.push({name:match[1],fields,relations,startLine:start + 1,endLine:Math.min(index + 1, rows.length)});
    if (models.length > MAX_NODES) return [];
  }
  if (!models.length) return [];
  const nodes = models.map(model => ({
    id:`entity:${stablePart(model.name)}`, label:model.name, kind:'entity', members:model.fields,
    refId:source.file.id,
    evidence:[{fileId:source.file.id,startLine:model.startLine,endLine:model.endLine}],
  }));
  const names = new Set(models.map(model => model.name));
  const edges = models.flatMap(model => model.relations.filter(relation => names.has(relation.target)).map((relation, index) => ({
    id:`relation:${stablePart(model.name)}:${index}`,
    source:`entity:${stablePart(model.name)}`,
    target:`entity:${stablePart(relation.target)}`,
    label:relation.label,
    kind:'relation',
    refId:source.file.id,
    evidence:[{fileId:source.file.id,startLine:relation.line,endLine:relation.line}],
  })));
  const result = diagram(source, 'entity', 'prisma', `Entities in ${source.file.path}`, nodes, edges, [
    'Derived from Prisma model, field, @id and explicit @relation declarations.',
    'Implicit relations and database constraints outside this schema are not inferred.',
    ...(fieldsOmitted ? [`${fieldsOmitted} fields beyond the per-entity display limit were omitted.`] : []),
  ]);
  return result ? [result] : [];
}

function composeDiagrams(source) {
  if (!/(^|\/)(compose|docker-compose)(\.[^/]*)?\.ya?ml$/i.test(source.file.path)) return [];
  const lineCounter = new YAML.LineCounter();
  const document = YAML.parseDocument(source.text, {lineCounter, prettyErrors:false});
  if (document.errors.length || !YAML.isMap(document.contents)) return [];
  const services = document.get('services', true);
  if (!YAML.isMap(services)) return [];
  // Inspect only these keys. Never interpolate environment variables or serialize
  // container settings. Local merge aliases are followed with a strict work limit.
  const MAX_COMPOSE_MERGE_DEPTH = 16;
  const MAX_COMPOSE_MERGE_VISITS = 1000;
  const MAX_COMPOSE_YAML_VISITS = 20_000;
  const aliasTargets = new WeakMap(), anchors = new Map();
  let yamlVisits = 0;
  YAML.visit(document, (_key, node) => {
    if (++yamlVisits > MAX_COMPOSE_YAML_VISITS) return YAML.visit.BREAK;
    if (node?.anchor) anchors.set(node.anchor, node);
    if (YAML.isAlias(node)) aliasTargets.set(node, anchors.get(node.source) ?? null);
  });
  let mergeVisits = 0;
  function nameOf(node) {
    return YAML.isScalar(node) && typeof node.value === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(node.value) ? node.value : '';
  }
  function isMergePair(pair) {
    return YAML.isScalar(pair.key) && pair.key.value === '<<' &&
      (pair.key.tag === 'tag:yaml.org,2002:merge' || (!pair.key.tag && pair.key.type === 'PLAIN'));
  }
  function evidence(node) {
    const line = lineCounter.linePos(node.range[0]).line;
    return [{fileId:source.file.id,startLine:line,endLine:line}];
  }
  function evidenceFor(nodes) {
    const seen = new Set();
    return nodes.flatMap(evidence).filter(item => {
      const key = `${item.startLine}:${item.endLine}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  function effectiveDepends(map, ancestors = []) {
    // Even an empty local mapping overrides the inherited dependency list.
    const direct = map.get('depends_on', true);
    if (direct !== undefined) {
      if (!YAML.isAlias(direct)) return {status:'found', node:direct, uses:[]};
      const node = aliasTargets.get(direct);
      return YAML.isMap(node) || YAML.isSeq(node)
        ? {status:'found', node, uses:[direct]} : {status:'uncertain'};
    }
    const merges = map.items.filter(isMergePair);
    if (!merges.length) return {status:'absent'};
    if (ancestors.length >= MAX_COMPOSE_MERGE_DEPTH || ancestors.includes(map))
      return {status:'uncertain'};
    // Earlier maps in a merge sequence win. An unknown earlier map could
    // override a later declaration, so stop there and flag this service.
    const chain = [...ancestors, map];
    for (const merge of merges) {
      const candidates = YAML.isSeq(merge.value) ? merge.value.items : [merge.value];
      for (const candidate of candidates) {
        if (++mergeVisits > MAX_COMPOSE_MERGE_VISITS) return {status:'uncertain'};
        const inherited = YAML.isAlias(candidate) ? aliasTargets.get(candidate) : candidate;
        if (!YAML.isMap(inherited)) return {status:'uncertain'};
        const result = effectiveDepends(inherited, chain);
        if (result.status === 'uncertain') return result;
        if (result.status === 'found') return {...result, uses:[...result.uses, candidate]};
      }
    }
    return {status:'absent'};
  }
  const declared = services.items.filter(pair => nameOf(pair.key));
  const entries = declared.slice(0,100);
  const known = new Set(declared.map(pair => nameOf(pair.key)));
  const nodes = new Map(), edges = [], uncertainServices = [], uncertainServiceMappings = [];
  for (const {key} of entries) {
    const name = nameOf(key);
    nodes.set(name,{id:'service:' + name, label:name, kind:'service', refId:source.file.id, evidence:evidence(key)});
  }
  for (const {key,value} of entries) {
    const alias = YAML.isAlias(value);
    const service = alias ? aliasTargets.get(value) : value;
    if (!YAML.isMap(service)) {
      if (alias) uncertainServiceMappings.push(nameOf(key));
      continue;
    }
    const resolved = effectiveDepends(service);
    if (resolved.status === 'uncertain') uncertainServices.push(nameOf(key));
    if (resolved.status !== 'found') continue;
    const depends = resolved.node;
    const targets = YAML.isSeq(depends) ? depends.items : YAML.isMap(depends) ? depends.items.map(pair => pair.key) : [];
    for (const target of targets) {
      const name = nameOf(target);
      if (!name) continue;
      if (!nodes.has(name)) nodes.set(name,{
        id:'service:' + name, label:name, kind:'service', evidence:evidence(target),
        detail:known.has(name) ? 'Outside the display limit' : 'No matching service declaration in this file',
      });
      edges.push({
        id:'depends:' + edges.length, source:'service:' + nameOf(key), target:'service:' + name,
        label:'depends on', kind:'depends-on', refId:source.file.id,
        evidence:evidenceFor([target, ...resolved.uses, ...(alias ? [value] : [])]),
      });
      if (edges.length > MAX_EDGES || nodes.size > MAX_NODES) return [];
    }
  }
  const result = diagram(source, 'deployment', 'compose', `Services in ${source.file.path}`, [...nodes.values()], edges, [
    'Shows Compose services and effective depends_on declarations, following bounded local YAML aliases and merges.',
    'depends_on does not prove network traffic, health or deployment order beyond the Compose declaration.',
    ...(uncertainServices.length ? [
      `Inherited depends_on could not be resolved safely for services: ${uncertainServices.join(', ')}. ` +
        'Cyclic, invalid or excessive local YAML merges may be involved.',
    ] : []),
    ...(uncertainServiceMappings.length ? [
      `Service mappings could not be resolved safely for services: ${uncertainServiceMappings.join(', ')}. ` +
        'Invalid or excessive local YAML aliases may be involved.',
    ] : []),
    ...(declared.length > entries.length ? [`${declared.length - entries.length} services exceed the display limit.`] : []),
  ]);
  return result ? [result] : [];
}

/**
 * Extract a bounded, source-backed diagram from one explicitly requested file.
 * No repository code is executed and absence of a diagram is not evidence that
 * the represented concept is absent from the repository.
 * @param {{kind:string,file:{id:string,path:string,symbols?:object[]},text:string,symbolId?:string}} input
 */
export function extractDiagramFacts({kind, file, text, symbolId = '', typeSources = []}) {
  if (!file?.id || !file?.path || typeof text !== 'string' || text.length > MAX_SOURCE_LENGTH) return [];
  const source = {file, text, ast:null, claimedSymbols:new Set(), symbolsByLine:new Map()};
  if (kind === 'entity') return prismaDiagrams(source);
  if (kind === 'deployment') return composeDiagrams(source);
  if (!['class', 'activity', 'state'].includes(kind) ||
      !/\.(?:[cm]?[jt]sx?)$/i.test(file.path)) return [];
  try {
    source.ast = parsedSource(file, text);
  } catch {
    return [];
  }
  for (const symbol of file.symbols ?? []) {
    if (!source.symbolsByLine.has(symbol.startLine)) source.symbolsByLine.set(symbol.startLine, []);
    source.symbolsByLine.get(symbol.startLine).push(symbol);
  }
  if (kind === 'class') return classDiagrams(source);
  if (kind === 'activity') return activityDiagrams(source, symbolId);
  return stateDiagrams(source, symbolId, typeSources);
}
