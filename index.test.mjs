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
  assert.equal(result.transcript, "")
  assert.equal(result.latestIsTool, false)
})

test("buildPrompt puts history in transcript and latest user message in content", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "q1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ])
  assert.equal(result.content, "q2")
  assert.match(result.transcript, /\[USER\]\nq1/)
  assert.match(result.transcript, /\[ASSISTANT\]\na1/)
})

test("buildPrompt renders previous tool calls as JSON and results as TOOL RESULT", () => {
  const result = _internal.buildPrompt([
    { role: "user", content: "read a.txt" },
    {
      role: "assistant",
      content: "I will read it.",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"file_path":"a.txt"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "hello from file" },
  ])
  assert.match(result.transcript, /"name":"Read","arguments":\{"file_path":"a.txt"\}/)
  assert.doesNotMatch(result.transcript, /<<<TOOL_CALL>>>/)
  assert.match(result.content, /^\[TOOL RESULT: Read\]\nhello from file/)
  assert.equal(result.latestIsTool, true)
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

test("rowFromStudioModel exposes limits and tool capability", () => {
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

test("studioChatFromRequest injects a JSON tool bridge and keeps history in system prompt", () => {
  const payload = _internal.studioChatFromRequest({
    model: "step-5",
    messages: [
      { role: "system", content: "You are Claude Code." },
      { role: "user", content: "read package.json" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: '{"file_path":"package.json"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "file content" },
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
  assert.match(payload.systemPrompt, /\{"name":"<工具名>","arguments":\{\.\.\.\}\}/)
  assert.doesNotMatch(payload.systemPrompt, /<<<TOOL_CALL>>>/)
  assert.doesNotMatch(payload.systemPrompt, /=== CONVERSATION SO FAR/)
  assert.doesNotMatch(payload.systemPrompt, /read package\.json/)
  assert.match(payload.content, /=== CONVERSATION SO FAR/)
  assert.match(payload.content, /\[USER\]\nread package\.json/)
  assert.match(payload.content, /"name":"Read","arguments":\{"file_path":"package\.json"\}/)
  assert.match(payload.content, /\[CURRENT MESSAGE\]\n\[TOOL RESULT: Read\]\nfile content/)
  assert.match(payload.content, /继续作为 assistant/)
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

test("parser reads a bare JSON tool call object", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read", "Bash"],
  })
  parser.push('{"name":"Read",')
  parser.push('"arguments":{"file_path":"a.txt"}}')
  parser.finish()
  assert.deepEqual(calls, [{ name: "Read", arguments: '{"file_path":"a.txt"}' }])
  assert.equal(content.join(""), "")
})

test("parser repairs Windows paths in bare JSON tool calls", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: () => {},
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read"],
  })
  const BS = String.fromCharCode(92)
  parser.push('{"name":"Read","arguments":{"file_path":"E:' + BS + 'code' + BS + 'x.md"}}')
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Read")
  assert.deepEqual(JSON.parse(calls[0].arguments), { file_path: "E:" + BS + "code" + BS + "x.md" })
})

test("parser keeps non-tool JSON and text as content", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Read"],
  })
  parser.push('Here is data: {"x":1} and done.')
  parser.finish()
  assert.equal(calls.length, 0)
  assert.match(content.join(""), /Here is data: \{"x":1\} and done\./)
})

test("parser still accepts legacy markers, including split and malformed variants", () => {
  const content = []
  const calls = []
  let malformed = 0
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    onMalformed: () => malformed++,
    localToolNames: ["Read", "Bash"],
  })
  parser.push("Checking")
  parser.push(" now.\n<<<TOOL_")
  parser.push('CALL>>>{"name":"Read","arguments":{"file_path":"a.txt"}}<<<END_TOOL_')
  parser.push('CALL>>>\n<<<TOOL_CALL*>>> </parameter> </tool_call_24b82c79>\n')
  parser.push('<<<TOOL_CALL>>>{"name":"Bash","arguments":{"command":"ls"}}<<<END_TOOL_CALL>>>\n')
  parser.push("<<<END_TOOL_CALL>>> done")
  parser.finish()
  assert.deepEqual(calls, [
    { name: "Read", arguments: '{"file_path":"a.txt"}' },
    { name: "Bash", arguments: '{"command":"ls"}' },
  ])
  const joined = content.join("")
  assert.match(joined, /Checking now\./)
  assert.doesNotMatch(joined, /TOOL_CALL|tool_call_24b82c79|parameter/)
  assert.match(joined, /done$/)

  // A marker block with only garbage is dropped instead of shown as text.
  const badContent = []
  let badMalformed = 0
  const badParser = _internal.createToolCallStreamParser({
    onContent: (text) => badContent.push(text),
    onToolCall: () => {},
    onMalformed: () => badMalformed++,
    localToolNames: ["Read"],
  })
  badParser.push('<<<TOOL_CALL*>>> </parameter> </tool_call_24b82c79>')
  badParser.finish()
  assert.equal(badMalformed, 1)
  assert.equal(badContent.join(""), "")
})

