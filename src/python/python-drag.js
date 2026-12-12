// A Python variable on its way to a plot: what a drag from the Python panel's
// list of variables carries. Its own type, apart from a signal of a file's
// (application/x-openmodelica-variables): a Python variable has no axis yet,
// and the plot it lands on asks for one (app/methods/python-plot-methods.js).

export const PYTHON_VARIABLE_DRAG_TYPE = 'application/x-omv-python-variable';

/** How the variable is written in Python: `y`, or `df["speed"]` for a column. */
export function pythonVariableExpression({ name, column = null }) {
    return column == null ? String(name) : `${name}[${JSON.stringify(String(column))}]`;
}

/** The name the variable has in the app: `y`, or `df.speed` for a column. */
export function pythonVariableLabel({ name, column = null }) {
    return column == null ? String(name) : `${name}.${column}`;
}

/** Whether a drag is one of a Python variable (readable during dragover too). */
export function isPythonVariableDrag(dataTransfer) {
    return [...(dataTransfer?.types || [])].includes(PYTHON_VARIABLE_DRAG_TYPE);
}

/** `{ name, column }` of a dropped Python variable, or null. */
export function readPythonVariableDrag(dataTransfer) {
    let payload = null;
    try {
        payload = JSON.parse(dataTransfer?.getData(PYTHON_VARIABLE_DRAG_TYPE) || 'null');
    } catch { /* not ours */ }
    if (!payload || typeof payload.name !== 'string' || !payload.name) return null;
    return { name: payload.name, column: typeof payload.column === 'string' ? payload.column : null };
}
