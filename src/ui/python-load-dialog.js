// "Load signals into Python": which file, which of its signals, and in which
// form (numpy: sig["name"], t, fs — or pandas: df["name"], the time as index).
//
//   const picked = await PythonLoadDialog.open({ files, activeId, form, maxValues, remembered });
//   picked  ->  { fileId, names, form }   or null
//
// `files` is what src/app/methods/python-load-methods.js knows of each file:
//   { id, name, timeName, timeKind, lazy, rows, rowsExact,
//     variables: [{ name, unit, reason: '' | 'text' | 'own-index' | 'no-source' }] }
// A variable with a reason cannot be loaded, and its row says why.
//
// Python holds what it is given in memory, so there is a limit, said here in
// plain words: `maxValues` numbers (rows × (signals + the time)). Past it the
// Load button is off when the rows are known, and the load itself stops when
// they are not (a lazy file with a crop).
import i18n from '../i18n/index.js';
import Modal from './modal.js';
import { pythonLogo } from './python-logo.js';

const REASON_KEYS = {
    text: 'pythonLoadReasonText',
    'own-index': 'pythonLoadReasonOwnIndex',
    'no-source': 'pythonLoadReasonNoSource',
};

/** The names checked when the dialog opens with nothing remembered: all of a small file, none of a wide one. */
const CHECK_ALL_UP_TO = 40;

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), i18n.t(key));

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function megabytes(values) {
    const mb = values * 8 / 1e6;
    return i18n.formatNumber(mb, { maximumFractionDigits: mb < 10 ? 1 : 0 });
}

