import * as vscode from 'vscode';

/** Errors raised by the adapter mapped to OpenAI HTTP semantics. */
export class BridgeError extends Error {
    constructor(
        public readonly httpStatus: number,
        public readonly type: string,
        message: string,
        public readonly code?: string,
        public readonly param?: string
    ) {
        super(message);
        this.name = 'BridgeError';
    }

    toOpenAiBody(): { error: { message: string; type: string; code?: string; param?: string } } {
        return {
            error: {
                message: this.message,
                type: this.type,
                ...(this.code !== undefined ? { code: this.code } : {}),
                ...(this.param !== undefined ? { param: this.param } : {}),
            },
        };
    }
}

export function badRequest(message: string, param?: string): BridgeError {
    return new BridgeError(400, 'invalid_request_error', message, undefined, param);
}

export function notSupported(message: string): BridgeError {
    return new BridgeError(501, 'invalid_request_error', message, 'not_supported');
}

export function serviceUnavailable(message: string): BridgeError {
    return new BridgeError(503, 'api_error', message);
}

export interface NormalizedMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

export interface ChatRequest {
    model?: string;
    messages: NormalizedMessage[];
    stream: boolean;
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    n: number;
}

function contentToString(content: unknown): string {
    if (typeof content === 'string') {
        return content;
    }
    if (Array.isArray(content)) {
        // Accept OpenAI content parts: text, and ignore non-text parts.
        return content
            .map((part) => {
                if (typeof part === 'string') {
                    return part;
                }
                if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
                    return String((part as { text?: string }).text ?? '');
                }
                return '';
            })
            .join('');
    }
    if (content === undefined || content === null) {
        return '';
    }
    return String(content);
}

export function normalizeChatMessages(body: Record<string, unknown>): NormalizedMessage[] {
    const raw = body.messages;
    if (!Array.isArray(raw) || raw.length === 0) {
        throw badRequest("'messages' must be a non-empty array.", 'messages');
    }
    const out: NormalizedMessage[] = [];
    for (const m of raw) {
        if (!m || typeof m !== 'object') {
            throw badRequest("each message must be an object with 'role' and 'content'.", 'messages');
        }
        const role = (m as { role?: unknown }).role;
        const content = contentToString((m as { content?: unknown }).content);
        if (role === 'system') {
            out.push({ role: 'system', content });
        } else if (role === 'user') {
            out.push({ role: 'user', content });
        } else if (role === 'assistant') {
            out.push({ role: 'assistant', content });
        } else if (role === 'tool' || role === 'function') {
            throw badRequest(
                "tool/function roles are not supported in v1: the OpenAI tool-calling round-trip cannot be bridged through the LM API here.",
                'messages'
            );
        } else {
            throw badRequest(`unsupported message role '${String(role)}'.`, 'messages');
        }
    }
    return out;
}

export function parseChatCompletionsBody(body: Record<string, unknown>): ChatRequest {
    validateNoTools(body);
    const messages = normalizeChatMessages(body);
    let n = 1;
    if (body.n !== undefined) {
        n = Number(body.n);
        if (!Number.isFinite(n) || n < 1) {
            throw badRequest("'n' must be a positive number.", 'n');
        }
    }
    return {
        model: typeof body.model === 'string' ? body.model : undefined,
        messages,
        stream: body.stream === true,
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        topP: typeof body.top_p === 'number' ? body.top_p : undefined,
        maxTokens:
            typeof body.max_tokens === 'number'
                ? body.max_tokens
                : typeof body.max_completion_tokens === 'number'
                  ? body.max_completion_tokens
                  : undefined,
        n,
    };
}

function validateNoTools(body: Record<string, unknown>): void {
    for (const key of ['tools', 'functions', 'tool_choice', 'function_call']) {
        if (body[key] !== undefined && body[key] !== null) {
            throw badRequest(
                `'${key}' is not supported in v1: server-side tool execution cannot be bridged through the LM API here.`,
                key
            );
        }
    }
}

/**
 * Normalize a legacy /v1/completions body.
 * `prompt` may be a string or an array of strings.
 */
