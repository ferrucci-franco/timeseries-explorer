// Where a file dialog opens. Since Electron 44 a dialog given no defaultPath
// opens in Downloads, and the system no longer brings back the folder the
// user was last in; so the main process remembers that folder itself
// (for this run) and starts each dialog there, unless the page names a place.

const path = require('node:path');

function createDialogPaths() {
  let lastDirectory = '';

  /**
   * The defaultPath for a dialog. `given` is what the page asked for: a full
   * path is kept, a bare file name (a save dialog's suggestion) goes into
   * the last folder, nothing at all means the last folder.
   */
  function defaultPath(given) {
    const value = typeof given === 'string' ? given : '';
    if (value && path.isAbsolute(value)) return value;
    if (!lastDirectory) return value || undefined;
    return value ? path.join(lastDirectory, value) : lastDirectory;
  }

  /** Note the folder of a path the user picked. */
  function remember(picked) {
    if (typeof picked === 'string' && picked && path.isAbsolute(picked)) lastDirectory = path.dirname(picked);
  }

  return { defaultPath, remember, get lastDirectory() { return lastDirectory; } };
}

module.exports = { createDialogPaths };
