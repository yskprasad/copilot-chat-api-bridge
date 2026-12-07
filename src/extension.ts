import * as vscode from 'vscode';
import { Logger, expandHome } from './logging/logger';
import { BridgeController } from './bridge/owner';
import { CONFIG_SECTION, getSettings } from './bridge/state';
import { BridgeTree, registerTree } from './ui/tree';
import { buildPostmanCollection } from './ui/postman';

let controller: BridgeController | undefined;
let tree: BridgeTree | undefined;
let logger: Logger;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const settings0 = getSettings();
    logger = new Logger(expandHome(settings0.logFile), settings0.logLevel !== undefined ? settings0.logLevel : 'info');
    logger.info('Extension activating');

    controller = new BridgeController(context, logger, () => {
        void vscode.commands.executeCommand(
            'setContext',
            'copilotChatApiBridge.running',
            controller?.isRunning() ?? false
        );
        tree?.refresh();
    });
    tree = new BridgeTree(controller);

    registerTree(context, controller, tree, {
        openLog: () => openLog(),
        exportPostman: () => exportPostman(),
        selectModel: () => pickModel(),
        setPort: () => promptSetPort(),
        refreshModels: async () => {
            await controller?.refreshModels();
        },
    });

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (
                event.affectsConfiguration(`${CONFIG_SECTION}.server.port`) ||
                event.affectsConfiguration(`${CONFIG_SECTION}.server.host`)
            ) {
                handleAddressChange();
            }
            if (event.affectsConfiguration(`${CONFIG_SECTION}.logging`)) {
                const s = getSettings();
                logger.setOptions(expandHome(s.logFile), s.logLevel ?? 'info');
            }
        }),
        {
            dispose: () => {
                controller?.dispose();
                controller = undefined;
            },
        }
    );

    logger.info('Activated', { port: settings0.port, host: settings0.host, autoStart: settings0.autoStart });

    if (settings0.autoStart) {
        void controller.start('activate').then(() => tree?.refresh());
    } else {
        void vscode.commands.executeCommand('setContext', 'copilotChatApiBridge.running', false);
    }
}

export function deactivate(): void {
    controller?.dispose();
    controller = undefined;
}

/** True while setPort() is updating settings so handleAddressChange skips its prompt. */
let applyingAddressChange = false;

async function promptSetPort(): Promise<void> {
    const current = getSettings().port;
    const input = await vscode.window.showInputBox({
        title: 'Set bridge port',
        prompt: 'TCP port the bridge listens on (1-65535)',
        value: String(current),
        validateInput: (v) => {
            const n = parseInt(v, 10);
            if (isNaN(n) || n < 1 || n > 65535) {
                return 'Enter a number between 1 and 65535';
            }
            return undefined;
        },
    });
    if (input === undefined) {
        return;
    }
    const port = parseInt(input, 10);
    if (port === current) {
        return;
    }
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    applyingAddressChange = true;
    try {
        await cfg.update('server.port', port, vscode.ConfigurationTarget.Global);
    } finally {
        setTimeout(() => {
            applyingAddressChange = false;
        }, 1000);
    }
    const wasRunning = controller?.isRunning() ?? false;
    if (wasRunning) {
        await controller?.restart('command');
    }
    vscode.window.showInformationMessage(
        `Copilot Chat Bridge port set to ${port}. ${wasRunning ? 'Server restarted.' : 'Start the server to use the new port.'}`
    );
    tree?.refresh();
}

async function pickModel(): Promise<void> {
    if (!controller) {
        return;
    }
    const models = await controller.listModels();
    if (models.length === 0) {
        vscode.window.showErrorMessage(
            'Copilot Chat Bridge: no language models available yet. Sign in to GitHub Copilot first.'
        );
        return;
    }
    const items = models.map((m) => ({ label: m.label, description: m.id }));
    items.unshift({ label: 'auto', description: 'let the bridge choose' });
    const picked = await vscode.window.showQuickPick(items, {
        title: 'Select default model',
        placeHolder: 'auto or exact model id',
    });
    if (!picked) {
        return;
    }
    const value = picked.description === 'let the bridge choose' ? '' : picked.description;
    await controller.setModelSelection(value || undefined, 'control');
    vscode.window.showInformationMessage(
        value ? `Copilot Chat Bridge will prefer model ${value}.` : 'Copilot Chat Bridge will auto-select a model.'
    );
    tree?.refresh();
}

function handleAddressChange(): void {
    void (async () => {
        if (applyingAddressChange || !controller?.isRunning()) {
            return;
        }
        const choice = await vscode.window.showWarningMessage(
            'Copilot Chat Bridge: address settings changed. Restart the server to apply them?',
            { modal: false },
            'Restart now'
        );
        if (choice === 'Restart now') {
            await controller?.restart('command');
        }
    })();
    tree?.refresh();
}

async function openLog(): Promise<void> {
    const settings = getSettings();
    const file = vscode.Uri.file(expandHome(settings.logFile));
    try {
        await vscode.workspace.fs.stat(file);
        await vscode.commands.executeCommand('vscode.open', file);
    } catch {
        vscode.window.showWarningMessage(
            `Copilot Chat Bridge: log file ${settings.logFile} does not exist yet. Start the bridge first.`
        );
    }
}

async function exportPostman(): Promise<void> {
    const settings = getSettings();
    const collection = buildPostmanCollection(settings.host, settings.port);
    const defaultName = 'copilot-chat-api-bridge.postman_collection.json';
    const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultName),
        filters: { 'Postman collection': ['json'] },
        title: 'Export Postman collection',
        saveLabel: 'Export',
    });
    if (!target) {
        return;
    }
    await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(collection, null, 2), 'utf8'));
    controller?.logger.info('Postman collection exported', { path: target.fsPath });
    const open = await vscode.window.showInformationMessage('Postman collection exported.', 'Open file');
    if (open === 'Open file') {
        await vscode.commands.executeCommand('vscode.open', target);
    }
}