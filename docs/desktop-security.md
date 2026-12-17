# Full Desktop security and offline boundary

## Runtime boundary

The Electron renderer loads the packaged application from a loopback-only HTTP server. Requests to any other origin are denied. Popup windows are denied, and intentional HTTP(S) links are handed to the operating system's default browser. The renderer uses context isolation with Node integration disabled.

The application does not require Internet access after installation. There is no automatic updater in the beta channel. Local file reads, Live Update and CSV-to-Parquet conversion are performed on the user's computer.

## Python

The app carries a Python interpreter (Pyodide, WebAssembly) and runs it in a web worker of the renderer, from its own `dist/pyodide/` folder. It is the code the user types, running inside the same boundary as the page: a worker has no Node integration, no access to the file system beyond what the page hands it, and its requests go through the same filter, so it reaches no other origin. Nothing of it runs until the user asks for Python. The interpreter and its packages are fetched at build time, each package checked against the SHA-256 Pyodide publishes for it (`scripts/fetch-pyodide.mjs`); a release build fails without them (`OMV_REQUIRE_PYODIDE`). `pip install`, which in the browser downloads a package from Python's package index or from the folder Pyodide publishes, is not available here: the request filter would cancel the download, so the console says that the desktop app works without the internet and asks for nothing (`_pythonPip`, in `src/app/methods/python-panel-methods.js`). Allowing it would mean letting requests out to those hosts — a change to this boundary, not made.

## AI assistants (MCP)

The app can let an AI application on the same computer (Claude Desktop, Claude Code, Codex, Gemini CLI and other clients of the Model Context Protocol) drive it: see what is open, plot signals, run the Fourier transform and the histogram, run Python in the panel, close a file. It is **off** until the user turns it on (More ▸ AI assistants); the choice is kept in the desktop settings. The design is in `docs/ai-control-design.md`.

- **Who can reach it.** Turned on, the main process listens on `127.0.0.1` only (port 8977, or the next free one), path `/mcp` (`electron/ai-mcp-server.cjs`). Every request needs a bearer token of 32 random bytes, kept in the user's profile (`ai-mcp-token`, readable by the user alone, a new one at a click); a request whose `Host` or `Origin` is not this machine's loopback is refused (DNS rebinding). While it runs, `mcp.json` in the profile (also readable by the user alone) says where it is and holds the token, for the stdio bridge; it is removed when the server stops. Turning it off closes the port.
- **The stdio bridge** (`electron/mcp-stdio-bridge.cjs`), for clients that start their servers as processes, runs with the app's own binary as Node (`ELECTRON_RUN_AS_NODE=1`), needs no network but the loopback, and forwards each tool call to the server above.
- **"Add to Claude Code"** (`electron/claude-code-setup.cjs`) is the one place the app starts another program. Only on the user's click in that dialog, the main process runs the `claude` command the user installed (found on the PATH, or where Claude Code's installers put it), with a fixed list of arguments: `mcp remove -s user time-series-explorer`, then `mcp add -s user time-series-explorer --env ELECTRON_RUN_AS_NODE=1 -- <the app's binary> <the bridge> --endpoint <mcp.json>` — paths the app builds itself, nothing from the page. No shell, except Windows' `cmd.exe` for an npm-installed `claude.cmd`; then every word is quoted and a path holding `"`, `%` or a line break is refused (the dialog says to run the command in a terminal). It writes no file of Claude Code itself: `claude` does. Each call is stopped after 30 s.
- **What leaves.** Nothing is sent by the app itself: the client asks, the app answers. The answers are summaries — names, units, sizes, ranges, analysis results such as spectral peaks and histogram bins — never a file and never the values of a signal; how much they may carry is the user's choice (structure, results, or also what Python code prints). What the client then does with them (send them to its provider) is the client's. The renderer's request filter is not changed: the page still reaches no other origin.
- **What asks first.** Closing a file asks every time, in the app's own dialog, which names the assistant and has the focus on No; running Python asks once per connection, and the code and its output are shown in the Python panel. No answer within two minutes is a No. Pause, in the same dialog, refuses every command until it is lifted.

## Dependency audit

The v0.1.0-beta.2 source dependency audit reports no critical vulnerabilities. It reports high-severity `tar` advisories through `duckdb -> node-gyp` for which npm currently offers no fixed dependency path. These modules are installation/build tooling: the application never exposes tar extraction to user data. The known build-only packages (`node-gyp`, `cacache`, `make-fetch-happen` and `tar`) are explicitly excluded from the packaged application, and the packaged runtime is inspected during release validation.

Release automation fails on critical production advisories. The documented high-severity build-tool exception must be reviewed again when DuckDB updates its dependency chain; it must not be generalized to unrelated advisories.

## Code signing

The initial beta is intentionally unsigned and publishes SHA-256 checksums. A stable release intended for broad promotion should be Authenticode-signed. Certificates and passwords must be stored only as encrypted GitHub Actions secrets.
