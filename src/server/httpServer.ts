import * as http from 'node:http';
import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import {
    BridgeError,
    ChatRequest,
    ModelInfo,
    badRequest,
    mapLmError,
    notSupported,
    parseChatCompletionsBody,
    parseLegacyCompletionsBody,
    parseResponsesBody,
    resolveModel,
    serviceUnavailable,
    startInference,
    toModelInfo,
} from './lmAdapter';
import { BridgeSettings, isLocalhostHost } from '../bridge/state';
import { Logger } from '../logging/logger';

export interface BridgeServerHooks {
    getSettings(): BridgeSettings;
    getFallbackModel(): string;
    setModelSelection(modelIdOrFamily: string | undefined, source: 'request' | 'control'): Promise<void>;
    onOwnerStop(): void;
    onOwnerRestart(): void;
    logger: Logger;
    getUptimeSec(): number;
    getActiveRequests(): number;
    getAccessState(): 'granted' | 'pending' | 'denied' | 'unchecked';
    /** False when LM access is not granted yet (inference must return 503). */
    canInfer(): boolean;
    inferenceUnavailableReason(): string;
}

function genId(prefix: string): string {
    return `${prefix}-${crypto.randomUUID()}`;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
}

function sendOpenAiError(res: http.ServerResponse, err: BridgeError): void {
    sendJson(res, err.httpStatus, err.toOpenAiBody());
}

function readBody(req: http.IncomingMessage, limitBytes = 32 * 1024 * 1024): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limitBytes && !done) {
                done = true;
                reject(badRequest('Request body too large.'));
                req.destroy();
            }
            chunks.push(chunk);
        });
        req.on('error', (err) => {
            if (!done) {
                done = true;
                reject(err);
            }
        });
        req.on('end', () => {
            if (done) {
                return;
            }
            done = true;
            const raw = Buffer.concat(chunks).toString('utf8');
            if (!raw) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    reject(badRequest('Request body must be a JSON object.'));
                    return;
                }
                resolve(parsed as Record<string, unknown>);
            } catch {
                reject(badRequest('Request body is not valid JSON.'));
            }
        });
    });
}

/** FIFO semaphore capping concurrent inference requests. Limit 0 = unlimited. */
class RequestQueue {
    private active = 0;
    private waiters: Array<() => void> = [];

    constructor(private getLimit: () => number) {}

    get activeCount(): number {
        return this.active;
    }

    get queuedCount(): number {
        return this.waiters.length;
    }

    async run<T>(fn: () => Promise<T>): Promise<T> {
        const limit = this.getLimit();
        if (limit > 0 && this.active >= limit) {
            await new Promise<void>((resolve) => {
                this.waiters.push(resolve);
            });
        }
        this.active++;
        try {
            return await fn();
        } finally {
            this.active--;
            const next = this.waiters.shift();
            if (next) {
                next();
            }
        }
    }
}

export class HttpServerManager {
    private server: http.Server | undefined;
    private startedAt = 0;
    private currentModel: ModelInfo | undefined;
    private readonly queue = new RequestQueue(() => this.hooks.getSettings().maxConcurrentRequests);

    constructor(private hooks: BridgeServerHooks) {}

    get running(): boolean {
        return this.server !== undefined;
    }

    getModelId(): string {
        return this.currentModel?.id ?? '';
    }

    getModelLabel(): string {
        return this.currentModel?.name ?? '';
    }

    getActiveRequests(): number {
        return this.queue.activeCount;
    }

    getQueuedRequests(): number {
        return this.queue.queuedCount;
    }

    /** Attempts to bind host:port. Rejects with EADDRINUSE if another window already owns the server. */
    async start(): Promise<void> {
        if (this.server) {
            return;
        }
        const settings = this.hooks.getSettings();
        if (!isLocalhostHost(settings.host)) {
            this.hooks.logger.warn('Binding to a non-localhost address; the server may become network-reachable', {
                host: settings.host,
            });
        }
        const server = http.createServer((req, res) => {
            void this.handle(req, res);
        });

        await new Promise<void>((resolve, reject) => {
            const onError = (err: NodeJS.ErrnoException): void => {
                server.removeListener('listening', onListening);
                reject(err);
            };
            const onListening = (): void => {
                server.removeListener('error', onError);
                resolve();
            };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(settings.port, settings.host);
        });

        this.server = server;
        this.startedAt = Date.now();
        this.hooks.logger.info('Server listening', { host: settings.host, port: settings.port });
    }


