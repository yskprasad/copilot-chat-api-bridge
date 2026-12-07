/** Generates a Postman v2.1.0 collection exercising the bridge endpoints. */
export function buildPostmanCollection(host: string, port: number): unknown {
    const base = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
    return {
        info: {
            name: 'Copilot Chat API Bridge',
            description:
                'OpenAI-compatible endpoints exposed locally by the Copilot Chat API Bridge VS Code extension. ' +
                'Requests are routed through the VS Code Language Model API to GitHub Copilot models.',
            schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        variable: [
            { key: 'baseUrl', value: base, type: 'string' },
        ],
        auth: { type: 'noauth' },
        item: [
            {
                name: 'Health check',
                request: {
                    method: 'GET',
                    header: [],
                    url: { raw: '{{baseUrl}}/health', host: ['{{baseUrl}}'], path: ['health'] },
                    description: 'Server liveness and owner status.',
                },
            },
            {
                name: 'List models',
                request: {
                    method: 'GET',
                    header: [],
                    url: { raw: '{{baseUrl}}/v1/models', host: ['{{baseUrl}}'], path: ['v1', 'models'] },
                    description: 'OpenAI-compatible model list; ids are VS Code LanguageModelChat ids.',
                },
            },
            {
                name: 'Chat completions',
                request: {
                    method: 'POST',
                    header: [{ key: 'Content-Type', value: 'application/json' }],
                    body: {
                        mode: 'raw',
                        raw: JSON.stringify(
                            {
                                model: 'auto',
                                messages: [
                                    { role: 'system', content: 'You are a concise assistant.' },
                                    { role: 'user', content: 'Say hello from the bridge.' },
                                ],
                                stream: false,
                            },
                            null,
                            2
                        ),
                    },
                    url: {
                        raw: '{{baseUrl}}/v1/chat/completions',
                        host: ['{{baseUrl}}'],
                        path: ['v1', 'chat', 'completions'],
                    },
                    description: 'OpenAI Chat Completions. model accepts an exact model id, a family name, or "auto".',
                },
            },
            {
                name: 'Chat completions (stream)',
                request: {
                    method: 'POST',
                    header: [{ key: 'Content-Type', value: 'application/json' }],
                    body: {
                        mode: 'raw',
                        raw: JSON.stringify(
                            {
                                model: 'auto',
                                messages: [{ role: 'user', content: 'Count to five.' }],
                                stream: true,
                            },
                            null,
                            2
                        ),
                    },
                    url: {
                        raw: '{{baseUrl}}/v1/chat/completions',
                        host: ['{{baseUrl}}'],
                        path: ['v1', 'chat', 'completions'],
                    },
                    description: 'Server-sent events stream of chat.completion.chunk payloads.',
                },
            },
            {
                name: 'Legacy completions',
                request: {
                    method: 'POST',
                    header: [{ key: 'Content-Type', value: 'application/json' }],
                    body: {
                        mode: 'raw',
                        raw: JSON.stringify(
                            { model: 'auto', prompt: 'The capital of France is', max_tokens: 16 },
                            null,
                            2
                        ),
                    },
                    url: {
                        raw: '{{baseUrl}}/v1/completions',
                        host: ['{{baseUrl}}'],
                        path: ['v1', 'completions'],
                    },
                    description: 'Deprecated OpenAI completions shape, served as a single-turn chat.',
                },
            },
            {
                name: 'Responses',
                request: {
                    method: 'POST',
                    header: [{ key: 'Content-Type', value: 'application/json' }],
                    body: {
                        mode: 'raw',
                        raw: JSON.stringify({ model: 'auto', input: 'Explain what this bridge does in one line.' }, null, 2),
                    },
                    url: { raw: '{{baseUrl}}/v1/responses', host: ['{{baseUrl}}'], path: ['v1', 'responses'] },
                    description: 'OpenAI Responses API input shape.',
                },
            },
            {
                name: 'Bridge status',
                request: {
                    method: 'GET',
                    header: [],
                    url: { raw: '{{baseUrl}}/_bridge/status', host: ['{{baseUrl}}'], path: ['_bridge', 'status'] },
                    description: 'Extension-specific status.',
                },
            },
            {
                name: 'Switch model',
                request: {
                    method: 'POST',
                    header: [{ key: 'Content-Type', value: 'application/json' }],
                    body: { mode: 'raw', raw: JSON.stringify({ model: 'auto' }, null, 2) },
                    url: { raw: '{{baseUrl}}/_bridge/model', host: ['{{baseUrl}}'], path: ['_bridge', 'model'] },
                    description: 'Set the owner window default model (id or family).',
                },
            },
            {
                name: 'Restart bridge',
                request: {
                    method: 'POST',
                    header: [],
                    url: { raw: '{{baseUrl}}/_bridge/restart', host: ['{{baseUrl}}'], path: ['_bridge', 'restart'] },
                    description: 'Restart the owner HTTP server.',
                },
            },
            {
                name: 'Stop bridge',
                request: {
                    method: 'POST',
                    header: [],
                    url: { raw: '{{baseUrl}}/_bridge/stop', host: ['{{baseUrl}}'], path: ['_bridge', 'stop'] },
                    description: 'Stop the owner HTTP server.',
                },
            },
        ],
    };
}