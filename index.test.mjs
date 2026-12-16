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
  assert.equal(row.tool_call, false)
  assert.equal(row.capabilities.toolcall, false)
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
