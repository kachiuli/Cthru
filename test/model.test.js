import assert from "node:assert/strict";
import test from "node:test";

import {
  ModelProviderError,
  interpret,
  modelSettings,
} from "../src/server/model.js";

const snapshot = {
  name: "fixture",
  root: "C:/fixture",
  revision: "revision-1",
  packages: [],
  components: [
    { id: "component:src", name: "Source", path: "src", fileIds: ["file:src/a.js"] },
  ],
  files: [
    {
      id: "file:src/a.js",
      path: "src/a.js",
      componentId: "component:src",
      hash: "hash-a",
      lineCount: 8,
      supported: true,
      symbols: [
        {
          id: "symbol:src/a.js#loadRoom",
          name: "loadRoom",
          kind: "function",
          signature: "loadRoom(id: string): Room",
          startLine: 2,
          endLine: 5,
          parameters: [{ name: "id", type: "string" }],
          returnType: "Room",
          documentation: "Loads a room.",
        },
      ],
      exports: [{ name: "loadRoom", line: 2 }],
    },
  ],
  edges: [],
};

function explanation(overrides = {}) {
  return {
    title: "Load room",
    role: "Loads saved room state for a returning player.",
    basis: "documented",
    inputs: ["Room ID"],
    outputs: ["Room state"],
    effects: [],
    dependencies: [],
    consumers: [],
    disagreements: [],
    references: [{ fileId: "file:src/a.js", startLine: 2, endLine: 5 }],
    groups: [],
    relationships: [],
    ruleAssociations: [],
    evidence: [
      {
        category: "Prose",
        description: "The function documentation states its responsibility.",
        status: "found",
        references: [{ fileId: "file:src/a.js", startLine: 2, endLine: 2 }],
      },
    ],
    ...overrides,
  };
}

function completed(value) {
  return {
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(value) }],
      },
    ],
  };
}

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

async function assertCode(promise, expectedCode) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ModelProviderError);
    assert.equal(error.code, expectedCode);
    return true;
  });
}

test("modelSettings reports server-side OpenAI configuration", () => {
  assert.deepEqual(modelSettings({}), {
    configured: false,
    model: "gpt-5-mini",
    provider: "openai",
  });
  assert.deepEqual(
    modelSettings({ OPENAI_API_KEY: "secret", OPENAI_MODEL: "configured-model" }),
    { configured: true, model: "configured-model", provider: "openai" },
  );
});

test("interpret gives a precise error when no credential is configured", async () => {
  await assertCode(
    interpret(snapshot, { kind: "repository", id: "repository" }, { environment: {} }),
    "MODEL_NOT_CONFIGURED",
  );
});

test("interpret sends a strict Responses API request and records source dependencies", async () => {
  let request;
  const result = await interpret(
    snapshot,
    { kind: "symbol", id: "symbol:src/a.js#loadRoom" },
    {
      apiKey: "test-key",
      model: "test-model",
      rules: [{ id: "room-rule", title: "Room rule", categories: ["Codebase"] }],
      readSource: async (_snapshot, fileId, startLine, endLine) => ({
        path: "src/a.js",
        startLine,
        endLine,
        text: ["// room source", "export function loadRoom(id) {", "  const room = store.get(id);", "  if (!room) throw new Error('missing');", "  return room;", "}", "", "export const version = 1;"].join("\n"),
      }),
      fetchImpl: async (url, options) => {
        request = { url, options, body: JSON.parse(options.body) };
        return response(
          completed(
            explanation({
              ruleAssociations: [{ ruleId: "room-rule", reason: "It covers this file." }],
            }),
          ),
        );
      },
    },
  );

  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.options.headers.Authorization, "Bearer test-key");
  assert.equal(request.body.model, "test-model");
  assert.equal(request.body.text.format.type, "json_schema");
  assert.equal(request.body.text.format.strict, true);
  assert.equal(request.body.store, false);
  assert.deepEqual(request.body.include, ["reasoning.encrypted_content"]);
  assert.equal(result.title, "Load room");
  assert.deepEqual(result.observedFileIds, ["file:src/a.js"]);
  assert.deepEqual(result.ruleIds, ["room-rule"]);
  assert.deepEqual(result.metadata.observedFileIds, ["file:src/a.js"]);
  assert.deepEqual(result.metadata.observedFiles, [
    { fileId: "file:src/a.js", hash: "hash-a" },
  ]);
  assert.deepEqual(result.metadata.ruleIds, ["room-rule"]);
  assert.equal(result.metadata.snapshotRevision, "revision-1");
});

