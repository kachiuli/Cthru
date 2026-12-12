import { action, button, esc, icon } from './items.js';

export const isCheckoutSample = snapshot => snapshot?.name === 'cthru-checkout-example' &&
  /[\\/]examples[\\/]checkout[\\/]subject$/.test(snapshot.root);

const tasks = [
  ['route', 'What uses this?', 'Pick a function or connection. Follow the arrows to the source and review what the scan can establish.', 'start-trace'],
  ['pencil-ruler', 'What would change if I moved it?', 'Try a different route in Design. Save the plan as a file without changing your code.', 'start-design'],
  ['list-checks', 'Did the change work?', 'See recorded test results in Verification. To check a saved plan, open the design and choose Rescan & verify.', 'page', 'Verification'],
];

function taskList(interactive) {
  return '<div class="first-tasks">' + tasks.map(([glyph, question, hint, target, id]) => {
    return `<button ${interactive ? action(target, id) : action('begin-task', id || target)}>${icon(glyph, 19)}<span><strong>${question}</strong><small>${esc(hint)}</small></span></button>`;
  }).join('') + '</div>';
}

export function welcome() {
  return `<section class="panel welcome"><h2>Start with a repository or a saved plan</h2>
    <p>Open a local JavaScript or TypeScript project. Cthru reads files without installing packages or running your application.</p>
    <div class="first-actions">${button('Open repository', 'open', 'folder-open', 'button primary')}${button('Open design', 'open-design', 'folder-open')}${button('Try Checkout · Sample', 'open-sample', 'route')}</div>
    ${taskList(false)}</section>`;
}

export function checkoutConnection(snapshot, graph) {
  const sample = isCheckoutSample(snapshot);
  const checkout = sample && snapshot.files.find(file => file.path === 'checkout/checkout.js');
  const order = checkout && snapshot.edges.find(ref =>
    ref.sourceId === checkout.id && ref.specifier === '../storage/storage.js');
  return order && graph.edges.find(edge => edge.members.includes(order.id));
}

export function firstTask(snapshot, graph) {
  const imports = checkoutConnection(snapshot, graph);
  return `<div class="dialog-pad" data-start-tasks>
    ${imports ? `<h3>Checkout · Separate two operations</h3>
    <ol class="sample-steps">
      <li>Open the Checkout → Storage connection. Compare <strong>submitOrder</strong> and <strong>readReceipt</strong> and inspect their source.</li>
      <li>Select <strong>readReceipt</strong>, open Architecture design and choose <strong>Keep selected direct</strong>.</li>
      <li>Add Order Service. Redirect only <strong>submitOrder</strong>, connect the service to Storage, then save your plan.</li>
    </ol>${button('Show the two imports', 'select-graph', 'route', 'button primary', imports.id, 'connection')}` : ''}
    ${taskList(true)}
    ${button('Open design', 'open-design', 'folder-open')}
  </div>`;
}