export function parseLegacyCompletionsBody(body: Record<string, unknown>): ChatRequest {
    validateNoTools(body);
    const prompt = body.prompt;
    let text: string;
    if (typeof prompt === 'string') {
        text = prompt;
    } else if (Array.isArray(prompt) && prompt.every((p) => typeof p === 'string')) {
        text = (prompt as string[]).join('\n');
    } else {
        throw badRequest("'prompt' must be a string or an array of strings.", 'prompt');
    }
    let n = 1;
    if (body.n !== undefined) {
        n = Number(body.n);
        if (!Number.isFinite(n) || n < 1) {
            throw badRequest("'n' must be a positive number.", 'n');
        }
    }
    return {
        model: typeof body.model === 'string' ? body.model : undefined,
        messages: [{ role: 'user', content: text }],
        stream: body.stream === true,
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        topP: typeof body.top_p === 'number' ? body.top_p : undefined,
        maxTokens:
            typeof body.max_tokens === 'number'
                ? body.max_tokens
                : typeof body.max_completion_tokens === 'number'
                  ? body.max_completion_tokens
                  : undefined,
        n,
    };
}

/**
 * Normalize a /v1/responses body.
 * `input` may be a string or an array of message objects / response items.
 */
export function parseResponsesBody(body: Record<string, unknown>): ChatRequest {
    validateNoTools(body);
    const input = body.input;
    let messages: NormalizedMessage[] = [];
    if (typeof input === 'string') {
        messages = [{ role: 'user', content: input }];
    } else if (Array.isArray(input)) {
        messages = normalizeChatMessages({ messages: input });
    } else if (body.messages !== undefined) {
        // Some clients send both `messages` and `input`; prefer messages.
        messages = normalizeChatMessages(body);
    } else {
        throw badRequest("'input' must be a string or an array of messages.", 'input');
    }
    if (messages.length === 0) {
        throw badRequest("'input' must not be empty.", 'input');
    }
    return {
        model: typeof body.model === 'string' ? body.model : undefined,
        messages,
        stream: body.stream === true,
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        topP: typeof body.top_p === 'number' ? body.top_p : undefined,
        maxTokens:
            typeof body.max_tokens === 'number'
                ? body.max_tokens
                : typeof body.max_completion_tokens === 'number'
                  ? body.max_completion_tokens
                  : undefined,
        n: 1,
    };
}

export interface ModelInfo {
    id: string;
    name: string;
    vendor: string;
    family: string;
    version: string;
    maxInputTokens: number;
    chat: vscode.LanguageModelChat;
}

/** Resolve a desired model (id or family, from request or setting) to a chat model. */
export async function resolveModel(
    desired: string | undefined,
    fallback: string | undefined
): Promise<ModelInfo> {
    const attemptOrder: Array<string | undefined> = [desired, fallback];
    const all = await vscode.lm.selectChatModels();
    for (const want of attemptOrder) {
        if (!want) {
            continue;
        }
        const byId = await vscode.lm.selectChatModels({ id: want });
        if (byId.length > 0) {
            return toModelInfo(byId[0]);
        }
        const byFamily = await vscode.lm.selectChatModels({ family: want });
        if (byFamily.length > 0) {
            return toModelInfo(byFamily[0]);
        }
    }
    // Auto-select: prefer a Copilot-vendor model, otherwise the first available.
    const copilot = all.filter((m) => /copilot/i.test(m.vendor));
    const chosen = copilot.length > 0 ? copilot[0] : all[0];
    if (!chosen) {
        throw serviceUnavailable(
            'No language models are available. GitHub Copilot (trial or subscription) with Copilot Chat is required. ' +
                'Install/activate Copilot Chat, then retry.'
        );
    }
    return toModelInfo(chosen);
}

export function toModelInfo(chat: vscode.LanguageModelChat): ModelInfo {
    return {
        id: chat.id,
        name: chat.name,
        vendor: chat.vendor,
        family: chat.family,
        version: chat.version,
        maxInputTokens: chat.maxInputTokens,
        chat,
    };
}

function buildLmRequest(req: ChatRequest): vscode.LanguageModelChatRequestOptions {
    const modelOptions: Record<string, unknown> = {};
    if (req.temperature !== undefined) {
        modelOptions.temperature = req.temperature;
    }
    if (req.topP !== undefined) {
        modelOptions.topP = req.topP;
    }
    if (req.maxTokens !== undefined) {
        modelOptions.max_tokens = req.maxTokens;
        modelOptions.maxTokens = req.maxTokens;
    }
    const options: vscode.LanguageModelChatRequestOptions = {
        justification:
            'The Copilot Chat API Bridge forwards your local OpenAI-shaped request to this model on your behalf.',
    };
    if (Object.keys(modelOptions).length > 0) {
        options.modelOptions = modelOptions;
    }
    return options;
}