test("interpret services bounded source tool calls before accepting the explanation", async () => {
  const requests = [];
  let readCount = 0;
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) {
      return response({
        status: "completed",
        output: [
          {
            type: "reasoning",
            id: "reasoning-1",
            summary: [],
            encrypted_content: "encrypted-reasoning",
          },
          {
            type: "function_call",
            call_id: "call-1",
            name: "read_source",
            arguments: JSON.stringify({
              fileId: "file:src/a.js",
              startLine: 1,
              endLine: 8,
            }),
          },
        ],
      });
    }
    return response(completed(explanation()));
  };

  const result = await interpret(
    snapshot,
    { kind: "repository", id: "repository" },
    {
      apiKey: "test-key",
      fetchImpl,
      readSource: async (_snapshot, _fileId, startLine, endLine) => {
        readCount += 1;
        return { path: "src/a.js", startLine, endLine, text: ["// source", "export function loadRoom(id) {", "  return store.get(id);", "}", "", "", "", ""].join("\n") };
      },
    },
  );

  assert.equal(readCount, 1);
  assert.equal(requests.length, 2);
  const toolOutput = requests[1].input.find((item) => item.type === "function_call_output");
  assert.match(toolOutput.output, /export function loadRoom/);
  assert.deepEqual(requests[1].input.find((item) => item.type === "reasoning"), {
    type: "reasoning",
    id: "reasoning-1",
    summary: [],
    encrypted_content: "encrypted-reasoning",
  });
  assert.deepEqual(result.metadata.observedFileIds, ["file:src/a.js"]);
});


test("bounded source search reports incomplete coverage and can continue beyond the first window", async () => {
  const id = snapshot.files[0].id;
  const lines = Array.from({length:240},(_,i)=>i === 223 ? "return savedRoom;" : "// code");
  const subject = {...snapshot,files:[{...snapshot.files[0],lineCount:lines.length}]};
  let round = 0;
  const coverages = [];
  await interpret(subject,{kind:"repository",id:"repository"},{
    apiKey:"fixture",
    readSource: async (_snapshot,_file,start,end) => ({
      startLine:start,endLine:Math.min(end,lines.length),totalLines:lines.length,text:lines.slice(start-1,end).join("\n")
    }),
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      const output = request.input.filter(item=>item.type === "function_call_output").at(-1);
      if (output) coverages.push(JSON.parse(output.output));
      if (++round > 2) return response(completed(explanation({basis:"inferred",evidence:[],references:[{fileId:id,startLine:224,endLine:224}]})));
      return response({status:"completed",output:[{type:"function_call",call_id:"s"+round,name:"search_source",
        arguments:JSON.stringify({query:"savedRoom",fileIds:[id],startLine:round === 1 ? 1 : coverages[0].coverage[0].nextLine,maxResults:5})}]});
    }
  });
  assert.equal(coverages[0].matches.length,0);
  assert.equal(coverages[0].truncated,true);
  assert.ok(coverages[0].coverage[0].nextLine > 1);
  assert.equal(coverages[1].matches[0].line,224);
  assert.equal(coverages[1].coverage[0].nextLine,null);
});

test("interpret rejects model references that are outside the snapshot", async () => {
  await assertCode(
    interpret(snapshot, { kind: "repository", id: "repository" }, {
      apiKey: "test-key",
      fetchImpl: async () => response(completed(explanation({
        references: [{ fileId: "file:invented.js", startLine: 1, endLine: 2 }],
      }))),
    }),
    "MODEL_OUTPUT_INVALID",
  );
});

test("interpret rejects a source range the model did not read", async () => {
  await assertCode(
    interpret(snapshot, { kind: "repository", id: "repository" }, {
      apiKey: "test-key",
      fetchImpl: async () => response(completed(explanation())),
    }),
    "MODEL_OUTPUT_INVALID",
  );
});

test("interpret distinguishes provider, incomplete, and refusal failures", async (context) => {
  await context.test("provider error", async () => {
    const request = interpret(snapshot, { kind: "repository", id: "repository" }, {
        apiKey: "test-key",
        fetchImpl: async () => response({ error: { message: "Invalid key test-key" } }, 401),
      });
    await assert.rejects(request, error => {
      assert.equal(error.code, "MODEL_PROVIDER_ERROR");
      assert.doesNotMatch(error.message, /test-key/);
      assert.match(error.message, /OPENAI_API_KEY/);
      return true;
    });
  });

  await context.test("incomplete response", async () => {
    await assertCode(
      interpret(snapshot, { kind: "repository", id: "repository" }, {
        apiKey: "test-key",
        fetchImpl: async () => response({
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [],
        }),
      }),
      "MODEL_INCOMPLETE",
    );
  });

  await context.test("refusal", async () => {
    await assertCode(
      interpret(snapshot, { kind: "repository", id: "repository" }, {
        apiKey: "test-key",
        fetchImpl: async () => response({
          status: "completed",
          output: [{ type: "message", content: [{ type: "refusal", refusal: "declined" }] }],
        }),
      }),
      "MODEL_REFUSAL",
    );
  });
});
