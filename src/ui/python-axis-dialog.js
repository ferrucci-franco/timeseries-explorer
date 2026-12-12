// "X axis for …": what a Python variable is drawn over, asked when it is
// dragged to a plot (docs/python-scripting-scope-notes.md, section 6.1).
//
//   const picked = await PythonAxisDialog.open({ name, options, preselected });
//   picked  ->  { option, seconds }   or null
//
// `options` are the candidates, in order:
//   { id, label, note?, canBeSeconds }
// `canBeSeconds` is true for an array of the user's own: the box "it is time
// in seconds" applies to it alone. For the time the app loaded, for dates and
// for the row numbers the box is off: what they are is known.
//
// It is asked every time: the axis belongs to the trace in that plot, and the
// app does not remember one for a variable.
import i18n from '../i18n/index.js';
import Modal from './modal.js';

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export default class PythonAxisDialog {
    /**
     * @param {object} options
     * @param {string} options.name the variable being drawn, as it is written
     * @param {{ id: string, label: string, note?: string, canBeSeconds: boolean }[]} options.options
     * @param {string} [options.preselected] the id chosen when it opens
     * @returns {Promise<{ option: object, seconds: boolean } | null>}
     */
    static open({ name = '', options = [], preselected = '' } = {}) {
        return new Promise(resolve => {
            const overlay = element('div', 'modal-overlay');
            const modal = element('div', 'modal-dialog modal-dialog-python-axis');
            const content = element('div', 'modal-content');
            content.append(
                element('div', 'modal-title', i18n.t('pythonAxisTitle').replace('{name}', name)),
                element('div', 'modal-message', i18n.t('pythonAxisBody')),
            );

            const list = element('div', 'python-axis-list');
            list.setAttribute('role', 'radiogroup');
            list.setAttribute('aria-label', i18n.t('pythonAxisTitle').replace('{name}', name));
            const radios = [];
            for (const option of options) {
                const label = element('label', 'python-axis-option');
                const radio = element('input');
                radio.type = 'radio';
                radio.name = 'python-axis';
                radio.value = option.id;
                radio.checked = option.id === preselected;
                const text = element('span', 'python-axis-option-text');
                text.append(element('span', 'python-axis-option-name', option.label));
                if (option.note) text.append(element('span', 'python-axis-option-note', option.note));
                label.append(radio, text);
                list.append(label);
                radios.push({ radio, option });
            }
            if (!radios.some(item => item.radio.checked) && radios.length) radios[0].radio.checked = true;
            content.append(list);

            const secondsRow = element('label', 'python-axis-seconds');
            const seconds = element('input');
            seconds.type = 'checkbox';
            secondsRow.append(seconds, element('span', '', i18n.t('pythonAxisSeconds')));
            content.append(secondsRow);
            const hint = element('div', 'python-axis-hint');
            content.append(hint);

            const buttons = element('div', 'modal-buttons');
            const cancelBtn = element('button', 'modal-btn modal-btn-cancel', i18n.t('cancel'));
            const confirmBtn = element('button', 'modal-btn modal-btn-confirm python-axis-confirm', i18n.t('pythonAxisConfirm'));
            buttons.append(cancelBtn, confirmBtn);
            content.append(buttons);
            modal.append(content);
            overlay.append(modal);
            document.body.append(overlay);

            const chosen = () => radios.find(item => item.radio.checked)?.option || null;
            const sync = () => {
                const option = chosen();
                seconds.disabled = !option?.canBeSeconds;
                if (seconds.disabled) seconds.checked = false;
                secondsRow.classList.toggle('disabled', seconds.disabled);
                hint.textContent = !option ? ''
                    : !option.canBeSeconds ? (option.hint || '')
                        : i18n.t(seconds.checked ? 'pythonAxisHintSeconds' : 'pythonAxisHintOther').replace('{name}', option.label);
            };
            radios.forEach(item => item.radio.addEventListener('change', sync));
            seconds.addEventListener('change', sync);
            sync();

            let settled = false;
            const finish = value => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKeyDown, true);
                Modal.close(overlay);
                resolve(value);
            };
            const picked = () => {
                const option = chosen();
                return option ? { option, seconds: !!option.canBeSeconds && seconds.checked } : null;
            };
            const onKeyDown = event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    finish(null);
                } else if (event.key === 'Enter' && event.target?.tagName !== 'BUTTON') {
                    event.preventDefault();
                    finish(picked());
                }
            };
            cancelBtn.addEventListener('click', () => finish(null));
            confirmBtn.addEventListener('click', () => finish(picked()));
            overlay.addEventListener('click', event => { if (event.target === overlay) finish(null); });
            document.addEventListener('keydown', onKeyDown, true);
            requestAnimationFrame(() => overlay.classList.add('show'));
            setTimeout(() => confirmBtn.focus(), 100);
        });
    }
}
