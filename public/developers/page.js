// The "Try it" button of this page: the very file the page offers, used as any app would.
const el = (id) => document.getElementById(id);
const REASONS = {
    blocked: 'the browser refused to open a tab.',
    silent: 'no answer from the Unditas tab after 20 seconds.',
    closed: 'the Unditas tab was closed.',
    denied: 'you said no in Unditas.',
    limit: 'too many files of this site are open there.',
    size: 'the text is too long.',
    format: 'the file does not fit the format given.',
    origin: 'this page has no https address.',
    invalid: 'the message or the name of the file cannot be read.',
    version: 'the Unditas tab is older than this message.',
    failed: 'Unditas could not read the file.',
};
el('try').addEventListener('click', () => {
    el('status').textContent = 'Sent. Look at the Unditas tab: it asks you first.';
    // Unditas is one folder up from this page.
    window.openInUnditas(el('name').value, el('csv').value, { address: new URL('../', window.location.href).href })
        .then(({ name }) => { el('status').textContent = `Open in Unditas: ${name}`; })
        .catch((error) => { el('status').textContent = `Not opened: ${REASONS[error.reason] || error.message}`; });
});
const rows = ['t [s],x [m],v [m/s]'];
for (let i = 0; i <= 200; i++) {
    const t = i * 0.05;
    rows.push([t.toFixed(2), (Math.exp(-0.3 * t) * Math.cos(4 * t)).toFixed(5), (-Math.exp(-0.3 * t) * (0.3 * Math.cos(4 * t) + 4 * Math.sin(4 * t))).toFixed(5)].join(','));
}
el('csv').value = rows.join('\n');
