import * as vscode from 'vscode';
import { BridgeController } from '../bridge/owner';
import { BridgeStatus } from '../bridge/state';

type WebviewMessage =
    | { command: 'start' }
    | { command: 'stop' }
    | { command: 'restart' }
    | { command: 'authorize' }
    | { command: 'openLog' }
    | { command: 'exportPostman' }
    | { command: 'setModel'; model: string }
    | { command: 'setPort'; port: number };

/** Owns the sidebar webview and the standalone panel; pushes BridgeStatus into both. */
export class BridgeView {
    private panel: vscode.WebviewPanel | undefined;
    private treeWebviews: vscode.Webview[] = [];

    constructor(
        private readonly controller: BridgeController,
        private readonly extensionContext: vscode.ExtensionContext,
        private readonly actions: {
            exportPostman: () => Promise<void>;
            openLog: () => Promise<void>;
            setPort: (port: number) => Promise<void>;
        }
    ) {}

    async open(): Promise<void> {
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.Two);
            this.pushStatus();
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'copilotChatApiBridgeView',
            'Copilot Chat Bridge',
            { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
            { enableScripts: true }
        );
        panel.webview.html = getHtml(panel.webview);
        panel.onDidDispose(() => {
            this.panel = undefined;
        });
        panel.webview.onDidReceiveMessage((msg: WebviewMessage) => {
            void this.handleMessage(msg);
        });
        this.panel = panel;

        // Auto-start the bridge the first time the view is opened, per settings.
        await this.controller.start('activate');
        this.pushStatus();
    }

    /** WebviewViewProvider for the view contributed to the Explorer sidebar. */
    registerTree(): vscode.WebviewViewProvider {
        const provider: vscode.WebviewViewProvider = {
            resolveWebviewView: (webviewView: vscode.WebviewView) => {
                webviewView.webview.html = getHtml(webviewView.webview);
                webviewView.webview.onDidReceiveMessage((msg: WebviewMessage) => {
                    void this.handleMessage(msg);
                });
                this.treeWebviews = this.treeWebviews.filter(
                    (w) => w !== webviewView.webview
                );
                this.treeWebviews.push(webviewView.webview);
                // Auto-start the bridge the first time the view opens, per settings.
                void this.controller.start('activate').then(() => this.pushStatus());
                this.pushStatus();
            },
        };
        return provider;
    }

    pushStatus(): void {
        const targets = this.treeWebviews.slice();
        if (this.panel) {
            targets.push(this.panel.webview);
        }
        for (const webview of targets) {
            this.postMessage(webview, this.controller.getStatus());
            void this.pushModels(webview);
        }
    }

    private async pushModels(webview: vscode.Webview): Promise<void> {
        const models = await this.controller.listModels();
        void webview.postMessage({ type: 'models', models });
    }

    private postMessage(webview: vscode.Webview, status: BridgeStatus): void {
        void webview.postMessage({ type: 'status', status });
    }

    private async handleMessage(msg: WebviewMessage): Promise<void> {
        switch (msg.command) {
            case 'start':
                await this.controller.start('command');
                break;
            case 'stop':
                await this.controller.stop('command');
                break;
            case 'restart':
                await this.controller.restart('command');
                break;
            case 'authorize':
                await this.controller.authorizeAccess();
                break;
            case 'openLog':
                await this.actions.openLog();
                break;
            case 'exportPostman':
                await this.actions.exportPostman();
                break;
            case 'setModel':
                await this.controller.setModelSelection(msg.model || undefined, 'control');
                break;
            case 'setPort':
                await this.actions.setPort(msg.port);
                break;
        }
        this.pushStatus();
    }
}

