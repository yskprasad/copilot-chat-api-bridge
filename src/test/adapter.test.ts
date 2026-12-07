import { test } from 'node:test';
import * as assert from 'node:assert';
import {
    BridgeError,
    parseChatCompletionsBody,
    parseLegacyCompletionsBody,
    parseResponsesBody,
    normalizeChatMessages,
} from '../server/lmAdapter';

function expectBadRequest(fn: () => unknown, status = 400): void {
    try {
        fn();
    } catch (err) {
        assert.ok(err instanceof BridgeError, 'expected a BridgeError');
        assert.strictEqual((err as BridgeError).httpStatus, status);
        return;
    }
    assert.fail('expected BridgeError to be thrown');
}

test('chat completions: simple messages', () => {
    const req = parseChatCompletionsBody({
        model: 'auto',
        messages: [
            { role: 'system', content: 'Be terse.' },
            { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        ],
        stream: true,
        temperature: 0.2,
        max_tokens: 100,
    });
    assert.strictEqual(req.model, 'auto');
    assert.strictEqual(req.messages.length, 2);
    assert.deepStrictEqual(req.messages[1], { role: 'user', content: 'Hi' });
    assert.strictEqual(req.stream, true);
    assert.strictEqual(req.maxTokens, 100);
});

test('chat completions: max_completion_tokens alias', () => {
    const req = parseChatCompletionsBody({
        messages: [{ role: 'user', content: 'hi' }],
        max_completion_tokens: 42,
    });
    assert.strictEqual(req.maxTokens, 42);
});

test('chat completions: rejects tools/functions', () => {
    expectBadRequest(() =>
        parseChatCompletionsBody({
            messages: [{ role: 'user', content: 'hi' }],
            tools: [{ type: 'function' }],
        })
    );
    expectBadRequest(() =>
        parseChatCompletionsBody({
            messages: [{ role: 'user', content: 'hi' }],
            functions: [{ name: 'f' }],
        })
    );
});

test('chat completions: rejects invalid n', () => {
    expectBadRequest(() =>
        parseChatCompletionsBody({ messages: [{ role: 'user', content: 'x' }], n: 0 })
    );
});

test('chat completions: empty messages rejected', () => {
    expectBadRequest(() => parseChatCompletionsBody({ messages: [] }));
    expectBadRequest(() => parseChatCompletionsBody({}));
});

test('normalizeChatMessages: rejects tool role', () => {
    expectBadRequest(() => normalizeChatMessages({ messages: [{ role: 'tool', content: 'x' }] }));
});

test('legacy completions: string and array prompt', () => {
    const a = parseLegacyCompletionsBody({ prompt: 'hello' });
    assert.deepStrictEqual(a.messages[0], { role: 'user', content: 'hello' });
    const b = parseLegacyCompletionsBody({ prompt: ['line1', 'line2'] });
    assert.strictEqual((b.messages[0] as { content: string }).content, 'line1\nline2');
    expectBadRequest(() => parseLegacyCompletionsBody({ prompt: 42 }));
});

test('responses: string and array input', () => {
    const a = parseResponsesBody({ input: 'ping' });
    assert.deepStrictEqual(a.messages[0], { role: 'user', content: 'ping' });
    const b = parseResponsesBody({
        input: [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'usr' },
        ],
    });
    assert.strictEqual(b.messages.length, 2);
    expectBadRequest(() => parseResponsesBody({}));
});

test('bridge errors carry OpenAI-shaped bodies', () => {
    const err = new BridgeError(503, 'api_error', 'try later');
    const body = err.toOpenAiBody() as { error: { message: string; type: string } };
    assert.strictEqual(body.error.type, 'api_error');
    assert.strictEqual(body.error.message, 'try later');

    const bad = new BridgeError(400, 'invalid_request_error', 'nope', 'not_supported', 'tools');
    const b2 = bad.toOpenAiBody() as { error: { code?: string; param?: string } };
    assert.strictEqual(b2.error.code, 'not_supported');
    assert.strictEqual(b2.error.param, 'tools');
});