test("parser reads fenced JSON tool calls", () => {
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: () => {},
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Bash"],
  })
  parser.push('```json\n{"name":"Bash","arguments":{"command":"echo hi\\necho bye"}}\n```\n')
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "Bash")
  assert.equal(JSON.parse(calls[0].arguments).command, "echo hi\necho bye")
})

test("parser converts Studio XML-style tool calls and hides the raw markup", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["Skill"],
  })
  parser.push("准备一下。\n<tool_call_24b82c79>\n<function=name>\nSkill\n</parameter>\n<parameter=arguments>\n")
  parser.push('{"skill": "meegle", "args": "查询长护险两个 Bug"}\n</parameter>\n</function>\n</tool_call_24b82c79>\n')
  parser.push("done")
  parser.finish()
  assert.deepEqual(calls, [{ name: "Skill", arguments: '{"skill":"meegle","args":"查询长护险两个 Bug"}' }])
  const joined = content.join("")
  assert.match(joined, /准备一下。/)
  assert.match(joined, /done$/)
  assert.doesNotMatch(joined, /tool_call_|function=|parameter/)
})

test("tool bridge prompt asks for one JSON tool per reply and forbids XML markers", () => {
  const prompt = _internal.buildToolBridgePrompt(
    [{ name: "Bash", description: "run", parameters: { type: "object", properties: {} } }],
    "auto",
  )
  assert.match(prompt, /每次回复最多调用一个本地工具/)
  assert.match(prompt, /\{"name":"<工具名>","arguments":\{\.\.\.\}\}/)
  assert.match(prompt, /multi_tool_use/)
  assert.match(prompt, /不要输出任何尖括号标记或 XML\/HTML 标签/)
})

test("estimated usage includes cached prompt prefix tokens", () => {
  const key = "cache-test-" + Math.random()
  const p1 = "system prompt\n\n[USER]\nhello world"
  _internal.rememberPrompt(key, p1)
  const p2 = "system prompt\n\n[USER]\nhello world\nmore"
  const cached = _internal.estimatePromptCache(key, p2)
  assert.ok(cached > 1024)
  const usage = _internal.estimateUsage(p2, ["hi"], cached)
  assert.ok(usage.prompt_tokens_details.cached_tokens > 0)
  assert.ok(usage.prompt_tokens_details.cached_tokens <= usage.prompt_tokens)
})


test("parser strips stray XML closing tags after a JSON tool call", () => {
  const content = []
  const calls = []
  const parser = _internal.createToolCallStreamParser({
    onContent: (text) => content.push(text),
    onToolCall: (call) => calls.push(call),
    localToolNames: ["bash"],
  })
  parser.push('{"name":"bash","arguments":{"command":"ls"}}\n</parameter>\n</function>\n</tool_call_24b82c79>\n')
  parser.push("next")
  parser.finish()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "bash")
  assert.match(content.join(""), /next$/)
  assert.doesNotMatch(content.join(""), /parameter|function|tool_call_/)
})

test("parseXmlToolCall handles function attribute form", () => {
  const raw = '<function=bash>\n<parameter=command>\n{"command":"ls"}\n</parameter>\n</function>'
  assert.deepEqual(_internal.parseXmlToolCall(raw), { name: "bash", arguments: '{"command":"ls"}' })
})