function getHtml(_webview: vscode.Webview): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Copilot Chat API Bridge</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         background: var(--vscode-editor-background); padding: 14px; font-size: 13px; }
  h1 { font-size: 15px; margin: 0 0 10px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
           border: none; padding: 5px 12px; border-radius: 2px; cursor: pointer; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  table { border-collapse: collapse; margin-bottom: 14px; }
  td { padding: 3px 14px 3px 0; vertical-align: top; }
  td.k { color: var(--vscode-descriptionForeground); white-space: nowrap; }
  .pill { display: inline-block; padding: 1px 10px; border-radius: 10px; font-weight: 600; }
  .running { background: var(--vscode-charts-green, #388e3c); color: #fff; }
  .error { background: var(--vscode-inputValidation-errorBorder, #be1100); color: #fff; }
  .stopped { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  code { background: var(--vscode-textCodeBlock-background); padding: 2px 6px; border-radius: 3px;
         user-select: text; word-break: break-all; }
  select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
           border: 1px solid var(--vscode-dropdown-border); padding: 3px; max-width: 100%;
           width: 100%; box-sizing: border-box; }
  input { background: var(--vscode-input-background); color: var(--vscode-input-foreground);
          border: 1px solid var(--vscode-input-border); padding: 3px; }
  input[type=number] { width: 90px; }
  .section { margin: 4px 0 12px; }
  .msg { margin-top: 8px; color: var(--vscode-descriptionForeground); min-height: 16px; }
  .footer { margin-top: 12px; color: var(--vscode-descriptionForeground); font-size: 11px; }
</style>
</head>
<body>
<h1>Copilot Chat API Bridge</h1>
<div class="row">
  <button id="start">Start</button>
  <button id="stop">Stop</button>
  <button id="restart">Restart</button>
  <button id="authorize">Authorize Access</button>
  <button id="exportPostman">Export Postman</button>
  <button id="openLog">Open Log</button>
</div>
<table>
  <tr><td class="k">State</td><td><span id="state" class="pill stopped">stopped</span></td></tr>
  <tr><td class="k">Role</td><td id="role">—</td></tr>
  <tr><td class="k">Endpoint</td><td id="endpoint">—</td></tr>
  <tr><td class="k">Model</td><td>
    <select id="model"><option value="">auto</option></select>
    <span id="modelLabel"></span>
  </td></tr>
  <tr><td class="k">Access</td><td id="access">—</td></tr>
  <tr><td class="k">Uptime</td><td id="uptime">—</td></tr>
  <tr><td class="k">Requests</td><td id="requests">—</td></tr>
  <tr><td class="k">Error</td><td id="err">—</td></tr>
</table>
<div class="section">
  <label>Port <input type="number" id="port" min="1" max="65535" step="1" style="width:90px"></label>
  <button id="applyPort">Apply Port</button>
</div>
<div>
  Quick test:
  <code id="curl">curl http://127.0.0.1:11435/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"auto","messages":[{"role":"user","content":"Hello"}]}'</code>
</div>
<div class="msg" id="msg"></div>
<div class="footer">Copilot Chat API Bridge &middot; by YSK Prasad &middot; Apache-2.0</div>
<script>
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (msg) => vscode.postMessage(msg);
  const say = (t) => { $('msg').textContent = t; };
  $('start').onclick = () => send({ command: 'start' });
  $('stop').onclick = () => send({ command: 'stop' });
  $('restart').onclick = () => send({ command: 'restart' });
  $('authorize').onclick = () => send({ command: 'authorize' });
  $('exportPostman').onclick = () => send({ command: 'exportPostman' });
  $('openLog').onclick = () => send({ command: 'openLog' });
  $('applyPort').onclick = () => {
    const port = parseInt($('port').value, 10);
    if (!port || port < 1 || port > 65535) { say('Port must be between 1 and 65535.'); return; }
    say('Applying port ' + port + ' and restarting...');
    send({ command: 'setPort', port });
  };
  $('model').onchange = (e) => send({ command: 'setModel', model: e.target.value });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'status') {
      const s = msg.status;
      const el = $('state');
      el.textContent = s.state;
      el.className = 'pill ' + (s.state === 'running' ? 'running' : s.state === 'error' ? 'error' : 'stopped');
      $('role').textContent = s.role === 'owner' ? 'owner (this window)' : s.role === 'other' ? 'follower' : '—';
      const h = s.host === '0.0.0.0' ? '127.0.0.1' : s.host;
      $('endpoint').innerHTML = '<code>http://' + h + ':' + s.port + '</code>';
      $('curl').textContent = 'curl http://' + h + ':' + s.port + '/v1/chat/completions -H "Content-Type: application/json" -d \'{"model":"auto","messages":[{"role":"user","content":"Hello"}]}\'';
      $('modelLabel').textContent = s.model ? s.model : 'auto';
      $('access').textContent = s.access;
      $('uptime').textContent = s.state === 'running' ? s.uptimeSec + 's' : '—';
      $('requests').textContent = s.state === 'running' ? s.activeRequests + ' active, ' + s.queuedRequests + ' queued' : '—';
      $('err').textContent = s.error ? s.error : '—';
      if (document.activeElement !== $('port')) { $('port').value = s.port; }
    } else if (msg.type === 'models') {
      const sel = $('model');
      const current = sel.value;
      sel.innerHTML = '<option value="">auto</option>';
      for (const m of msg.models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        sel.appendChild(opt);
      }
      sel.value = current;
    }
  });
</script>
</body>
</html>`;
}