// The AI apps More ▸ AI assistants offers to connect, in the order of its
// list. Pure data: the dialog (src/app/methods/ai-methods.js) draws it.
//
//   how: 'button' — the app connects it in a click (electron/ai-clients.cjs
//        holds where each keeps its servers), with the manual way folded below;
//        'manual' — the user sets it up with what the panel shows;
//        'soon'   — listed, but not offered yet (greyed out in the list).
//
// Product names are not translated; `nameKey` is a translation key instead.

export const AI_CLIENTS = [
    { id: 'claude-code', name: 'Claude Code', how: 'button' },
    { id: 'claude-desktop', name: 'Claude Desktop', how: 'button' },
    { id: 'http', nameKey: 'aiClientHttp', how: 'manual' },
    { id: 'codex', name: 'Codex CLI', how: 'soon' },
    { id: 'gemini-cli', name: 'Gemini CLI', how: 'soon' },
    { id: 'cursor', name: 'Cursor', how: 'soon' },
    { id: 'vscode', name: 'VS Code (GitHub Copilot)', how: 'soon' },
    { id: 'windsurf', name: 'Windsurf', how: 'soon' },
    { id: 'zed', name: 'Zed', how: 'soon' },
    { id: 'cline', name: 'Cline', how: 'soon' },
    { id: 'goose', name: 'Goose', how: 'soon' },
    { id: 'lm-studio', name: 'LM Studio', how: 'soon' },
];

export const DEFAULT_AI_CLIENT = 'claude-code';

export const aiClientById = id => AI_CLIENTS.find(client => client.id === id) || null;

/** Whether a client can be picked in the list (not one still to come). */
export const aiClientOffered = id => !!aiClientById(id) && aiClientById(id).how !== 'soon';
