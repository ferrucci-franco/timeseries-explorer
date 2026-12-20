// The catalog as the Assistant panel sends it to a provider (docs/ai-control-
// design.md, "El catálogo compacto y bajo demanda"). Every request carries the
// tools' definitions, so their size is paid on every step of every turn.
//
// "All" sends every tool, lean:
//   - the argument types many tools share (a plot, a signal, a file, an x
//     position, a range, ...) are said once, in the instructions, and named in
//     each schema by a short label with their shape (`SHARED_TYPES`);
//   - keywords that only bound a value (pattern, lengths, item counts,
//     additionalProperties: false, ...) are left out. The runner checks every
//     call against the whole schema anyway (src/ai/validate.js), and its error
//     says what was wrong.
//   Descriptions, enums, defaults and numeric bounds stay: the model needs them.
//
// "On demand" sends get_state and one more tool, load_tools, whose description
// lists every tool with a line on what it does; the model loads the tools it
// needs, and from its next step on they are offered whole (lean).
//
// A pure module, no DOM.

import { commandByName, privacyAllows, toolList } from './command-catalog.js';
import { inlineSchema, shortText } from './providers.js';

// The shared argument types: what the instructions say of each, and the shape
// a schema keeps of it (enough for a provider to check the type; the rest is
// in the text). Gemini reads `anyOf`, so the shapes use it, not `oneOf`.
const SHARED_TYPES = {
    PlotRef: {
        text: 'a plot: its id from get_state ("p_…"), "active", or {"index": n} counted from 1 in reading order.',
        shape: { anyOf: [{ type: 'string' }, { type: 'object', properties: { index: { type: 'integer' } } }] },
    },
    FileRef: {
        text: 'a file id from get_state, such as "f1".',
        shape: { type: 'string' },
    },
    SignalRef: {
        text: '{"file": FileRef, "name": the signal\'s name as get_state lists it}; "file" may be left out when one file is open.',
        shape: { type: 'object', required: ['name'], properties: { file: { type: 'string' }, name: { type: 'string' } } },
    },
    AxisValue: {
        text: 'a position on the x axis: a number in the axis units (seconds, or a row index), or an ISO 8601 date-time on a calendar axis.',
        shape: { anyOf: [{ type: 'number' }, { type: 'string' }] },
    },
    Range: {
        text: 'the part of the signal an analysis reads: {"full": true}, or {"start": AxisValue, "end": AxisValue}.',
        shape: {
            type: 'object',
            properties: {
                full: { type: 'boolean' },
                start: { anyOf: [{ type: 'number' }, { type: 'string' }] },
                end: { anyOf: [{ type: 'number' }, { type: 'string' }] },
            },
        },
    },
    NumberRange: {
        text: '{"min", "max"}: an axis range in the axis\' own units, min below max.',
        shape: { type: 'object', required: ['min', 'max'], properties: { min: { type: 'number' }, max: { type: 'number' } } },
    },
    Wait: {
        text: 'seconds to wait for the result (0 to 300, default 60). Past it the answer is status "computing"; the work goes on.',
        shape: { type: 'number' },
    },
};

/** What the instructions say of the shared types, once. */
export const SHARED_TYPES_PROMPT = [
    'In the tools\' arguments, these names stand for types many tools share:',
    ...Object.entries(SHARED_TYPES).map(([name, { text }]) => `${name}: ${text}`),
].join('\n');

// Keywords that only bound a value: the runner checks them, the model need not read them.
const BOUNDS_ONLY = new Set(['pattern', 'minLength', 'maxLength', 'format', 'minItems', 'maxItems',
    'additionalProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'uniqueItems', '$comment']);

function withoutBounds(node) {
    if (Array.isArray(node)) return node.map(withoutBounds);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
        if (BOUNDS_ONLY.has(key)) continue;
        out[key] = key === 'properties'
            ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, withoutBounds(child)]))
            : withoutBounds(value);
    }
    return out;
}

/**
 * A tool's input schema (as `toolList()` gives it), lean: each shared type
 * named and shaped, the rest inlined, bounds left out.
 */
export function leanSchema(schema) {
    // A property's own description goes before the type's name:
    // "The plot to change (PlotRef)".
    const named = (node) => {
        if (Array.isArray(node)) return node.map(named);
        if (!node || typeof node !== 'object') return node;
        if (typeof node.$ref === 'string') {
            const name = node.$ref.replace('#/$defs/', '');
            if (SHARED_TYPES[name] && node.description) {
                const { $ref, description, ...rest } = node;
                return { ...SHARED_TYPES[name].shape, ...rest, description: `${description} (${name})` };
            }
            return node;
        }
        const out = {};
        for (const [key, value] of Object.entries(node)) {
            out[key] = key === 'properties'
                ? Object.fromEntries(Object.entries(value).map(([prop, child]) => [prop, named(child)]))
                : named(value);
        }
        return out;
    };
    const walked = named(schema);
    const defs = { ...(walked.$defs || {}) };
    for (const name of Object.keys(defs)) {
        const shared = SHARED_TYPES[name];
        if (shared) defs[name] = { ...shared.shape, description: name };
    }
    return withoutBounds(inlineSchema({ ...walked, $defs: defs }));
}