export default class PythonLoadDialog {
    /**
     * @param {object} options
     * @param {object[]} options.files see above; at least one
     * @param {string} [options.activeId] the file shown first
     * @param {'numpy'|'pandas'} [options.form] the form chosen last time
     * @param {number} options.maxValues the most numbers Python is handed
     * @param {Map<string, string[]>} [options.remembered] the names loaded last time, by file id
     * @returns {Promise<{ fileId: string, names: string[], form: 'numpy'|'pandas' } | null>}
     */
    static open({ files = [], activeId = '', form = 'numpy', maxValues, remembered = new Map() } = {}) {
        return new Promise(resolve => {
            const overlay = element('div', 'modal-overlay');
            const modal = element('div', 'modal-dialog modal-dialog-python-load');
            const content = element('div', 'modal-content');
            const icon = element('div', 'modal-icon');
            icon.append(pythonLogo());
            content.append(
                icon,
                element('div', 'modal-title', i18n.t('pythonLoadTitle')),
                element('div', 'modal-message', i18n.t('pythonLoadBody')),
            );

            // The file.
            const fileRow = element('label', 'python-load-row python-load-file-row');
            const fileSelect = element('select', 'data-tool-select python-load-file');
            for (const file of files) {
                const option = element('option', '', file.name);
                option.value = file.id;
                fileSelect.append(option);
            }
            fileSelect.value = files.some(file => file.id === activeId) ? activeId : files[0]?.id;
            fileSelect.disabled = files.length < 2;
            fileRow.append(element('span', 'python-load-row-label', i18n.t('pythonLoadFile')), fileSelect);
            content.append(fileRow);

            // The signals.
            const toolbar = element('div', 'mat-picker-toolbar');
            const selectAll = element('button', 'modal-btn modal-btn-secondary python-load-all', i18n.t('matPickerSelectAll'));
            selectAll.type = 'button';
            const selectNone = element('button', 'modal-btn modal-btn-secondary python-load-none', i18n.t('matPickerSelectNone'));
            selectNone.type = 'button';
            const filterWrap = element('div', 'variable-filter-wrap mat-picker-filter-wrap');
            const filterInput = element('input', 'variable-filter mat-picker-filter');
            filterInput.type = 'text';
            filterInput.placeholder = i18n.t('filterVariables');
            filterInput.setAttribute('aria-label', i18n.t('filterVariables'));
            const clearFilter = element('button', 'variable-filter-clear', '×');
            clearFilter.type = 'button';
            clearFilter.title = i18n.t('clearVariableFilter');
            clearFilter.setAttribute('aria-label', i18n.t('clearVariableFilter'));
            clearFilter.hidden = true;
            filterWrap.append(filterInput, clearFilter);
            toolbar.append(selectAll, selectNone, filterWrap);
            content.append(toolbar);

            const tableWrap = element('div', 'mat-variable-table-wrap python-load-table-wrap');
            const table = element('table', 'mat-variable-table python-load-table');
            const thead = element('thead');
            const header = element('tr');
            header.append(element('th', '', ''), element('th', '', i18n.t('pythonLoadSignal')), element('th', '', i18n.t('pythonLoadUnit')));
            thead.append(header);
            const tbody = element('tbody');
            table.append(thead, tbody);
            tableWrap.append(table);
            content.append(tableWrap);

            // The form.
            const formRow = element('div', 'python-load-row python-load-form-row');
            formRow.setAttribute('role', 'radiogroup');
            formRow.setAttribute('aria-label', i18n.t('pythonLoadForm'));
            formRow.append(element('span', 'python-load-row-label', i18n.t('pythonLoadForm')));
            const radios = {};
            for (const [value, labelKey, detailKey] of [
                ['numpy', 'pythonLoadFormNumpy', 'pythonLoadFormNumpyDetail'],
                ['pandas', 'pythonLoadFormPandas', 'pythonLoadFormPandasDetail'],
            ]) {
                const label = element('label', 'python-load-form-option');
                const radio = element('input');
                radio.type = 'radio';
                radio.name = 'python-load-form';
                radio.value = value;
                radio.checked = value === (form === 'pandas' ? 'pandas' : 'numpy');
                radios[value] = radio;
                const text = element('span', 'python-load-form-text');
                text.append(element('strong', '', i18n.t(labelKey)), element('code', 'python-load-form-detail', i18n.t(detailKey)));
                label.append(radio, text);
                formRow.append(label);
            }
            content.append(formRow);

            const size = element('div', 'python-load-size');
            size.setAttribute('aria-live', 'polite');
            content.append(size);

            const buttons = element('div', 'modal-buttons');
            const cancelBtn = element('button', 'modal-btn modal-btn-cancel', i18n.t('cancel'));
            const confirmBtn = element('button', 'modal-btn modal-btn-confirm python-load-confirm', i18n.t('pythonLoadConfirm'));
            buttons.append(cancelBtn, confirmBtn);
            content.append(buttons);
            modal.append(content);
            overlay.append(modal);
            document.body.append(overlay);

            /** @type {{ variable: object, row: HTMLElement, checkbox: HTMLInputElement }[]} */
            let rows = [];
            const currentFile = () => files.find(file => file.id === fileSelect.value) || files[0];
            const selectedNames = () => rows.filter(row => row.checkbox.checked && !row.checkbox.disabled).map(row => row.variable.name);

            const applyFilter = () => {
                const filter = filterInput.value.trim().toLowerCase();
                clearFilter.hidden = filterInput.value.length === 0;
                for (const row of rows) {
                    row.row.hidden = !!filter && !`${row.variable.name} ${row.variable.unit || ''}`.toLowerCase().includes(filter);
                }
            };

            const sync = () => {
                const file = currentFile();
                const names = selectedNames();
                const values = (file?.rows || 0) * (names.length + 1);
                const over = values > maxValues;
                let text = '';
                let blocked = false;
                if (!names.length) {
                    text = i18n.t('pythonLoadPickSome');
                } else if (over && file.rowsExact) {
                    text = fill('pythonLoadOverLimit', { size: megabytes(values), limit: megabytes(maxValues) });
                    blocked = true;
                } else if (over) {
                    // The crop may leave few enough rows: the load itself tells.
                    text = fill('pythonLoadMayExceed', { size: megabytes(values), limit: megabytes(maxValues) });
                } else {
                    text = fill(file.rowsExact ? 'pythonLoadSize' : 'pythonLoadSizeUpTo', {
                        signals: i18n.formatNumber(names.length),
                        rows: i18n.formatNumber(file.rows),
                        size: megabytes(values),
                    });
                }
                size.textContent = text;
                size.classList.toggle('python-load-size-over', over && names.length > 0);
                confirmBtn.disabled = !names.length || blocked;
            };

            const renderFile = () => {
                const file = currentFile();
                tbody.textContent = '';
                rows = [];
                if (!file) return sync();
                const loadable = file.variables.filter(variable => !variable.reason);
                const kept = remembered.get(file.id);
                const wanted = kept
                    ? new Set(kept)
                    : new Set(loadable.length <= CHECK_ALL_UP_TO && file.rows * (loadable.length + 1) <= maxValues ? loadable.map(variable => variable.name) : []);
                const fragment = document.createDocumentFragment();
                for (const variable of file.variables) {
                    const row = element('tr');
                    const checkCell = element('td');
                    const checkbox = element('input');
                    checkbox.type = 'checkbox';
                    checkbox.value = variable.name;
                    checkbox.disabled = !!variable.reason;
                    checkbox.checked = !variable.reason && wanted.has(variable.name);
                    checkbox.setAttribute('aria-label', variable.name);
                    checkCell.append(checkbox);
                    const nameCell = element('td', 'mat-variable-name', variable.name);
                    const unitCell = element('td', 'python-load-unit', variable.reason ? i18n.t(REASON_KEYS[variable.reason] || 'pythonLoadReasonNoSource') : (variable.unit || ''));
                    if (variable.reason) row.classList.add('mat-variable-unsupported');
                    row.append(checkCell, nameCell, unitCell);
                    // The whole row is the checkbox's target.
                    row.addEventListener('click', event => {
                        if (event.target === checkbox || checkbox.disabled) return;
                        checkbox.checked = !checkbox.checked;
                        sync();
                    });
                    checkbox.addEventListener('change', sync);
                    fragment.append(row);
                    rows.push({ variable, row, checkbox });
                }
                tbody.append(fragment);
                applyFilter();
                sync();
            };

            fileSelect.addEventListener('change', () => {
                filterInput.value = '';
                renderFile();
            });
            filterInput.addEventListener('input', applyFilter);
            clearFilter.addEventListener('click', () => {
                filterInput.value = '';
                applyFilter();
                filterInput.focus();
            });
            selectAll.addEventListener('click', () => {
                // With a filter on, "all" is all that is shown.
                rows.forEach(row => { if (!row.checkbox.disabled && !row.row.hidden) row.checkbox.checked = true; });
                sync();
            });
            selectNone.addEventListener('click', () => {
                const filtering = filterInput.value.trim().length > 0;
                rows.forEach(row => { if (!filtering || !row.row.hidden) row.checkbox.checked = false; });
                sync();
            });
            renderFile();

            let settled = false;
            const finish = value => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKeyDown, true);
                Modal.close(overlay);
                resolve(value);
            };
            const picked = () => ({
                fileId: currentFile().id,
                names: selectedNames(),
                form: radios.pandas.checked ? 'pandas' : 'numpy',
            });
            const onKeyDown = event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    finish(null);
                } else if (event.key === 'Enter' && !confirmBtn.disabled && !['SELECT', 'BUTTON'].includes(event.target?.tagName)) {
                    event.preventDefault();
                    finish(picked());
                }
            };
            cancelBtn.addEventListener('click', () => finish(null));
            confirmBtn.addEventListener('click', () => { if (!confirmBtn.disabled) finish(picked()); });
            overlay.addEventListener('click', event => { if (event.target === overlay) finish(null); });
            document.addEventListener('keydown', onKeyDown, true);
            requestAnimationFrame(() => overlay.classList.add('show'));
            setTimeout(() => (confirmBtn.disabled ? filterInput : confirmBtn).focus(), 100);
        });
    }
}
