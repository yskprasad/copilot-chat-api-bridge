import * as vscode from 'vscode';
import { LogLevel } from '../logging/logger';

export const CONFIG_SECTION = 'copilotChatApiBridge';

export interface BridgeSettings {
    port: number;
    host: string;
    maxConcurrentRequests: number;
    requestTimeoutMs: number;
    enableStreaming: boolean;
    autoStart: boolean;
    defaultModel: string;
    logFile: string;
    logLevel: LogLevel;
}

export function getSettings(): BridgeSettings {
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    return {
        port: cfg.get<number>('server.port', 11435),
        host: cfg.get<string>('server.host', '127.0.0.1'),
        maxConcurrentRequests: cfg.get<number>('server.maxConcurrentRequests', 8),
        requestTimeoutMs: cfg.get<number>('server.requestTimeoutMs', 120000),
        enableStreaming: cfg.get<boolean>('server.enableStreaming', true),
        autoStart: cfg.get<boolean>('server.autoStart', false),
        defaultModel: cfg.get<string>('model.defaultModel', ''),
        logFile: cfg.get<string>('logging.logFile', '~/.copilot-chat-api-bridge/bridge.log'),
        logLevel: cfg.get<LogLevel>('logging.level', 'info'),
    };
}

export type ServerState = 'stopped' | 'running' | 'error';
export type AccessState = 'granted' | 'pending' | 'denied' | 'unchecked';

export interface BridgeStatus {
    state: ServerState;
    // 'owner' means this window's extension host runs the server.
    role: 'owner' | 'other';
    host: string;
    port: number;
    model: string;
    modelLabel: string;
    uptimeSec: number;
    activeRequests: number;
    queuedRequests: number;
    access: AccessState;
    error?: string;
}

export const LOCALHOST_ADDRESSES = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);

export function isLocalhostHost(host: string): boolean {
    return LOCALHOST_ADDRESSES.has((host || '').toLowerCase());
}