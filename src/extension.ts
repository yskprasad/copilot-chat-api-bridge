import * as vscode from 'vscode';
import { Logger, expandHome } from './logging/logger';
import { BridgeController } from './bridge/owner';
import { CONFIG_SECTION, getSettings } from './bridge/state';
import { BridgeView } from './ui/view';
import { buildPostmanCollection } from './ui/postman';

let controller: BridgeController | undefined;
let logger: Logger;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const settings0 = getSettings();
    logger = new Logger(expandHome(settings0.logFile), settings0.logLevel !== undefined ? settings0.logLevel : 'info');
    logger.info('Extension activating');
    const settings = settings0;

    controller = new BridgeController(context, logger, () => view.pushStatus());

    const view = new BridgeView(controller, context, {
        exportPostman: () => exportPostman(),
        openLog: () => openLog(),
        setPort: (port) => setPort(port),
    });

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('copilotChatApiBridge.view', view.registerTree()),
        vscode.commands.registerCommand('copilotChatApiBridge.showBridge', () => view.open()),
        vscode.commands.registerCommand('copilotChatApiBridge.startServer', () => controller?.start('command')),
        vscode.commands.registerCommand('copilotChatApiBridge.stopServer', () => controller?.stop('command')),
        vscode.commands.registerCommand('copilotChatApiBridge.restartServer', () => controller?.restart('command')),
        vscode.commands.registerCommand('copilotChatApiBridge.authorizeAccess', () => controller?.authorizeAccess()),
        vscode.commands.registerCommand('copilotChatApiBridge.selectModel', () => pickModel()),
        vscode.commands.registerCommand('copilotChatApiBridge.refreshModels', () => controller?.refreshModels()),
        vscode.commands.registerCommand('copilotChatApiBridge.openLogFile', () => openLog()),
        vscode.commands.registerCommand('copilotChatApiBridge.exportPostmanCollection', () => exportPostman()),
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

    logger.info('Activated', { port: settings.port, host: settings.host, autoStart: settings.autoStart });

    if (settings.autoStart) {
        void controller.start('activate');
    }
}

export function deactivate(): void {
    controller?.dispose();
    controller = undefined;
}


async function pickModel(): Promise<void> {
    if (!controller) {
        return;
    }
    const models = await controller.listModels();
    if (models.length === 0) {
        vscode.window.showErrorMessage('Copilot Chat Bridge: no language models available yet.');
        return;
    }
    const items = models.map((m) => ({ label: m.label, description: m.id }));
    items.unshift({ label: 'auto', description: 'let the bridge choose' });
    const picked = await vscode.window.showQuickPick(items, {
        title: 'Select default model for Copilot Chat Bridge',
        placeHolder: 'Model id or family',
    });
    if (!picked) {
        return;
    }
    const value = picked.description === 'let the bridge choose' ? '' : picked.description;
    await controller.setModelSelection(value || undefined, 'control');
    vscode.window.showInformationMessage(
        value ? `Copilot Chat Bridge will prefer model ${value}.` : 'Copilot Chat Bridge will auto-select a model.'
    );
}

/** True while setPort() is updating settings, so handleAddressChange skips its restart prompt. */
let applyingAddressChange = false;

async function setPort(port: number): Promise<void> {
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    applyingAddressChange = true;
    try {
        await cfg.update('server.port', port, vscode.ConfigurationTarget.Global);
    } finally {
        setTimeout(() => {
            applyingAddressChange = false;
        }, 1000);
    }
    if (controller?.isRunning()) {
        await controller.restart('command');
    }
    vscode.window.showInformationMessage(`Copilot Chat Bridge will listen on port ${port} after restart.`);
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