export function renderUserGuide() {
  return `<article class="user-guide" aria-labelledby="user-guide-title">
    <header class="user-guide-hero">
      <h2 id="user-guide-title" tabindex="-1">Cthru user guide</h2>
      <button type="button" class="button" id="close-user-guide" data-action="close">Close guide</button>
    </header>

    <div class="user-guide-intro">
      <p>Use Cthru to open a local JavaScript or TypeScript repository, follow its architecture, and add source-backed explanations from your coding agent.</p>
    </div>

    <nav class="user-guide-jump" aria-label="Guide sections">
      <button type="button" data-guide-section="guide-first-map">First map</button>
      <button type="button" data-guide-section="guide-explore">Explore</button>
      <button type="button" data-guide-section="guide-diagrams">Diagrams</button>
      <button type="button" data-guide-section="guide-review">Review changes</button>
      <button type="button" data-guide-section="guide-design">Design and verify</button>
      <button type="button" data-guide-section="guide-agent">Use your agent</button>
      <button type="button" data-guide-section="guide-poteto">Poteto</button>
      <button type="button" data-guide-section="guide-rules">Rules</button>
      <button type="button" data-guide-section="guide-refresh">Keep it current</button>
    </nav>

    <div class="user-guide-body">
        <section>
          <h3 id="guide-first-map" tabindex="-1">Open your first map</h3>
          <ol class="user-guide-steps">
            <li><strong>Choose Open repository.</strong> Enter a path on the same computer that is running Cthru.</li>
            <li><strong>Wait for the scan.</strong> Cthru reads source and configuration without installing or running the repository.</li>
            <li><strong>Check Repository totals.</strong> Coverage notices tell you which files the scanner skipped and which references it could not resolve.</li>
          </ol>
          <p>New to Cthru? Choose <strong>Try Checkout · Sample</strong> to explore order submission and receipt retrieval. Choose <strong>Show the two imports</strong> to see which file imports each name. <strong>Plan this operation</strong> takes only the chosen name into Design. Compare the two operations before deciding which route to change. On your own map, <strong>Start here</strong> offers ways to explore, plan and verify.</p>
          <p>Already have a plan? Choose <strong>Open design</strong>, select its <code>.cthru.json</code> file and enter the local repository path. This opens a copy. To save back to the original file in a supported browser, use <strong>Open</strong> inside Architecture design.</p>
          <p>Choose <strong>Overview</strong> to see how the main areas connect. <strong>Trace a function</strong> opens a filtered search. Use <strong>Set a baseline</strong> before editing. After a rescan, <strong>Review my changes</strong> compares individual imports and other evidence.</p>
          <p>If files were omitted, open <strong>Scan settings</strong> and raise the <strong>Inventory file limit</strong>. If source files exceeded the size budget, raise the <strong>Parsing budget</strong> or narrow the scope. Enter one pattern per line and check the preview before rescanning. Each checkout keeps its settings.</p>
          <p>For a repository with no supported source yet, choose <strong>Design the first boundary</strong>. Add its responsibility and the behaviour that future code must preserve. <strong>Preview Poteto setup</strong> shows the optional project and coding-agent files as a patch without changing the repository.</p>
        </section>

        <section>
          <h3 id="guide-explore" tabindex="-1">Explore a function and its connections</h3>
          <p><strong>Dependencies from</strong> starts with application code. Select Tests, Fixtures, Tooling or All files to compare. These labels come from paths. An import alone cannot prove a production call, an HTTP request or a runtime cycle. Rule overlays include every source. Choose <strong>Fit</strong> for the overview and <strong>Focus</strong> to read a selected route.</p>
          <p>On <strong>Static analysis</strong>, choose <strong>Needs review</strong> and open <strong>Review by cause</strong>. A candidate declaration tells you where to investigate. It does not prove the importing project can load that module. Choose <strong>Record review</strong> to save a reason in this browser. A change to the imports, source or applicable rules reopens the review. Findings stay visible.</p>
          <p>Choose <strong>Unresolved literals</strong> to see paths Cthru could not resolve. <strong>Needs review</strong> counts each reference once and also includes computed imports and uncertain project or runtime settings.</p>
          <p>One statement can import two names. In Design, select just the name you want to change, or expand the group controls to add a statement or file. <strong>Add this file</strong> includes rows hidden by your search or on another page. Check the hidden count before continuing. Split changes above 250 occurrences into smaller groups.</p>
          <p>A named behavior check needs a matching test case. A scoped pass covers only the recorded scope. If a scan skipped files, review the individual results and rescan before relying on an overall verdict.</p>
          <p>Use Tab to reach the option to skip navigation. Press Enter to activate a control and Escape to close a dialog. In search, press Down Arrow to reach the first result. Browser zoom remains available over the map.</p>
          <p>Start with the main areas. <strong>Show all areas</strong> reveals examples, tooling and other source files. An arrow points from the area using a dependency to the area it uses. Select it to see each named import or operation and its source line. In <strong>Static analysis</strong>, related dependencies appear separately below the selected connection.</p>
          <p>A reference is one import or investigated relationship. A connection can group several references. A contract describes what the two sides send, expect or provide. Select a function and choose <strong>Follow a workflow</strong> to see its investigated calls and requests. Open a source citation to check a step. <strong>Browse all workflows</strong> shows the other starting points in the repository.</p>
          <p>In <strong>Structure</strong>, click or tap a folder, then a file with declarations. The count shows how many items you can explore. Open a class to see its methods, or select a function with no children to read its signature, inputs, and explanation. Choose <strong>Details</strong> to inspect a node at the current level. <strong>Back</strong> restores your previous selection and zoom.</p>
          <p>Choose <strong>Features</strong> to explore groups your agent has added. Select a line or a row under <strong>Connections</strong> to see what connects the two ends and what evidence supports it. <strong>Neighbors</strong> focuses on nearby dependencies. Use <strong>Browse hidden nodes</strong> to open an omitted folder or inspect a dependency outside the repository.</p>
          <p>Repository search ranks exact names and paths first. Filter it to features, areas, folders, files, declarations, source references, or investigated connections. A source window can search later lines, copy a path and line, or open that location in VS Code when you choose the editor link.</p>
        </section>

        <section>
          <h3 id="guide-diagrams" tabindex="-1">Read and edit a repository diagram</h3>
          <p>Select an area on the map and open <strong>Diagrams</strong>. Choose <strong>Entire repository</strong> for a broader view. Use <strong>Inspect</strong> or select a shape or arrow to open its evidence. <strong>Fit</strong> shows the full page. Zoom in and scroll to read small labels. <strong>Save SVG</strong> exports the displayed page, which may contain source names and expressions.</p>
          <p>Start with the component or system view to see dependencies. The C4 view groups code into candidate components. For a UML class, activity flowchart or state machine, choose a source file. Entity relationships come from Prisma schemas. Deployment shows declared Docker Compose dependencies.</p>
          <p>Data flow uses named contract data. Sequence uses saved workflows or investigated messages. Return arrows represent data coming back. For use cases, ask your agent to identify actors and goals. Choose <strong>Prepare agent request</strong>, paste it into your coding chat, then <strong>Reload analysis</strong> after submission. Review inferred and stale claims before relying on them.</p>
        </section>

        <section>
          <h3>Plan an intended diagram</h3>
          <ol class="user-guide-steps">
            <li>Choose <strong>Edit intended diagram</strong>. Existing shows the starting point. Intended is your editable copy. For one import on a grouped arrow, choose <strong>Plan this import</strong> beside the statement.</li>
            <li>Add shapes and arrows, or select one to edit or remove it. For a proposed module, enter a repository path such as <code>src/orders</code>. Use <strong>Goal and constraints</strong> to record what should change and what must stay the same.</li>
            <li>Review <strong>Changes</strong>. Use <strong>Save intended</strong> for an editable file and <strong>Open intended</strong> to continue later in a compatible checkout. Use <strong>File → Save as</strong> for an alternative.</li>
            <li>Choose <strong>Implementation prompt</strong>. Review it and share it with the saved file in your coding-agent chat.</li>
            <li>Use <strong>Verify against code</strong> after implementation. Open a result to see current evidence. Use <strong>Follow-up prompt</strong> for remaining work. Test behavior separately.</li>
          </ol>
          <p>Cthru can check paths, imports and supported source declarations. An agent needs to investigate communication, use cases and responsibilities. Use Architecture design for cross-module refactoring and recorded verification.</p>
        </section>

        <section>
          <h3 id="guide-review" tabindex="-1">Review a change and its impact</h3>
          <ol class="user-guide-steps">
            <li>Select a function, area, or individual connection, then choose <strong>Review selection</strong>. A bundled arrow keeps its underlying references separate.</li>
            <li>Inspect direct consumers, dependencies, applicable rules, findings, interpretations, and recorded executions. Choose the additional dependency level only when you need wider context.</li>
            <li>Choose <strong>Mark reviewed</strong> to make the current scan the local comparison baseline. A later rescan shows changed routes, rule applicability, and interpretations requiring another look.</li>
            <li>Download the Markdown report for a reviewer. Source excerpts are included only when you explicitly select them.</li>
          </ol>
          <p>Follow an investigated workflow and choose <strong>Save this workflow</strong> to keep its ordered relationship IDs and open questions. Include an open question for any disconnected or uncertain step. A shared endpoint alone cannot establish execution order. You can start from a receiving function to see how a request arrives.</p>
        </section>

        <section>
          <h3 id="guide-agent" tabindex="-1">Ask your coding agent for an explanation</h3>
          <ol class="user-guide-steps">
            <li>Select the area or connection you want explained.</li>
            <li>Choose <strong>Use coding agent</strong>, or prepare an explanation or contract request in the inspector. Copy it into the coding chat that has access to the repository.</li>
            <li>After the agent submits its source-backed findings, choose <strong>Reload analysis</strong>.</li>
          </ol>
          <aside class="user-guide-note"><strong>First walkthrough</strong><br>“Use Cthru to explain the main applications and trace one user action from its entry point to storage. Cite what each side of each hop actually does.”</aside>
          <p>In <strong>Contracts</strong>, follow the named member to see which file or function participates. A client expectation can be available while the provider is still unknown. Open the citations on each side to see what the source supports.</p>
          <p>Your existing coding chat does the investigation. This workflow needs no separate model API key.</p>
        </section>

        <section>
          <h3 id="guide-poteto" tabindex="-1">Use the four Poteto lenses</h3>
          <dl class="user-guide-definitions">
            <div><dt>Codebase</dt><dd>Files, responsibilities, exports, and coverage.</dd></div>
            <div><dt>Static analysis</dt><dd>Choose <strong>Needs review</strong> to investigate dependency gaps. Narrow by project configuration, workspace package, other internal imports, computed imports or uncertain runtime behavior. Open a row for its source and the reason. One import can have multiple concerns.</dd></div>
            <div><dt>Verification</dt><dd>Recorded outcomes, their scope and discovered tests. Search by test name or choose <strong>Load earlier runs</strong> for more history. A match by file and title alone leaves the assertion unconfirmed. Discovery alone cannot establish a pass.</dd></div>
            <div><dt>Prose</dt><dd>Instructions, requirements, and source-linked guidance.</dd></div>
          </dl>
          <p>For example, to keep receipt lookup direct, find Checkout in Codebase, inspect its import of Storage in Static analysis, look for the recorded receipt test in Verification and check the reason for the rule in Prose.</p>
          <p>The lenses follow the map selection. Choose <strong>Repository-wide results</strong> for the full inventory, then <strong>Use map selection</strong> to return to one area.</p>
        </section>

        <section>
          <h3 id="guide-rules" tabindex="-1">Preview and share rules</h3>
          <p>Choose a file or module before opening <strong>Rules</strong> to start with its current files. For a connection, only the sending files are subjects. The targets appear as context. Switch to repository scope in a lens for a project-wide rule.</p>
          <p>In <strong>Write a requirement</strong>, enter the title, lens, requirement and reason. Check the include paths and add exclusions or a forbidden import target if needed. The fields fill in the YAML. Direct YAML edits switch to manual editing. Choose <strong>Preview scope</strong> again after each edit. Compare how many files the rule governs with how many the check evaluated. Each dependency row shows where the import starts and what it reaches. Check changes, findings, and unresolved evidence before saving.</p>
          <p>A <strong>Potential conflict</strong> shows a future file for which two rules would give opposite instructions. Check the example path and both rules before adding that file.</p>
          <p>Choose <strong>Save rule</strong> to keep a local rule in your Cthru workspace. For a project-owned rule, <strong>Prepare project patch</strong> gives your team an edit to review and apply. A rule can give your agent instructions for coding or review. Add a check when Cthru can verify the requirement, such as a ban on direct imports between two folders.</p>
          <p>If the repository has not adopted Poteto, <strong>Preview project setup</strong> prepares the complete project, rule, and coding-agent patch. A selected local rule can be promoted into that preview. Cthru leaves the checkout unchanged until you or your coding agent applies the reviewed patch.</p>
        </section>

        <section>
          <h3 id="guide-design" tabindex="-1">Design a change and check the result</h3>
          <ol>
            <li>Explore the affected area, then open <strong>Architecture design</strong>. Compare Current, Proposed and Changes. On phones, <strong>Edit &amp; verify</strong> shows the tools. Switch between <strong>Map</strong> and <strong>Details</strong> to inspect the selection.</li>
            <li>Add a module. Select a connection and choose the individual imports or operations you want to redirect. Dragging a module only changes its position.</li>
            <li>To reshape boundaries, choose <strong>Combine modules</strong> and select every input plus an existing or new destination. Use <strong>Plan module removal</strong> when an observed boundary should stop existing independently. It records intent and preserved behaviour rather than deleting source. Use <strong>Delete draft module</strong> to remove a draft-only idea after confirmation.</li>
            <li>Record the objective and behaviour to preserve. Typing updates this tab’s recovery copy. Use <strong>Save</strong> to keep a portable <strong>.cthru.json</strong> file, or <strong>Save As</strong> to try an alternative. After a reload, choose your draft in the recovery prompt.</li>
            <li>Use <strong>Browse all endpoints</strong> or search by package, file or function when drawing a connection. <strong>Next</strong> shows later matches. Describe what the dependency should do and any effects the agent should verify.</li>
            <li>Save or export your latest revision. With downloads, check the file arrived before deleting a recovery copy. Generate an investigation or implementation prompt and give your coding agent the same design revision. You decide when it may edit source.</li>
            <li>Compare <strong>Current route</strong> with <strong>Proposed route</strong> in the map, design and verification results. Check each source link when multiple routes remain. A preserved route still needs a test to confirm its behaviour.</li>
            <li>In <strong>Dependency plan</strong>, click an operation to select just that reference. Check multiple rows to change them together. Use <strong>View evidence</strong> in a row to inspect its source. Filtering leaves earlier selections intact. Choose <strong>Use visible matches only</strong> to limit an edit to the filtered list. Use <strong>Keep selected direct</strong> on any route the design must preserve.</li>
            <li>To introduce a service, select just the operation to move. Choose <strong>Insert module</strong>, review both legs and the routes staying direct, then add it. One Undo restores the original plan. Under More, <strong>Compare with file</strong> reviews another plan without replacing yours.</li>
            <li>After implementation, choose <strong>Rescan &amp; verify</strong>. A structure-only checkpoint records the architecture match. Link a required test to check a specific behavior. A receipt test can fail even when the direct import is intact. Look for the expected and observed results beside the failure if your agent recorded them. Open the source beside a result to inspect its evidence. Choose <strong>Generate follow-up prompt</strong> to include failed or missing required checks even when every route matches. Replace linked evidence after a new test run. On long lists, use <strong>Find a run or case</strong> to search all choices. Changing pages keeps the current choice. If you change the requirement, review and relink the relevant result. Save a checkpoint to detect later drift.</li>
          </ol>
        </section>
        <section>
          <p><strong>Keep your draft safe.</strong> Before changing projects, save your design to a file or keep a browser recovery copy. Find unsaved designs in the repository picker. Return to the matching checkout and choose Architecture design to recover one.</p>
          <h3 id="guide-refresh" tabindex="-1">Refresh after analysis, rescan after code changes</h3>
          <div class="user-guide-compare">
            <article><strong>Reload analysis</strong><p>Loads saved agent analysis and rule-file edits from the shared Cthru workspace.</p></article>
            <article><strong>Rescan code</strong><p>Choose this after changing code or configuration. Check the new scan time and fingerprint on the map.</p></article>
          </div>
          <p><strong>Inferred</strong> means the agent interpreted the cited source. <strong>Unresolved</strong> means the available evidence leaves a question open. If an interpretation says <strong>Needs refresh</strong>, ask the agent to recheck its evidence and submit an updated explanation.</p>
        </section>
    </div>
  </article>`;
}
