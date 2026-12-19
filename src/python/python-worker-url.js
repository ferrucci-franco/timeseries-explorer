// The URL of the Python worker's script, as the bundler emits it: what the
// locked worker imports (src/python/python-network-lock.js). A module of its
// own, imported only when a locked worker starts, so that the engine stays
// importable where there is no bundler (the tests run it in Node).
import url from '../workers/python-worker.js?worker&url';

export default url;
