// The dialog that asks where a download goes. Every export of the page (a
// view, a project, an image, a CSV, a WAV) is a download, and Electron titles
// the dialog of one with the URL it came from: "blob:http://127.0.0.1:8876/…".

const DEFAULT_TITLE = 'Save As';

/**
 * Title the save dialog of every download of a session.
 * @param {Electron.Session} session
 * @param {() => string} title read at each download: it follows the UI language
 */
function titleSaveDialogs(session, title) {
  session.on('will-download', (_event, item) => {
    // The rest of the dialog (the suggested name, the folder) stays Electron's.
    item.setSaveDialogOptions({ title: title() || DEFAULT_TITLE });
  });
}

module.exports = { DEFAULT_TITLE, titleSaveDialogs };
