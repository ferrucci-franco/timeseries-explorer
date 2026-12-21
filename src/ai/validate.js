// Checks a command's arguments against its JSON Schema, for the subset of
// JSON Schema 2020-12 the catalog uses (src/ai/command-catalog.js). No
// dependency: the page, the main process and the tests share it.
//
// The errors are written for the model that sent the arguments: where the value
// is, what was wrong, and what is allowed, so that it can try again.

const typeOf = (value) => {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (Number.isInteger(value)) return 'integer';
    return typeof value;
};

const matchesType = (value, type) => {
    const actual = typeOf(value);
    // JSON has no NaN or Infinity: a number is a finite one.
    if (type === 'number') return (actual === 'number' || actual === 'integer') && Number.isFinite(value);
    return actual === type;
};

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const show = (value) => {
    const text = JSON.stringify(value);
    return text && text.length > 60 ? `${text.slice(0, 57)}...` : String(text);
};

const pathText = (path) => (path.length ? path.map(p => (typeof p === 'number' ? `[${p}]` : `.${p}`)).join('').replace(/^\./, '') : '(arguments)');

function resolveRef(root, ref) {
    const match = /^#\/\$defs\/(.+)$/.exec(ref || '');
    const target = match ? root.$defs?.[match[1]] : null;
    if (!target) throw new Error(`Unknown schema reference ${ref}`);
    return target;
}

function check(schema, value, path, root, errors) {
    if (schema === true || schema === undefined) return;
    if (schema === false) {
        errors.push({ path: pathText(path), message: 'is not allowed' });
        return;
    }
    if (schema.$ref) check(resolveRef(root, schema.$ref), value, path, root, errors);

    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some(type => matchesType(value, type))) {
            errors.push({ path: pathText(path), message: `must be ${types.join(' or ')}, not ${typeOf(value)}` });
            return;
        }
    }
    if (schema.const !== undefined && !sameJson(schema.const, value)) {
        errors.push({ path: pathText(path), message: `must be ${show(schema.const)}`, allowed: [schema.const] });
        return;
    }
    if (Array.isArray(schema.enum) && !schema.enum.some(option => sameJson(option, value))) {
        errors.push({ path: pathText(path), message: `must be one of ${schema.enum.map(show).join(', ')}; got ${show(value)}`, allowed: schema.enum.slice() });
        return;
    }

    if (typeof value === 'number') {
        if (schema.minimum !== undefined && value < schema.minimum) errors.push({ path: pathText(path), message: `must be at least ${schema.minimum}` });
        if (schema.maximum !== undefined && value > schema.maximum) errors.push({ path: pathText(path), message: `must be at most ${schema.maximum}` });
        if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push({ path: pathText(path), message: `must be greater than ${schema.exclusiveMinimum}` });
    }
    if (typeof value === 'string') {
        if (schema.minLength !== undefined && value.length < schema.minLength) errors.push({ path: pathText(path), message: `must have at least ${schema.minLength} characters` });
        if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push({ path: pathText(path), message: `must have at most ${schema.maxLength} characters` });
        if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) errors.push({ path: pathText(path), message: `must match ${schema.pattern}; got ${show(value)}` });
        if (schema.format === 'date-time' && !(/^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)))) {
            errors.push({ path: pathText(path), message: `must be an ISO 8601 date-time such as "2024-03-01T00:00:00Z"; got ${show(value)}` });
        }
    }
    if (Array.isArray(value)) {
        if (schema.minItems !== undefined && value.length < schema.minItems) errors.push({ path: pathText(path), message: `must have at least ${schema.minItems} items` });
        if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push({ path: pathText(path), message: `must have at most ${schema.maxItems} items` });
        if (schema.items) value.forEach((item, i) => check(schema.items, item, [...path, i], root, errors));
    }
    if (typeOf(value) === 'object') {
        for (const key of schema.required || []) {
            if (!(key in value)) errors.push({ path: pathText([...path, key]), message: 'is required' });
        }
        const properties = schema.properties || {};
        for (const [key, item] of Object.entries(value)) {
            if (key in properties) check(properties[key], item, [...path, key], root, errors);
            else if (schema.additionalProperties === false) {
                errors.push({ path: pathText([...path, key]), message: `is not a known argument; known: ${Object.keys(properties).join(', ') || 'none'}`, allowed: Object.keys(properties) });
            } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
                check(schema.additionalProperties, item, [...path, key], root, errors);
            }
        }
    }

    for (const sub of schema.allOf || []) check(sub, value, path, root, errors);
    if (schema.anyOf) {
        const passes = schema.anyOf.some(sub => collect(sub, value, path, root).length === 0);
        if (!passes) errors.push({ path: pathText(path), message: 'does not match any of the allowed forms' });
    }
    if (schema.oneOf) {
        const results = schema.oneOf.map(sub => collect(sub, value, path, root));
        const passing = results.filter(list => list.length === 0).length;
        if (passing !== 1) {
            // The branch that came closest says the most useful thing.
            const closest = results.slice().sort((a, b) => a.length - b.length)[0] || [];
            // Forms that differ only by the argument they need ("signal" or
            // "file"): two of them given is the usual slip, so name them.
            const alone = schema.oneOf.every(sub => Array.isArray(sub.required) && Object.keys(sub).length === 1)
                ? schema.oneOf.map(sub => sub.required.map(key => `"${key}"`).join(' and '))
                : null;
            errors.push(passing === 0 && closest.length
                ? closest[0]
                : { path: pathText(path), message: passing === 0 ? 'does not match any allowed form' : (alone ? `takes ${alone.join(' or ')}, not both` : 'is ambiguous') });
        }
    }
    if (schema.not && collect(schema.not, value, path, root).length === 0) {
        // Name the arguments that are not wanted, when the schema says which
        // (its required list, or those of the forms it lists in anyOf).
        const unwanted = value && typeof value === 'object'
            ? [...new Set([schema.not, ...(schema.not.anyOf || [])].flatMap(sub => (Array.isArray(sub.required) ? sub.required : [])))]
                .filter(key => key in value)
            : [];
        errors.push({
            path: pathText(path),
            message: unwanted.length
                ? `has ${unwanted.map(key => `"${key}"`).join(', ')}, which ${unwanted.length > 1 ? 'do' : 'does'} not apply here: leave ${unwanted.length > 1 ? 'them' : 'it'} out`
                : 'has arguments that do not apply here',
            ...(unwanted.length ? { unwanted } : {}),
        });
    }
    if (schema.if) {
        const holds = collect(schema.if, value, path, root).length === 0;
        if (holds && schema.then) check(schema.then, value, path, root, errors);
        if (!holds && schema.else) check(schema.else, value, path, root, errors);
    }
}

function collect(schema, value, path, root) {
    const errors = [];
    check(schema, value, path, root, errors);
    return errors;
}

/**
 * @param {object} schema a standalone schema (its `$defs` inside it)
 * @param {*} value
 * @returns {{ ok: boolean, errors: { path: string, message: string, allowed?: any[] }[] }}
 */
export function validate(schema, value) {
    const errors = collect(schema, value, [], schema);
    return { ok: errors.length === 0, errors };
}

// One line for the model: the first few problems.
export function describeErrors(errors) {
    return errors.slice(0, 4).map(error => `${error.path} ${error.message}`).join('; ');
}
