# Copilot Chat API Bridge

This VS Code extension enables you to access the LLM models available in your GitHub Copilot Chat extension via Chat Completions APIs. The APIs are hosted locally on a node server within the extension which talk to Copilot Chat using VS Code's LM API.

As Copilot Chat subscriptions do not provide any chat completions API access, this extension enables you to locally access the chat completions APIs to use with-in your own web applications and other apps repurposing the Copilot Chat models. This way you will be able to test your apps locally before purchasing API access tokens from commercial providers.

> **Author:** YSK Prasad · **License:** Apache 2.0 · **Minimum VS Code:** 1.90.0

Point any OpenAI SDK, `curl`, or HTTP client at `http://127.0.0.1:11435` and your
requests are served by Copilot Chat models running inside your editor.

## How it works

```mermaid
flowchart LR
    A[OpenAI clients<br/>SDKs, curl, apps] -->|/v1/chat/completions ...| B[Local HTTP server<br/>127.0.0.1:11435]
    B --> C{Owner window}
    C -->|vscode.lm| D[Github Copilot Chat models]
    E[Other VS Code windows] -.->|leader election by port binding| C
```

- One VS Code window owns the HTTP server (leader is elected by binding the port; the
  rest are followers and take over if the owner goes away).
- Requests never leave your machine except through the VS Code Language Model API to
  GitHub Copilot.
- You explicitly authorize language-model access once ("Authorize Access"); requests
  are rejected until you do.

## Endpoints

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | `/health` | Liveness probe |
| GET    | `/v1/models` | List available chat models |
| POST   | `/v1/chat/completions` | Chat Completions (streaming + non-streaming) |
| POST   | `/v1/completions` | Legacy completions (served as single-turn chat) |
| POST   | `/v1/responses` | Responses API input shape |
| GET    | `/_bridge/status` | Bridge status |
| POST   | `/_bridge/stop` · `/_bridge/restart` · `/_bridge/model` | Control plane |

Model selection accepts an exact model id, a model family name (e.g. `gpt-4`), or `auto`.

## Quick start

1. Install the extension and open the **Copilot Chat API Bridge** view in the Explorer sidebar (bottom of the file tree, or run `View: Open View...` and type "Copilot Chat API Bridge").
2. Right-click any row in the view and run **Authorize Language Model Access** to grant the bridge access to your chat models (or use the Command Palette).
3. Start the server with the ▶ button in the view's title bar (or `Copilot Chat Bridge: Start Server`).
4. Try it:

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Hello from my editor!"}],
    "stream": false
  }'
```

With the OpenAI SDKs:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="ignored")
resp = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

```js
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://127.0.0.1:11435/v1', apiKey: 'ignored' });
const resp = await client.chat.completions.create({ model: 'auto', messages: [{ role: 'user', content: 'Hello!' }] });
console.log(resp.choices[0].message.content);
```

## Controls

The Explorer view is a native tree. It shows the endpoint, server state, active model, port, and log file. Controls use native VS Code menus — no webview:

- **View title bar:** ▶ Start / ■ Stop, 🔄 Restart, and Refresh Models.
- **Right-click any row:** Authorize Language Model Access, Change Model, Set Port, Open Log File, Export Postman Collection.
- **Click a row:** the Model row opens the model picker, the Port row prompts for a new port, the Log file row opens the log.
- **Command Palette:** every action is also available as a command.

## Commands

- `Copilot Chat Bridge: Start Server` / `Stop Server` / `Restart Server`
- `Copilot Chat Bridge: Authorize Language Model Access` — one-time consent for language-model usage
- `Copilot Chat Bridge: Change Model` — choose the default model (id or family)
- `Copilot Chat Bridge: Refresh Model List`
- `Copilot Chat Bridge: Set Port`
- `Copilot Chat Bridge: Open Log File`
- `Copilot Chat Bridge: Export Postman Collection`

## Settings

| Setting | Default | Description |
| ------- | ------- | ----------- |
| `copilotChatApiBridge.server.port` | `11435` | Local port for the bridge |
| `copilotChatApiBridge.server.host` | `127.0.0.1` | Bind address (avoid `0.0.0.0` on shared networks) |
| `copilotChatApiBridge.server.maxConcurrentRequests` | `8` | Concurrent inferences; excess requests queue |
| `copilotChatApiBridge.server.requestTimeoutMs` | `120000` | Per-request timeout |
| `copilotChatApiBridge.server.enableStreaming` | `true` | Allow SSE streaming |
| `copilotChatApiBridge.server.autoStart` | `false` | Start the server on activation |
| `copilotChatApiBridge.model.defaultModel` | `auto` | Fallback model id/family |
| `copilotChatApiBridge.logging.logFile` | `~/.copilot-chat-api-bridge/bridge.log` | Log destination |
| `copilotChatApiBridge.logging.level` | `info` | `debug` \| `info` \| `warn` \| `error` |

## Security notes

- The server binds to localhost by default and rejects non-loopback `Host` headers.
- No API token is required: access is gated by binding to localhost plus the explicit
  "Authorize Access" consent in VS Code. Binding to `0.0.0.0` exposes the server on
  your network — do so only on trusted networks.
- Language-model access requires your explicit "Authorize Access" consent; until then,
  inference returns `503` with an explanation.
- Prompt/completion content is logged only at `debug` level and never stored by the
  extension beyond your configured log file.

## Building from source

```bash
npm install
npm run compile   # or: npm run watch
npx vsce package  # produces a .vsix
```

Requires Node.js 20+ and VS Code 1.90.0 or newer (the stable Language Model API
`vscode.lm.selectChatModels` landed in 1.90).

## License

Apache License 2.0 — see [LICENSE](./LICENSE). Free to use, modify, and distribute.