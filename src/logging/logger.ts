import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export class Logger {
    private logFile: string;
    private level: LogLevel;

    constructor(logFile: string, level: LogLevel) {
        this.logFile = logFile;
        this.level = level;
    }

    setOptions(logFile: string, level: LogLevel): void {
        this.logFile = logFile;
        this.level = level;
    }

    debug(message: string, meta?: Record<string, unknown>): void {
        this.write('debug', message, meta);
    }

    info(message: string, meta?: Record<string, unknown>): void {
        this.write('info', message, meta);
    }

    warn(message: string, meta?: Record<string, unknown>): void {
        this.write('warn', message, meta);
    }

    error(message: string, meta?: Record<string, unknown>): void {
        this.write('error', message, meta);
    }

    private write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
        if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) {
            return;
        }
        const ts = new Date().toISOString();
        const suffix = meta && Object.keys(meta).length > 0 ? ' ' + JSON.stringify(meta) : '';
        const line = `${ts} ${level.toUpperCase()} ${message}${suffix}\n`;
        try {
            const dir = path.dirname(this.logFile);
            fs.mkdirSync(dir, { recursive: true });
            fs.appendFileSync(this.logFile, line, 'utf8');
        } catch {
            // Logging must never break the bridge.
        }
    }
}

export function expandHome(p: string): string {
    if (!p) {
        return p;
    }
    let out = p.replace(/\$\{userHome\}/g, os.homedir());
    if (out === '~') {
        out = os.homedir();
    } else if (out.startsWith('~/') || out.startsWith('\\~')) {
        out = path.join(os.homedir(), out.slice(2));
    }
    return out;
}