/**
 * Fold system messages into the first user turn (stable LM API has no System role).
 */
export function buildLmMessages(req: ChatRequest): vscode.LanguageModelChatMessage[] {
    const out: vscode.LanguageModelChatMessage[] = [];
    const systemParts = req.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .filter((c) => c.length > 0);
    let systemInjected = systemParts.length === 0;
    for (const m of req.messages) {
        if (m.role === 'system') {
            continue;
        }
        let content = m.content;
        if (!systemInjected && systemParts.length > 0) {
            content = `${systemParts.join('\n')}\n\n---\n\n${content}`;
            systemInjected = true;
        }
        out.push(
            m.role === 'user'
                ? vscode.LanguageModelChatMessage.User(content)
                : vscode.LanguageModelChatMessage.Assistant(content)
        );
    }
    if (out.length === 0) {
        // Only system messages: send them as a user turn.
        out.push(vscode.LanguageModelChatMessage.User(systemParts.join('\n')));
    }
    return out;
}

function isCancel(err: unknown): boolean {
    return (
        typeof err === 'object' &&
        err !== null &&
        (err as { name?: string }).name === 'Canceled'
    );
}

/** Map a LanguageModelError (or any thrown error) to an OpenAI-style BridgeError. */
export function mapLmError(err: unknown): BridgeError {
    if (err instanceof BridgeError) {
        return err;
    }
    if (isCancel(err)) {
        return serviceUnavailable('The request was cancelled.');
    }
    const code = (err as { code?: string })?.code;
    switch (code) {
        case 'NoPermissions':
            return new BridgeError(
                403,
                'permission_error',
                'Language model access has not been granted. Use the Bridge view (Authorize access) or the Authorize command to grant access, then retry.',
                'no_permissions'
            );
        case 'Blocked':
            return new BridgeError(
                429,
                'rate_limit_error',
                'The language model request was blocked (quota, policy or rate limit). Please retry later.',
                'blocked'
            );
        case 'NotFound':
            return new BridgeError(
                404,
                'invalid_request_error',
                'The requested language model is no longer available.',
                'model_not_found',
                'model'
            );
        default:
            return new BridgeError(
                500,
                'api_error',
                `Unexpected language model error: ${err instanceof Error ? err.message : String(err)}`
            );
    }
}

export interface LmStreamResult {
    modelInfo: ModelInfo;
    /** Yields raw text deltas as they arrive. */
    text: AsyncGenerator<string, void, unknown>;
    /** Aggregate all text after streaming completes. */
    aggregate: () => Promise<string>;
}

/** Start an inference request. Returns a stream of text deltas and a final aggregate. */
export async function startInference(
    req: ChatRequest,
    desiredModel: string | undefined,
    fallbackModel: string | undefined,
    token: vscode.CancellationToken
): Promise<LmStreamResult> {
    const modelInfo = await resolveModel(desiredModel, fallbackModel);

    if (typeof modelInfo.maxInputTokens === 'number' && modelInfo.maxInputTokens > 0) {
        const totalText = req.messages.map((m) => m.content).join('\n');
        let estimated = 0;
        try {
            estimated = await modelInfo.chat.countTokens(totalText, token);
        } catch {
            estimated = 0;
        }
        // Rough headroom for the completion; reject clearly oversized prompts.
        if (estimated > modelInfo.maxInputTokens) {
            throw new BridgeError(
                400,
                'invalid_request_error',
                `Prompt exceeds the model's context window (~${estimated} tokens > ${modelInfo.maxInputTokens} max input tokens).`,
                'context_length_exceeded',
                'messages'
            );
        }
    }

    const lmMessages = buildLmMessages(req);
    const options = buildLmRequest(req);

    let response: vscode.LanguageModelChatResponse;
    try {
        response = await modelInfo.chat.sendRequest(lmMessages, options, token);
    } catch (err) {
        throw mapLmError(err);
    }

    let aggregated = '';
    const text = (async function* () {
        try {
            for await (const chunk of response.text) {
                if (token.isCancellationRequested) {
                    return;
                }
                aggregated += chunk;
                yield chunk;
            }
        } catch (err) {
            throw mapLmError(err);
        }
    })();

    return {
        modelInfo,
        text,
        aggregate: async () => {
            for await (const _ of text) {
                void _;
            }
            return aggregated;
        },
    };
}