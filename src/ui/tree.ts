import * as vscode from 'vscode';
import { BridgeController } from '../bridge/owner';
import { BridgeStatus, ServerState } from '../bridge/state';

class BridgeNode implements vscode.TreeItem {
    label: string;
    description?: string;
    tooltip?: string;
    iconPath?: vscode.ThemeIcon;
    command?: vscode.Command;

    constructor(
        label: string,
        description?: string,
        icon?: string,
        command?: { command: string; title: string }
    ) {
        this.label = label;
        this.description = description;
        this.tooltip = description ? `${label}: ${description}` : label;
        this.iconPath = new vscode.ThemeIcon(icon ?? 'info');
        if (command) {
            this.command = { command: command.command, title: command.title };
        }
    }

    static forEndpoint(host: string, port: number): BridgeNode {
        return new BridgeNode('Endpoint', `http://${host}:${port}/v1`, 'globe');
    }

    static forServer(state: ServerState, role: 'owner' | 'other'): BridgeNode {
        const icon = state === 'running' ? 'pass-filled' : state === 'error' ? 'error' : 'circle-outline';
        const label =
            state === 'running'
                ? role === 'owner'
                    ? 'Running (owner)'
                    : 'Running (follower)'
                : state === 'error'
                  ? 'Error'
                  : 'Stopped';
        return new BridgeNode(`Server: ${label}`, undefined, icon);
    }

    static forModel(status: BridgeStatus): BridgeNode {
        const desc = status.access === 'granted' ? status.model || 'auto' : 'authorize access first';
        return new BridgeNode('Model', desc, 'sparkle', {
            command: 'copilotChatApiBridge.selectModel',
            title: 'Select model',
        });
    }

    static forPort(port: number): BridgeNode {
        return new BridgeNode('Port', String(port), 'broadcast', {
            command: 'copilotChatApiBridge.setPort',
            title: 'Set port',
        });
    }

    static forLog(): BridgeNode {
        return new BridgeNode('Log file', 'click to open', 'output', {
            command: 'copilotChatApiBridge.openLogFile',
            title: 'Open log',
        });
    }
}

/** Native TreeDataProvider: info nodes only; all controls come from menus. */
export class BridgeTree implements vscode.TreeDataProvider<BridgeNode> {
    private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<BridgeNode | undefined>();
    readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

    constructor(private readonly controller: BridgeController) {}

    refresh(): void {
        this.onDidChangeTreeDataEmitter.fire(undefined);
    }

    getTreeItem(element: BridgeNode): vscode.TreeItem {
        return element;
    }

    getChildren(): BridgeNode[] {
        const s = this.controller.getStatus();
        const host = s.host === '0.0.0.0' ? '127.0.0.1' : s.host;
        return [
            BridgeNode.forEndpoint(host, s.port),
            BridgeNode.forServer(s.state, s.role),
            BridgeNode.forModel(s),
            BridgeNode.forPort(s.port),
            BridgeNode.forLog(),
        ];
    }
}

export interface TreeActions {
    openLog: () => Promise<void>;
    exportPostman: () => Promise<void>;
    selectModel: () => Promise<void>;
    setPort: () => Promise<void>;
    refreshModels: () => Promise<void>;
}

/** Registers the tree view and wires commands shared by title-bar and context menus. */
export function registerTree(
    context: vscode.ExtensionContext,
    controller: BridgeController,
    tree: BridgeTree,
    actions: TreeActions
): void {
    context.subscriptions.push(
        vscode.window.createTreeView('copilotChatApiBridge.view', {
            treeDataProvider: tree,
            showCollapseAll: false,
        })
    );

    const commands: Array<[string, () => Promise<unknown>]> = [
        ['copilotChatApiBridge.startServer', () => controller.start('command')],
        ['copilotChatApiBridge.stopServer', () => controller.stop('command')],
        ['copilotChatApiBridge.restartServer', () => controller.restart('command')],
        ['copilotChatApiBridge.authorizeAccess', () => controller.authorizeAccess()],
        ['copilotChatApiBridge.refreshModels', () => actions.refreshModels()],
        ['copilotChatApiBridge.openLogFile', () => actions.openLog()],
        ['copilotChatApiBridge.exportPostmanCollection', () => actions.exportPostman()],
        ['copilotChatApiBridge.selectModel', () => actions.selectModel()],
        ['copilotChatApiBridge.setPort', () => actions.setPort()],
    ];
    for (const [command, fn] of commands) {
        context.subscriptions.push(
            vscode.commands.registerCommand(command, async () => {
                try {
                    await fn();
                } finally {
                    tree.refresh();
                }
            })
        );
    }

    // Refresh the tree whenever bridge status changes.
    context.subscriptions.push({
        dispose: () => tree.refresh(),
    });
}