// Python in the app: the engine (src/python/python-engine.js). The panel that
// uses it — editor, console, list of variables — is python-panel-methods.js;
// docs/python-scripting-engine.md says what is here and what is not.
import { createPythonEngine } from '../../python/python-engine.js';
import i18n from '../../i18n/index.js';
import { readLocal, writeLocal } from '../demo-mode.js';

/**
 * Set when the user allowed Python to connect to the internet (the box in the
 * note on this Python). Not set: Python reaches only the app and the package
 * indexes of `pip install` (src/python/python-network-lock.js).
 */
export const PYTHON_INTERNET_KEY = 'omv.python.internet';

export function installPythonMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /**
         * The app's one Python: one interpreter and one namespace for the
         * whole app. Creating it starts nothing and downloads nothing; the
         * first run() does.
         */
        _pythonEngine() {
            if (!this._python) {
                this._python = createPythonEngine({
                    network: {
                        locked: () => this._pythonNetworkLocked(),
                        message: () => i18n.t('pythonInternetRefused'),
                    },
                });
            }
            return this._python;
        },

        /** Whether the user allowed Python to connect to the internet. */
        _pythonInternetAllowed() {
            return readLocal(PYTHON_INTERNET_KEY) === '1';
        },

        /**
         * Whether the next Python is started without the internet. The
         * desktop app's Python has none whatever this says: its main process
         * refuses every request that is not the app's own.
         */
        _pythonNetworkLocked() {
            return !this.capabilities?.isDesktop && !this._pythonInternetAllowed();
        },

        /**
         * Allows or forbids Python the internet. It takes effect when Python
         * starts; a Python that runs is stopped (its variables go), so the
         * caller asks first.
         */
        _pythonSetInternetAllowed(on) {
            writeLocal(PYTHON_INTERNET_KEY, on ? '1' : '0');
            const engine = this._python;
            const running = !!engine?.network;
            if (running && engine.network.locked !== this._pythonNetworkLocked()) engine.stop();
            return running;
        },
    });
}
