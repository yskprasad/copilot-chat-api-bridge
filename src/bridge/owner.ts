import * as http from 'node:http';
import * as vscode from 'vscode';
import { Logger } from '../logging/logger';
import { AccessState, BridgeSettings, BridgeStatus, getSettings } from './state';
import { HttpServerManager } from '../server/httpServer';
import { toModelInfo } from '../server/lmAdapter';

const MODEL_MEMENTO_KEY = 'copilotChatApiBridge.selectedModel';
const FOLLOWER_POLL_MS = 2000;
const FOLLOWER_HEALTH_TIMEOUT_MS = 4000;

/**
 * Coordinates server ownership across VS Code windows.
 *
 * Election is by binding the configured port: the first window to bind becomes the
 * owner; windows receiving EADDRINUSE become followers and poll the owner's /health.
 */
export class BridgeController {
    private state: BridgeStatus['state'] = 'stopped';
    private role: 'owner' | 'follower' = 'follower';
    private access: AccessState = 'unchecked';
    private error: string | undefined;
    private followerPollTimer: NodeJS.Timeout | undefined;
    private startedAt = 0;
    private lastOwnerHealth: { model?: string } = {};

    readonly server: HttpServerManager;

    constructor(
        private readonly context: vscode.ExtensionContext,
        readonly logger: Logger,
        private readonly onUpdate: () => void
    ) {
        this.server = new HttpServerManager({
            getSettings: () => getSettings(),
            getFallbackModel: () => this.getFallbackModel(),
            setModelSelection: (model, source) => this.setModelSelection(model, source),
            onOwnerStop: () => void this.stop('control'),
            onOwnerRestart: () => void this.restart('control'),
            logger,
            getUptimeSec: () => (this.startedAt > 0 ? Math.floor((Date.now() - this.startedAt) / 1000) : 0),
            getActiveRequests: () => this.getActiveRequests(),
            getAccessState: () => this.access,
            canInfer: () => this.state === 'running' && this.access !== 'denied',
            inferenceUnavailableReason: () =>
                this.access === 'pending' || this.access === 'unchecked'
                    ? 'Language model access has not been authorized yet. Run "Copilot Chat Bridge: Authorize Access" (or open the Bridge view and press Authorize) first.'
                    : 'The bridge is not running. Start it first.',
        });
    }

    private getActiveRequests(): number {
        return this.server.getActiveRequests();
    }

    getFallbackModel(): string {
        return this.context.globalState.get<string>(MODEL_MEMENTO_KEY) || getSettings().defaultModel;
    }

    isRunning(): boolean {
        return this.state === 'running';
    }

    getStatus(): BridgeStatus {
        const settings = getSettings();
        const serving = this.state === 'running' && (this.role === 'owner' || this.role === 'follower');
        return {
            state: this.state,
            role: this.role === 'owner' && this.state === 'running' ? 'owner' : 'other',
            host: settings.host,
            port: settings.port,
            model: this.server.getModelId() || this.lastOwnerHealth.model || '',
            modelLabel: this.server.getModelLabel() || (this.lastOwnerHealth.model ?? ''),
            uptimeSec: this.startedAt > 0 ? Math.floor((Date.now() - this.startedAt) / 1000) : 0,
            activeRequests: serving && this.role === 'owner' ? this.server.getActiveRequests() : 0,
            queuedRequests: serving && this.role === 'owner' ? this.server.getQueuedRequests() : 0,
            access: this.access,
            error: this.error,
        };
    }

    /** True when this window owns the listening server. */
    private isOwner(): boolean {
        return this.role === 'owner' && this.state === 'running';
    }

    async start(reason: 'activate' | 'command' = 'command'): Promise<BridgeStatus> {
        if (this.state === 'running') {
            return this.getStatus();
        }
        this.error = undefined;

        // Persist the previously chosen model before starting.
        const selected = this.getFallbackModel();
        if (selected) {
            try {
                await this.server.setModel(selected);
            } catch {
                // Model may no longer exist; inference will auto-select.
            }
        }

        try {
            await this.server.start();
            this.state = 'running';
            this.role = 'owner';
            this.startedAt = Date.now();
            this.logger.info('Became owner', { reason });
            this.onUpdate();
            return this.getStatus();
        } catch (err) {
            const e = err as NodeJS.ErrnoException;
            if (e.code === 'EADDRINUSE') {
                this.state = 'running';
                this.role = 'follower';
                this.startedAt = Date.now();
                this.logger.info('Port in use; joining as follower', { port: getSettings().port });
                this.startFollowerPoll();
                this.onUpdate();
                return this.getStatus();
            }
            this.state = 'error';
            this.error = err instanceof Error ? err.message : String(err);
            this.logger.error('Failed to start server', { error: this.error });
            this.onUpdate();
            return this.getStatus();
        }
    }

    private startFollowerPoll(): void {
        this.stopFollowerPoll();
        this.followerPollTimer = setInterval(() => {
            void this.pollOwnerHealth();
        }, FOLLOWER_POLL_MS);
        void this.pollOwnerHealth();
    }

