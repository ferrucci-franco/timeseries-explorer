// Python in the app: the engine (src/python/python-engine.js). The panel that
// uses it — editor, console, list of variables — is python-panel-methods.js;
// docs/python-scripting-engine.md says what is here and what is not.
import { createPythonEngine } from '../../python/python-engine.js';

export function installPythonMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /**
         * The app's one Python: one interpreter and one namespace for the
         * whole app. Creating it starts nothing and downloads nothing; the
         * first run() does.
         */
        _pythonEngine() {
            if (!this._python) this._python = createPythonEngine();
            return this._python;
        },
    });
}
