import test from "node:test"
import assert from "node:assert/strict"
import { _internal } from "./index.mjs"

test("buildPrompt keeps system prompt and single user message", () => {
  const result = _internal.buildPrompt([
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
  ])
  assert.equal(result.systemPrompt, "be brief")
  assert.equal(result.content, "hi")
})

test("buildPrompt folds multi-turn history into a transcript", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ])
  assert.match(result.content, /User:\nq1/)
  assert.match(result.content, /Assistant:\na1/)
  assert.match(result.content, /User:\nq2/)
})

test("studioChatFromRequest maps sampling and reasoning options", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-3.7-flash",
    messages: [{ role: "user", content: "hi" }],
    temperature: 2,
    top_p: 0.8,
    max_tokens: 999999,
    frequency_penalty: 5,
    reasoning_effort: "high",
  })
  assert.equal(payload.modelId, "step-3.7-flash")
  assert.deepEqual(payload.chat.model.config, {
    temperature: 1,
    top_p: 0.8,
    max_tokens: 64000,
    frequency_penalty: 2,
    thinking: true,
    effort: "high",
  })
  assert.equal(payload.chat.enable_web_search, false)
})

test("rowFromStudioModel exposes limits and no tool calls", () => {
  const row = _internal.rowFromStudioModel({
    model: "step-5",
    display_name: "Step 5",
    config: [{ key: "max_tokens", max: 64000 }],
    thinking: { mode: 3 },
  })
  assert.equal(row.id, "step-5")
  assert.equal(row.name, "Step 5")
  assert.equal(row.limit.context, 1024000)
  assert.equal(row.limit.output, 64000)
  assert.equal(row.tool_call, true)
  assert.equal(row.capabilities.toolcall, true)
  assert.equal(row.capabilities.reasoning, true)
})

test("usageOf maps Studio token fields", () => {
  assert.deepEqual(_internal.usageOf({ tokens_in: "1443", tokens_out: "36", cached_tokens: "256" }), {
    prompt_tokens: 1443,
    completion_tokens: 36,
    total_tokens: 1479,
    prompt_tokens_details: { cached_tokens: 256 },
  })
})

test("parseSseLine reads Studio events and ignores DONE", () => {
  assert.deepEqual(_internal.parseSseLine('data: {"type":"text_delta","data":{"delta":"hi"}}'), {
    type: "text_delta",
    data: { delta: "hi" },
  })
  assert.equal(_internal.parseSseLine("data: [DONE]"), undefined)
  assert.equal(_internal.parseSseLine("event: ping"), undefined)
})


test("studioChatFromRequest injects a tool bridge prompt when tools are present", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [
      { role: "system", content: "You are Claude Code." },
      { role: "user", content: "read package.json" },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "Read",
          description: "Read a local file",
          parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
        },
      },
    ],
  })
  assert.equal(payload.hasTools, true)
  assert.match(payload.systemPrompt, /EXTERNAL TOOL BRIDGE/)
  assert.match(payload.systemPrompt, /- Read: Read a local file/)
  assert.match(payload.systemPrompt, /You are Claude Code\./)
  assert.match(payload.chat.system_prompt, /<<<TOOL_CALL>>>/)
})

test("studioChatFromRequest skips tools when tool_choice is none", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "Read", description: "x", parameters: {} } }],
    tool_choice: "none",
  })
  assert.equal(payload.hasTools, false)
  assert.doesNotMatch(payload.systemPrompt, /EXTERNAL TOOL BRIDGE/)
})

test("createToolCallStreamParser handles split markers and multiple calls", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
  })
  parser.push("Checking")
  parser.push(" now.\n<<<TOOL_")
  parser.push('CALL>>>{"name":"Read","arguments":{"file_path":"a.txt"}}<<<END_TOOL_')
  parser.push('CALL>>>\nThen <<<TOOL_CALL>>>{"name":"Bash","arguments":{"command":"ls"}}<<<END_TOOL_CALL>>> done')
  parser.finish()
  assert.match(content.join(""), /Checking now\./)
  assert.match(content.join(""), /done$/)
  assert.deepEqual(calls, [
    { name: "Read", arguments: '{"file_path":"a.txt"}' },
    { name: "Bash", arguments: '{"command":"ls"}' },
  ])
})

test("buildPrompt renders previous tool calls and results", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "read a.txt" },
    {
      role: "assistant",
      content: "I will read it.",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "hello from file" },
    { role: "user", content: "continue" },
  ])
  assert.match(result.content, /<<<TOOL_CALL>>>\{"name":"Read","arguments":\{"file_path":"a.txt"\}\}<<<END_TOOL_CALL>>>/)
  assert.match(result.content, /Tool result \(Read\):\nhello from file/)
})


test("createToolCallStreamParser drops malformed blocks and stray end markers", () => {
  const content = []
  const calls = []
  let malformed = 0
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    onMalformed: () => malformed++,
  })
  parser.push("checking...\n")
  parser.push('<<<TOOL_CALL>>>{"name":"Bash","arguments":{"command":"x"}...274 bytes truncated...garbage"]}<<<END_TOOL_CALL>>>\n')
  parser.push('<<<TOOL_CALL>>>{"name":"Read","arguments":{"file_path":"a.txt"}}<<<END_TOOL_CALL>>>\n')
  parser.push("<<<END_TOOL_CALL>>>\nall done")
  parser.finish()
  assert.equal(malformed, 1)
  assert.deepEqual(calls, [{ name: "Read", arguments: '{"file_path":"a.txt"}' }])
  const joined = content.join("")
  assert.doesNotMatch(joined, /TOOL_CALL/)
  assert.match(joined, /checking/)
  assert.match(joined, /all done$/)
})

test("tool bridge prompt asks for one tool call per reply and no placeholders", () => {
  const prompt = _internal.buildToolBridgePrompt(
    [{ name: "Bash", description: "run", parameters: { type: "object", properties: {} } }],
    "auto",
  )
  assert.match(prompt, /每次回复最多调用一个本地工具/)
  assert.match(prompt, /multi_tool_use/)
  assert.match(prompt, /bytes truncated/)
})


test("parser accepts two-angle marker and repairs Windows paths with single backslashes", () => {
  const content = []
  const calls = []
  let malformed = 0
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    onMalformed: () => malformed++,
  })
  parser.push("接下来读票和相关规则。\n")
  parser.push('<<<TOOL_CALL>>{"name":"Read","arguments":{"file_path":"E:\\code\\jbinfo-performance-v2\\.scratch\\issues\\44.md"}}')
  parser.finish()
  assert.equal(malformed, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Read")
  assert.deepEqual(JSON.parse(calls[0].arguments), {
    file_path: "E:\\code\\jbinfo-performance-v2\\.scratch\\issues\\44.md",
  })
  assert.equal(content.join("").trim(), "接下来读票和相关规则。")
})

test("parser accepts spaced markers and fenced JSON", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: () => {},
    onToolCall: (call) => calls.push(call),
    onMalformed: () => assert.fail("should not be malformed"),
  })
  parser.push('<<< TOOL_CALL >>>\n```json\n{"name":"Bash","arguments":{"command":"echo hi\necho bye"}}\n```\n<<< END_TOOL_CALL >>>')
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Bash")
  assert.equal(JSON.parse(calls[0].arguments).command, "echo hi\necho bye")
})