    private stopFollowerPoll(): void {
        if (this.followerPollTimer) {
            clearInterval(this.followerPollTimer);
            this.followerPollTimer = undefined;
        }
    }

    private async pollOwnerHealth(): Promise<void> {
        const settings = getSettings();
        const body = await httpGetJson(
            `http://${settings.host}:${settings.port}/health`,
            FOLLOWER_HEALTH_TIMEOUT_MS
        );
        if (body === undefined) {
            // Owner went away (or port freed): try to take over ownership.
            this.logger.info('Owner unreachable; attempting to take over', { port: settings.port });
            this.stopFollowerPoll();
            this.state = 'stopped';
            this.role = 'follower';
            try {
                await this.server.start();
                this.state = 'running';
                this.role = 'owner';
                this.startedAt = Date.now();
                this.logger.info('Took over ownership after owner went away');
            } catch (err) {
                const e = err as NodeJS.ErrnoException;
                if (e.code === 'EADDRINUSE') {
                    this.state = 'running';
                    this.role = 'follower';
                    this.error = undefined;
                    this.startFollowerPoll();
                } else {
                    this.state = 'error';
                    this.error = this.getMessage(err);
                }
            }
            this.onUpdate();
            return;
        }
        this.lastOwnerHealth = { model: typeof body.model === 'string' ? body.model : undefined };
        if (this.state !== 'running') {
            this.state = 'running';
            this.role = 'follower';
        }
        this.onUpdate();
    }

    private getMessage(err: unknown): string {
        return err instanceof Error ? err.message : String(err);
    }

    async stop(reason: 'control' | 'command' = 'command'): Promise<BridgeStatus> {
        this.stopFollowerPoll();
        await this.server.stop();
        this.state = 'stopped';
        this.role = 'follower';
        this.startedAt = 0;
        this.logger.info('Server stopped', { reason });
        this.onUpdate();
        return this.getStatus();
    }

    async restart(reason: 'control' | 'command' = 'command'): Promise<BridgeStatus> {
        this.stopFollowerPoll();
        await this.server.stop().catch(() => undefined);
        this.state = 'stopped';
        try {
            await this.server.start();
            this.state = 'running';
            this.role = 'owner';
            this.startedAt = Date.now();
            this.logger.info('Server restarted', { reason });
        } catch (err) {
            const e = err as NodeJS.ErrnoException;
            if (e.code === 'EADDRINUSE') {
                this.state = 'running';
                this.role = 'follower';
                this.startFollowerPoll();
            } else {
                this.state = 'error';
                this.error = this.getMessage(err);
            }
        }
        this.onUpdate();
        return this.getStatus();
    }

    /** Explicit, user-initiated consent flow. Must only ever be triggered by the user. */
    async authorizeAccess(): Promise<AccessState> {
        const models = await vscode.lm.selectChatModels();
        if (models.length === 0) {
            this.access = 'denied';
            vscode.window.showErrorMessage(
                'Copilot Chat Bridge: no language models are available. Install and sign in to GitHub Copilot first.'
            );
            this.logger.warn('Authorize access failed: no models available');
            this.onUpdate();
            return this.access;
        }
        this.access = 'granted';
        void this.context.globalState.update('copilotChatApiBridge.accessGranted', true);
        this.logger.info('Language model access authorized by user');
        vscode.window.showInformationMessage(
            `Copilot Chat Bridge: language model access granted (${models.length} model${models.length === 1 ? '' : 's'} available).`
        );
        this.onUpdate();
        return this.access;
    }

    async setModelSelection(modelIdOrFamily: string | undefined, source: 'request' | 'control'): Promise<void> {
        await this.context.globalState.update(MODEL_MEMENTO_KEY, modelIdOrFamily || '');
        if (this.isOwner() && this.state === 'running') {
            await this.server.setModel(modelIdOrFamily);
        }
        this.logger.info('Model selection updated', { model: modelIdOrFamily ?? '', source });
        this.onUpdate();
    }

    /** List available models (id, label) for UI and commands. */
    async listModels(): Promise<Array<{ id: string; label: string }>> {
        const models = await vscode.lm.selectChatModels();
        return models.map((m) => {
            const info = toModelInfo(m);
            return { id: info.id, label: `${info.name || info.id} (${info.vendor || 'unknown'})` };
        });
    }

    async refreshModels(): Promise<void> {
        // Forces selectChatModels refresh; nothing else is cached.
        await vscode.lm.selectChatModels();
        this.onUpdate();
    }

    dispose(): void {
        this.stopFollowerPoll();
        void this.server.stop();
    }
}

function httpGetJson(
    url: string,
    timeoutMs: number
): Promise<Record<string, unknown> | undefined> {
    return new Promise((resolve) => {
        const request = http.get(url, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
                if (res.statusCode !== 200) {
                    resolve(undefined);
                    return;
                }
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
                } catch {
                    resolve(undefined);
                }
            });
        });
        request.setTimeout(timeoutMs, () => {
            request.destroy();
            resolve(undefined);
        });
        request.on('error', () => resolve(undefined));
    });
}