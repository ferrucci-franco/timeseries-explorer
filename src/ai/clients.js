// The AI apps AI ▸ Connect your AI app offers to connect, in the order of its
// list. Pure data: the dialog (src/app/methods/ai-methods.js) draws it.
//
//   how: 'button'  — the app connects it in a click (electron/ai-clients.cjs
//        holds where each keeps its servers), with the manual way folded below;
//        'snippet' — the user pastes what the panel shows (clientSnippet,
//        in the client's own format) where `aiManual_<id>` says;
//        'manual'  — the user sets it up over HTTP with the address and token;
//        'soon'    — listed, but not offered yet (greyed out in the list).
//
// Codex is the Codex app (Windows, macOS) and Codex CLI: both read the same
// config.toml, so one entry connects both.
//
// Product names are not translated; `nameKey` is a translation key instead.

export const AI_CLIENTS = [
    { id: 'claude-code', name: 'Claude Code', how: 'button' },
    { id: 'claude-desktop', name: 'Claude Desktop', how: 'button' },
    { id: 'codex', name: 'Codex', how: 'button', format: 'codex' },
    { id: 'gemini-cli', name: 'Gemini CLI', how: 'snippet', format: 'mcpServers' },
    { id: 'cursor', name: 'Cursor', how: 'snippet', format: 'mcpServers' },
    { id: 'vscode', name: 'VS Code (GitHub Copilot)', how: 'snippet', format: 'vscode' },
    { id: 'windsurf', name: 'Windsurf', how: 'snippet', format: 'mcpServers' },
    { id: 'zed', name: 'Zed', how: 'snippet', format: 'zed' },
    { id: 'cline', name: 'Cline', how: 'snippet', format: 'mcpServers' },
    { id: 'lm-studio', name: 'LM Studio', how: 'snippet', format: 'mcpServers' },
    { id: 'http', nameKey: 'aiClientHttp', how: 'manual' },
    { id: 'goose', name: 'Goose', how: 'soon' },
];

/** The name the app has in every client's settings. */
export const AI_SERVER_NAME = 'time-series-explorer';

// A TOML basic string: JSON's escapes (\\, \", \uXXXX) are TOML's too.
const tomlString = value => JSON.stringify(String(value));

/**
 * What a client is given to start the stdio bridge, in its own format: the
 * whole settings object with one entry, ready to paste (or to merge into the
 * object of the same name when the file already has one).
 * @param {string} format a client's `format`
 * @param {{ command: string, args: string[], env: object }} bridge the main process' status.bridge
 */
export function clientSnippet(format, bridge) {
    if (!bridge) return '';
    const { command, args = [], env = {} } = bridge;
    const entry = { command, args, env };
    switch (format) {
        case 'mcpServers':
            return JSON.stringify({ mcpServers: { [AI_SERVER_NAME]: entry } }, null, 2);
        case 'vscode':
            return JSON.stringify({ servers: { [AI_SERVER_NAME]: { type: 'stdio', ...entry } } }, null, 2);
        case 'zed':
            return JSON.stringify({ context_servers: { [AI_SERVER_NAME]: entry } }, null, 2);
        case 'codex':
            return [
                `[mcp_servers.${AI_SERVER_NAME}]`,
                `command = ${tomlString(command)}`,
                `args = [${args.map(tomlString).join(', ')}]`,
                '',
                `[mcp_servers.${AI_SERVER_NAME}.env]`,
                ...Object.entries(env).map(([key, value]) => `${key} = ${tomlString(value)}`),
            ].join('\n');
        default:
            return '';
    }
}

export const DEFAULT_AI_CLIENT = 'claude-code';

export const aiClientById = id => AI_CLIENTS.find(client => client.id === id) || null;

/** Whether a client can be picked in the list (not one still to come). */
export const aiClientOffered = id => !!aiClientById(id) && aiClientById(id).how !== 'soon';
