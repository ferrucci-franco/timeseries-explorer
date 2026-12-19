// The data tool panel's fields, read through one door.
//
// The panel builds a tool's configuration by reading its form: the tool, the
// source signal, the output name, each tool's settings. A command of the AI
// assistant (run_data_tool, src/ai/commands.js) runs the same tools, and must
// run them through the same code — the same defaults, the same validation,
// the same refusals — without writing into the form the user may be filling
// in. So the readers go through formValue / formChecked / formRadio: the DOM,
// or, while withDataToolForm runs, the fields a command gave. A field the
// command did not give reads as a missing element does: the panel's default.
//
// Only the synchronous building of a configuration runs inside
// withDataToolForm, so nothing the user does can read the command's fields.

let virtualForm = null;

/** The value of a field of the data tool panel (an input or a select). */
export function formValue(id) {
    if (virtualForm) {
        const value = virtualForm.fields[id];
        return value === undefined || value === null ? undefined : String(value);
    }
    return typeof document !== 'undefined' ? document.getElementById(id)?.value : undefined;
}

/** Whether a checkbox of the data tool panel is ticked (undefined: no such box). */
export function formChecked(id) {
    if (virtualForm) {
        const value = virtualForm.fields[id];
        return value === undefined || value === null ? undefined : value === true;
    }
    return typeof document !== 'undefined' ? document.getElementById(id)?.checked : undefined;
}

/** The value of the radio button of a group that is checked. */
export function formRadio(name) {
    if (virtualForm) {
        const value = virtualForm.fields[name];
        return value === undefined || value === null ? undefined : String(value);
    }
    return typeof document !== 'undefined'
        ? document.querySelector(`input[name="${name}"]:checked`)?.value
        : undefined;
}

/** The file the panel works on: the active file, or the command's. */
export function formFileId(app) {
    return virtualForm ? virtualForm.fileId : app.activeFileId;
}

/**
 * Runs `fn` with the panel's readers answering `form` ({ fileId, fields }),
 * and returns what it returns. Synchronous: an async `fn` is refused, since
 * the user's own reads could land while it waits.
 */
export function withDataToolForm(form, fn) {
    if (virtualForm) throw new Error('withDataToolForm: already reading a command\'s form');
    virtualForm = { fileId: form.fileId, fields: { ...(form.fields || {}) } };
    try {
        const result = fn();
        if (result && typeof result.then === 'function') throw new Error('withDataToolForm: the reader must be synchronous');
        return result;
    } finally {
        virtualForm = null;
    }
}