    async stop(): Promise<void> {
        const server = this.server;
        if (!server) {
            return;
        }
        this.server = undefined;
        await new Promise<void>((resolve) => {
            server.close(() => resolve());
            // Force-close idle keep-alive sockets so stop is prompt.
            server.closeIdleConnections?.();
        });
        this.currentModel = undefined;
        this.hooks.logger.info('Server stopped');
    }

    async restart(): Promise<void> {
        await this.stop();
        await this.start();
    }

    async setModel(desired: string | undefined): Promise<ModelInfo> {
        const info = await resolveModel(desired, this.hooks.getFallbackModel());
        this.currentModel = info;
        this.hooks.logger.info('Model selected', { model: info.id, family: info.family, vendor: info.vendor });
        return info;
    }

    private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        const url = req.url ?? '/';
        const method = (req.method ?? 'GET').toUpperCase();
        try {
            if (method === 'GET' && url === '/health') {
                this.handleHealth(res);
                return;
            }
            if (method === 'GET' && url === '/v1/models') {
                await this.handleListModels(res);
                return;
            }
            if (method === 'POST' && url === '/v1/chat/completions') {
                await this.queue.run(() =>
                    this.handleOpenAiEndpoint(req, res, 'chat', parseChatCompletionsBody)
                );
                return;
            }
            if (method === 'POST' && url === '/v1/completions') {
                await this.queue.run(() =>
                    this.handleOpenAiEndpoint(req, res, 'legacy', parseLegacyCompletionsBody)
                );
                return;
            }
            if (method === 'POST' && url === '/v1/responses') {
                await this.queue.run(() =>
                    this.handleOpenAiEndpoint(req, res, 'responses', parseResponsesBody)
                );
                return;
            }
            if (method === 'GET' && url === '/_bridge/status') {
                this.handleBridgeStatus(res);
                return;
            }
            if (method === 'POST' && url === '/_bridge/stop') {
                this.hooks.onOwnerStop();
                sendJson(res, 200, { ok: true, action: 'stop' });
                return;
            }
            if (method === 'POST' && url === '/_bridge/restart') {
                this.hooks.onOwnerRestart();
                sendJson(res, 200, { ok: true, action: 'restart' });
                return;
            }
            if (method === 'POST' && url === '/_bridge/model') {
                const body = await readBody(req);
                const model = typeof body.model === 'string' ? body.model : undefined;
                if (!model) {
                    throw badRequest("'model' must be a non-empty string.", 'model');
                }
                await this.hooks.setModelSelection(model, 'control');
                sendJson(res, 200, { ok: true, action: 'model', model });
                return;
            }
            if (url.startsWith('/v1/')) {
                throw notSupported(
                    `${url} is not supported: the VS Code Language Model API exposes chat models only.`
                );
            }
            sendJson(res, 404, {
                error: {
                    message: `Unknown route: ${method} ${url}`,
                    type: 'invalid_request_error',
                    code: 'not_found',
                },
            });
        } catch (err) {
            const bridgeErr = err instanceof BridgeError ? err : mapLmError(err);
            if (!res.headersSent) {
                sendOpenAiError(res, bridgeErr);
            }
            this.hooks.logger.warn('Request failed', {
                method,
                path: url,
                status: bridgeErr.httpStatus,
                error: bridgeErr.message,
            });
        }
    }

    private handleHealth(res: http.ServerResponse): void {
        const settings = this.hooks.getSettings();
        sendJson(res, 200, {
            status: 'running',
            role: 'owner',
            host: settings.host,
            port: settings.port,
            model: this.currentModel?.id ?? '',
            uptimeSec: this.hooks.getUptimeSec(),
            activeRequests: this.getActiveRequests(),
            access: this.hooks.getAccessState(),
        });
    }

    private handleBridgeStatus(res: http.ServerResponse): void {
        const settings = this.hooks.getSettings();
        sendJson(res, 200, {
            status: 'running',
            role: 'owner',
            host: settings.host,
            port: settings.port,
            model: this.currentModel?.id ?? '',
            modelLabel: this.getModelLabel(),
            uptimeSec: this.hooks.getUptimeSec(),
            activeRequests: this.getActiveRequests(),
            queuedRequests: this.getQueuedRequests(),
            access: this.hooks.getAccessState(),
            control: ['GET /_bridge/status', 'POST /_bridge/stop', 'POST /_bridge/restart', 'POST /_bridge/model'],
        });
    }

    private async handleListModels(res: http.ServerResponse): Promise<void> {
        const models = await vscode.lm.selectChatModels();
        sendJson(res, 200, {
            object: 'list',
            data: models.map((m) => {
                const info = toModelInfo(m);
                return {
                    id: info.id,
                    object: 'model',
                    created: Math.floor(Date.now() / 1000),
                    owned_by: info.vendor || 'unknown',
                };
            }),
        });
    }

    private async handleOpenAiEndpoint(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        flavor: 'chat' | 'legacy' | 'responses',
        parse: (body: Record<string, unknown>) => ChatRequest
    ): Promise<void> {
        const body = await readBody(req);
        const parsed = parse(body);
        const settings = this.hooks.getSettings();
        const path = req.url ?? '';
        const started = Date.now();

        if (parsed.n > 1) {
            this.hooks.logger.warn('n>1 requested; serving a single choice', { n: parsed.n });
        }
        if (parsed.stream && !settings.enableStreaming) {
            throw badRequest(
                'Streaming is disabled by the copilotChatApiBridge.server.enableStreaming setting.',
                'stream'
            );
        }
        if (!this.hooks.canInfer()) {
            throw serviceUnavailable(this.hooks.inferenceUnavailableReason());
        }

        const idFlavor =
            flavor === 'legacy' ? 'cmpl-bridge' : flavor === 'responses' ? 'resp-bridge' : 'chatcmpl-bridge';
        const id = genId(idFlavor);
        const created = Math.floor(Date.now() / 1000);
        const desiredModel = parsed.model ?? this.currentModel?.id;

        const tokenSource = new vscode.CancellationTokenSource();
        const cancelFromClient = (): void => {
            if (!res.writableEnded) {
                tokenSource.cancel();
            }
        };
        res.once('close', () => {
            if (!res.writableEnded) {
                tokenSource.cancel();
                this.hooks.logger.info('Client disconnected; cancelling inference', {
                    method: req.method,
                    path,
                });
            }
        });

        let timeout: NodeJS.Timeout | undefined;
        const timeoutMs = settings.requestTimeoutMs;
        if (timeoutMs > 0) {
            timeout = setTimeout(() => {
                this.hooks.logger.warn('Request timeout reached; cancelling inference', {
                    method: req.method,
                    path,
                    timeoutMs,
                });
                tokenSource.cancel();
            }, timeoutMs);
        }

        try {
            await this.runInference(parsed, desiredModel, id, created, tokenSource.token, res, flavor);
            this.hooks.logger.info('Response completed', {
                method: req.method,
                path,
                status: 200,
                durationMs: Date.now() - started,
            });
        } catch (err) {
            const bridgeErr = mapLmError(err);
            if (!res.headersSent) {
                if (bridgeErr.httpStatus >= 500) {
                    this.hooks.logger.error('Inference failed', {
                        method: req.method,
                        path,
                        durationMs: Date.now() - started,
                        error: bridgeErr.message,
                    });
                } else {
                    this.hooks.logger.warn('Request failed', {
                        method: req.method,
                        path,
                        status: bridgeErr.httpStatus,
                        durationMs: Date.now() - started,
                        error: bridgeErr.message,
                    });
                }
                sendOpenAiError(res, bridgeErr);
            } else {
                this.hooks.logger.warn('Stream failed mid-response', {
                    method: req.method,
                    path,
                    error: bridgeErr.message,
                });
                if (!res.destroyed && !res.writableEnded) {
                    try {
                        res.write(`data: ${JSON.stringify({ error: bridgeErr.toOpenAiBody().error })}\n\n`);
                        res.end();
                    } catch {
                        // Socket already gone; nothing to do.
                    }
                }
            }
        } finally {
            if (timeout) {
                clearTimeout(timeout);
            }
            tokenSource.dispose();
        }
    }

    private async runInference(
        req: ChatRequest,
        desiredModel: string | undefined,
        id: string,
        created: number,
        token: vscode.CancellationToken,
        res: http.ServerResponse,
        flavor: 'chat' | 'legacy' | 'responses'
    ): Promise<void> {
        const result = await startInference(req, desiredModel, this.hooks.getFallbackModel(), token);
        const model = result.modelInfo.id;

        if (req.stream) {
            await this.writeStream(result, id, created, res, flavor);
            return;
        }

        let text = '';
        for await (const delta of result.text) {
            text += delta;
        }

        if (res.destroyed || token.isCancellationRequested) {
            throw new BridgeError(503, 'api_error', 'Request was cancelled.');
        }

        // Prompt token count is approximate: measure against the raw prompt text.
        let promptTokens = Math.ceil(text.length / 4);
        try {
            promptTokens = await result.modelInfo.chat.countTokens(
                req.messages.map((m) => m.content).join('\n'),
                token
            );
        } catch {
            // Keep the estimate.
        }
        const completionTokens = Math.ceil(text.length / 4);
        const usage = {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
        };

        if (flavor === 'legacy') {
            sendJson(res, 200, {
                id,
                object: 'text_completion',
                created,
                model,
                choices: [{ index: 0, text, finish_reason: 'stop' }],
                usage,
            });
        } else if (flavor === 'responses') {
            sendJson(res, 200, {
                id,
                object: 'response',
                created,
                model,
                status: 'completed',
                output: [
                    {
                        type: 'message',
                        id: `${id}-msg`,
                        role: 'assistant',
                        content: [{ type: 'output_text', text }],
                    },
                ],
                usage: {
                    input_tokens: usage.prompt_tokens,
                    output_tokens: usage.completion_tokens,
                    total_tokens: usage.total_tokens,
                },
            });
        } else {
            sendJson(res, 200, {
                id,
                object: 'chat.completion',
                created,
                model,
                choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
                usage,
            });
        }
    }

    private async writeStream(
        result: { text: AsyncGenerator<string, void, unknown>; modelInfo: ModelInfo },
        id: string,
        created: number,
        res: http.ServerResponse,
        flavor: 'chat' | 'legacy' | 'responses'
    ): Promise<void> {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });

        const model = result.modelInfo.id;

        const writeEvent = (payload: object): void => {
            if (!res.destroyed && !res.writableEnded) {
                res.write(`data: ${JSON.stringify(payload)}\n\n`);
            }
        };
        const writeDone = (): void => {
            if (!res.destroyed && !res.writableEnded) {
                res.write('data: [DONE]\n\n');
                res.end();
            }
        };

        if (flavor === 'responses') {
            writeEvent({ type: 'response.created', response: { id, object: 'response', created, status: 'in_progress' } });
        } else if (flavor === 'chat') {
            writeEvent({
                id,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
            });
        }

        let streamError: BridgeError | undefined;
        try {
            for await (const delta of result.text) {
                writeEvent(deltaToEvent(flavor, id, created, model, delta));
            }
        } catch (err) {
            streamError = mapLmError(err);
        }

        if (!streamError) {
            if (flavor === 'responses') {
                writeEvent({ type: 'response.completed', response: { id, object: 'response', created, status: 'completed' } });
            } else if (flavor === 'legacy') {
                writeEvent({
                    id,
                    object: 'text_completion',
                    created,
                    model,
                    choices: [{ index: 0, text: '', finish_reason: 'stop' }],
                });
            } else {
                writeEvent({
                    id,
                    object: 'chat.completion.chunk',
                    created,
                    model,
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                });
            }
            writeDone();
        } else {
            // Emit an SSE error frame then close so SDKs surface the failure.
            writeEvent({ error: streamError.toOpenAiBody().error });
            writeDone();
            throw streamError;
        }
    }
}

function deltaToEvent(
    flavor: 'chat' | 'legacy' | 'responses',
    id: string,
    created: number,
    model: string,
    delta: string
): object {
    if (flavor === 'responses') {
        return {
            type: 'response.output_text.delta',
            item_id: `${id}-msg`,
            output_index: 0,
            content_index: 0,
            delta,
        };
    }
    if (flavor === 'legacy') {
        return {
            id,
            object: 'text_completion',
            created,
            model,
            choices: [{ index: 0, text: delta, finish_reason: null }],
        };
    }
    return {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
    };
}