/** Every tool, lean, in the form the provider adapters read: { name, description, schema }. */
export function leanTools(tools = toolList()) {
    return tools.map(tool => ({ name: tool.name, description: tool.description, schema: leanSchema(tool.inputSchema) }));
}

// ─── On demand ──────────────────────────────────────────────────────────────

export const LOAD_TOOLS = 'load_tools';
// Offered from the start, with load_tools.
export const ALWAYS_LOADED = ['get_state'];

/** The tool the model loads the others with, its description listing them. */
export function loadToolsTool(tools = toolList()) {
    const names = tools.map(tool => tool.name).filter(name => !ALWAYS_LOADED.includes(name));
    const index = tools
        .filter(tool => !ALWAYS_LOADED.includes(tool.name))
        .map(tool => `- ${tool.name}: ${shortText(tool.description, 160)}`)
        .join('\n');
    return {
        name: LOAD_TOOLS,
        description: [
            'Loads tools of the app by name, to call them: from your next step on they are offered with their',
            'whole definitions. Load what the request needs, together in one call. get_state is always loaded.',
            'The tools:',
            index,
        ].join('\n'),
        schema: {
            type: 'object',
            required: ['names'],
            properties: { names: { type: 'array', items: { type: 'string', enum: names } } },
        },
    };
}

/**
 * What a load_tools call answers, and the names it adds to `loaded` (a Set).
 * `refused`: tools the user's privacy level does not allow, said as such.
 */
export function loadTools(args, loaded, known = toolList().map(tool => tool.name), refused = []) {
    const asked = Array.isArray(args?.names) ? args.names.filter(name => typeof name === 'string') : [];
    if (!asked.length) {
        return { ok: false, error: { code: 'invalid_arguments', message: 'Give "names": an array of tool names from the list.' } };
    }
    const blocked = asked.filter(name => refused.includes(name));
    if (blocked.length === asked.length) {
        return { ok: false, error: { code: 'not_offered', message: `${blocked.join(', ')}: not offered to you here (the instructions say why). Tell the user what would make it possible.` } };
    }
    asked.splice(0, asked.length, ...asked.filter(name => !refused.includes(name)));
    const unknown = asked.filter(name => !known.includes(name));
    const added = asked.filter(name => known.includes(name));
    for (const name of added) loaded.add(name);
    if (!added.length) {
        return { ok: false, error: { code: 'unknown_tool', message: `Not tools of the app: ${unknown.join(', ')}. The list is in this tool's description.` } };
    }
    return {
        ok: true,
        loaded: added,
        ...(unknown.length ? { unknown } : {}),
        ...(blocked.length ? { not_allowed: blocked } : {}),
        note: 'They are offered from your next step on: call them now.',
    };
}

/** The instructions' part on loading tools. */
export const LOAD_TOOLS_PROMPT = 'Only get_state and load_tools are offered at first: load the other tools you need with load_tools, then call them.';

// ─── The privacy level ──────────────────────────────────────────────────────

/** The tools the user's privacy level does not allow: not offered, their answer would be a refusal. */
export function toolsRefusedAt(level, tools = toolList()) {
    return tools.map(tool => tool.name).filter(name => {
        const needed = commandByName(name)?.privacy;
        return needed && !privacyAllows(level, needed);
    });
}

/** The instructions' line on them, or '' when every tool is allowed. */
export function privacyPrompt(level, refused, setting = '') {
    if (!refused.length) return '';
    const where = setting ? `this panel's settings (⚙), "${setting}"` : 'this panel\'s settings (⚙)';
    return `At the privacy level the user chose in the app ("${level}"), these tools are not offered: ${refused.join(', ')}. `
        + `Do what you can with the others; when a request needs one of them, say so: the user can raise the level in ${where}.`;
}

// ─── Python ─────────────────────────────────────────────────────────────────

/** The tools that run in the app's Python, offered only where the app offers Python. */
export const PYTHON_TOOLS = ['run_python', 'python_panel', 'plot_python_variable'];

/**
 * What the instructions say of Python when the model cannot use it: that it
 * is there, what for, and what the user would do to let it run (the app's
 * own words for the setting, in the user's language). '' when it can.
 *   offered: the app offers Python in this window (not on a phone);
 *   allowed: the privacy level lets the model run it;
 *   setting, level: the labels of the privacy setting and of its level that allows it.
 */
export function pythonPrompt({ offered, allowed, setting = '', level = '' }) {
    const what = 'The app has Python (numpy, scipy, pandas, matplotlib, in its Python panel) for what its own tools cannot do';
    if (!offered) {
        return `${what}, but not in this window (on a phone, or in a browser that cannot run it): its tools are not offered. `
            + 'Use the app\'s tools; when a request needs Python, tell the user it runs in the app on a computer.';
    }
    if (!allowed) {
        const how = setting && level ? `in this panel's settings (⚙), "${setting}": "${level}"` : 'in this panel\'s settings (⚙)';
        return `${what}, but the privacy level the user chose does not let you run it. `
            + `Use the app's tools first; when a request needs Python, tell the user they can allow it ${how}.`;
    }
    return '';
}
