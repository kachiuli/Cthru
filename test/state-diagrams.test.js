import assert from 'node:assert/strict';
import test from 'node:test';

import {extractDiagramFacts} from '../src/analysis/diagram-facts.js';

const file = (path, symbols = []) => ({id:'file:' + encodeURIComponent(path), path, symbols});

function transitions(diagram) {
  const labels = new Map(diagram.nodes.map(node => [node.id, node.label]));
  return diagram.edges.map(edge => [labels.get(edge.source), labels.get(edge.target)]);
}

test('state diagrams keep numeric and string values with the same spelling distinct', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/typed-state.ts'), text:`
    function next(phase: 1 | "1") {
      switch (phase) {
        case 1: return "1";
        case "1": return 1;
      }
    }
  `});

  assert.deepEqual(diagram.nodes.map(node => node.label).sort(), ['"1" (string)', '1 (number)']);
  assert.equal(new Set(diagram.nodes.map(node => node.id)).size, 2);
  assert.deepEqual(transitions(diagram), [
    ['1 (number)', '"1" (string)'],
    ['"1" (string)', '1 (number)'],
  ]);
});

test('state diagrams distinguish booleans from strings without decorating ordinary strings', () => {
  const [typed] = extractDiagramFacts({kind:'state', file:file('src/boolean-state.ts'), text:`
    function next(phase: true | "true") {
      switch (phase) {
        case true: return "true";
        case "true": return true;
      }
    }
  `});
  assert.deepEqual(typed.nodes.map(node => node.label).sort(), ['"true" (string)', 'true (boolean)']);
  assert.deepEqual(transitions(typed), [
    ['true (boolean)', '"true" (string)'],
    ['"true" (string)', 'true (boolean)'],
  ]);

  const [strings] = extractDiagramFacts({kind:'state', file:file('src/string-state.ts'), text:`
    function next(phase: "idle" | "ready") {
      switch (phase) {
        case "idle": return "ready";
        case "ready": return "idle";
      }
    }
  `});
  assert.deepEqual(strings.nodes.map(node => [node.id, node.label]), [
    ['state:idle', 'idle'],
    ['state:ready', 'ready'],
  ]);
});

test('typed state IDs cannot collide with a string that resembles an encoded type key', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/key-shaped-state.ts'), text:`
    function next(phase: 1 | "number:1") {
      switch (phase) {
        case 1: return "number:1";
        case "number:1": return 1;
      }
    }
  `});

  assert.equal(new Set(diagram.nodes.map(node => node.id)).size, 2);
  assert.deepEqual(transitions(diagram), [['1', 'number:1'], ['number:1', '1']]);
});

test('plain braced case bodies have the same transitions as unbraced cases', () => {
  const diagrams = extractDiagramFacts({kind:'state', file:file('src/braced-state.ts'), text:`
    function braced(phase: "a" | "b") {
      switch (phase) {
        case "a": { return "b"; }
        case "b": { return "a"; }
      }
    }
    function unbraced(phase: "a" | "b") {
      switch (phase) {
        case "a": return "b";
        case "b": return "a";
      }
    }
  `});

  assert.equal(diagrams.length, 2);
  assert.deepEqual(transitions(diagrams[0]), [['a', 'b'], ['b', 'a']]);
  assert.deepEqual(transitions(diagrams[1]), transitions(diagrams[0]));
});

test('case traversal stops at throws and ignores guarded, nested and fallthrough returns', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/case-flow.ts'), text:`
    function next(phase: "a" | "b" | "c" | "d", ready: boolean) {
      switch (phase) {
        case "a": { throw new Error(); return "b"; }
        case "b": {
          function nested() { return "a"; }
          if (ready) return "a";
          break;
        }
        case "c": { observe(); }
        case "d": return "c";
      }
    }
  `});

  assert.deepEqual(transitions(diagram), [['d', 'c']]);
});

test('straight-line assignments form a sequence instead of alternatives from the case value', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/assignment-sequence.ts'), text:`
    function next(phase: "a" | "b" | "c") {
      switch (phase) {
        case "a": phase = "b"; phase = "c"; break;
        case "b": phase = "a"; break;
      }
      return phase;
    }
  `});

  assert.deepEqual(transitions(diagram), [
    ['a', 'b'],
    ['b', 'c'],
    ['b', 'a'],
  ]);
});

test('returns outside observed cases stay visibly uncertain when the switch domain is unavailable', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/imported-mode.ts'), text:`
    import type {Mode} from "./states.ts";
    function view(phase: Mode) {
      switch (phase) {
        case "a": return "b";
        case "b": return "card";
      }
    }
  `});
  const labels = new Map(diagram.nodes.map(node => [node.id, node.label]));
  assert.deepEqual(diagram.edges.map(edge => ({
    from:labels.get(edge.source), to:labels.get(edge.target), label:edge.label, detail:edge.detail,
  })), [
    {from:'a', to:'b', label:'transitions to', detail:'Returned value matches an observed switch case'},
    {from:'b', to:'card', label:'may transition to',
      detail:'Return projection is uncertain because the switch state domain is unknown'},
  ]);
  assert.match(diagram.nodes.find(node => node.label === 'card').detail, /possible return projection/i);
  assert.match(diagram.notes.join(' '), /outside observed cases.*cannot be verified/i);
});

test('returns in a closed local domain remain inferred transitions, including terminal states', () => {
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/local-mode.ts'), text:`
    type Mode = "a" | "b" | "done";
    function next(phase: Mode) {
      switch (phase) {
        case "a": return "b";
        case "b": return "done";
      }
    }
  `});

  assert.deepEqual(diagram.edges.map(edge => [edge.label, edge.detail]), [
    ['transitions to', 'Returned value matches an observed switch case'],
    ['transitions to', 'Returned value matches the closed switch state domain'],
  ]);
});

test('an incompatible declared return union does not masquerade as a state transition', () => {
  const diagrams = extractDiagramFacts({kind:'state', file:file('src/theme.ts'), text:`
    type State = "night" | "day";
    type Theme = "night" | "light";
    function theme(state: State): Theme {
      switch (state) {
        case "night": return "night";
        case "day": return "light";
      }
    }
    function reset(state: State): "night" {
      switch (state) { case "day": return "night"; }
    }
    function mutate(state: State): Theme {
      switch (state) { case "day": state = "night"; return "light"; }
    }
  `});

  assert.deepEqual(diagrams.map(diagram => diagram.title), [
    'State machine · reset · state',
    'State machine · mutate · state',
  ]);
  assert.deepEqual(transitions(diagrams[0]), [['day','night']]);
  assert.deepEqual(transitions(diagrams[1]), [['day','night']]);
  assert.equal(diagrams[1].edges[0].basis, 'extracted');
});

test('state extraction applies one 40-diagram budget and reports omitted switches', () => {
  const sw = 'switch(phase){case "a":phase="b";break;case "b":phase="a";break;}';
  const manyText = 'function go(phase: string){\n' + Array(45).fill(sw).join('\n') + '\n}';
  const many = extractDiagramFacts({kind:'state', file:file('src/many-switches.ts'), text:manyText});

  const rows = Array.from({length:45}, (_, index) => `function f${index}(phase:string){${sw}}`);
  const symbols = rows.map((_, index) => ({
    id:`symbol:f${index}`, name:`f${index}`, kind:'function', startLine:index + 1, endLine:index + 1,
  }));
  const subject = file('src/many-functions.ts', symbols);
  const several = extractDiagramFacts({kind:'state', file:subject, text:rows.join('\n')});

  assert.equal(many.length, 40);
  assert.equal(several.length, 40);
  for (const diagram of [...many, ...several]) assert.match(diagram.notes.join(' '), /first 40 state diagrams/i);

  const selected = extractDiagramFacts({
    kind:'state', file:subject, text:rows.join('\n'), symbolId:'symbol:f44',
  });
  assert.equal(selected.length, 1);
  assert.match(selected[0].title, /f44/);
  assert.doesNotMatch(selected[0].notes.join(' '), /first 40 state diagrams/i);

  const control = extractDiagramFacts({
    kind:'state', file:file('src/few-switches.ts'), text:`function few(phase: string) { ${sw} ${sw} ${sw} }`,
  });
  assert.equal(control.length, 3);
  assert.doesNotMatch(control[0].notes.join(' '), /first 40 state diagrams/i);
});

test('same-line switches have stable distinct identities, qualified titles and separate facts', () => {
  const text = 'function go(phase:string){switch(phase){case "a":phase="b";break;case "b":phase="a";break;}switch(phase){case "a":phase="c";break;case "c":phase="a";break;}}';
  const subject = file('src/same-line.ts', [{
    id:'symbol:' + 'long-identity-'.repeat(20), name:'go', kind:'function', startLine:1, endLine:1,
  }]);
  const first = extractDiagramFacts({kind:'state', file:subject, text});
  const repeated = extractDiagramFacts({kind:'state', file:subject, text});

  assert.equal(first.length, 2);
  assert.equal(new Set(first.map(diagram => diagram.id)).size, 2);
  assert.equal(new Set(first.map(diagram => diagram.title)).size, 2);
  assert.deepEqual(first.map(diagram => diagram.title.match(/switch \d+ of \d+/)?.[0]),
    ['switch 1 of 2', 'switch 2 of 2']);
  assert.deepEqual(first.map(transitions), [
    [['a', 'b'], ['b', 'a']],
    [['a', 'c'], ['c', 'a']],
  ]);
  assert.deepEqual(repeated.map(diagram => diagram.id), first.map(diagram => diagram.id));
});

test('functions sharing a long repository path keep distinct activity and state choices', () => {
  const prefix = 'symbol:' + 'directory%2F'.repeat(18);
  const names = ['first','second'];
  const text = names.map(name => `function ${name}(phase) { switch(phase) { case "a": return "b"; } }`).join('\n');
  const subject = file('directory/'.repeat(18) + 'index.ts', names.map((name, i) => ({
    id:prefix + name, name, kind:'function', startLine:i+1, endLine:i+1,
  })));
  for (const kind of ['activity','state']) {
    const diagrams = extractDiagramFacts({kind, file:subject, text});
    assert.equal(new Set(diagrams.map(item => item.id)).size, 2, kind);
    const [selected] = extractDiagramFacts({kind, file:subject, text, symbolId:prefix + 'second'});
    assert.equal(selected.id,diagrams[1].id);
  }
});

test('multiline switches retain distinct evidence and receive readable title qualifiers', () => {
  const text = [
    'function go(phase: string) {',
    '  switch (phase) {',
    '    case "a": phase = "b"; break;',
    '    case "b": phase = "a"; break;',
    '  }',
    '  switch (phase) {',
    '    case "a": phase = "c"; break;',
    '    case "c": phase = "a"; break;',
    '  }',
    '}',
  ].join('\n');
  const subject = file('src/multiline.ts', [{
    id:'symbol:' + 'long-identity-'.repeat(20), name:'go', kind:'function', startLine:1, endLine:10,
  }]);
  const diagrams = extractDiagramFacts({kind:'state', file:subject, text});

  assert.equal(new Set(diagrams.map(diagram => diagram.id)).size, 2);
  assert.deepEqual(diagrams.map(diagram => diagram.title.match(/switch \d+ of \d+/)?.[0]),
    ['switch 1 of 2', 'switch 2 of 2']);
  assert.deepEqual(diagrams.map(diagram => diagram.edges.map(edge => edge.evidence[0].startLine)),
    [[3, 4], [7, 8]]);
});
