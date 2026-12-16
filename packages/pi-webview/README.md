# @magiusche/pi-webview

A rich WebView UI for [pi](https://pi.dev), the coding agent — a modern alternative to running pi in a terminal. Built as a framework-agnostic web app, it works **standalone in the browser** and inside supported **IDE webviews** with the same codebase.

![pi-webview in VS Code](https://raw.githubusercontent.com/MagiusCHE/pi-webview/main/media/pi-webview-preview.jpg)

![pi-webview standalone in the browser](https://raw.githubusercontent.com/MagiusCHE/pi-webview/main/media/pi-webview-standalone.jpg)

![Composer and extension status in the webview UI](https://raw.githubusercontent.com/MagiusCHE/pi-webview/main/media/pi-webview-status.jpg)

> ⚠️ **Experimental.** Actively developed. Things can break, change or disappear. Use it for exploration, not production.

## Implemented companions

- **VS Code**
- **Visual Studio 2022**
- **Visual Studio 2026**
- **Google Chrome** — Side Panel companion from the Chrome Web Store

The three IDE companions are included in the package and installed or updated automatically when the corresponding IDE is present. Chrome requires the installation confirmation imposed by the browser; `/piw install` opens the official Web Store listing, or the guided local installation during development.

## Slow session startup

On Windows, registry version checks and automatic companion maintenance run asynchronously during both new-session startup and reload. After 45 seconds of silence the host records a diagnostic and keeps waiting for the same Pi process, allowing a slow initialization to complete. Closing or reloading a panel cancels any pending crash restart from its previous process.

If Pi's initialization takes longer than the first loading window, a recovery notice appears instead of an apparently ready empty composer. The UI automatically retries session/model/context data every five seconds while the panel is visible; **Retry now** requests an immediate attempt. Returning to a visible panel also synchronizes extension statuses such as MCP and account information. Recovery does not restart Pi, interrupt an active response, change models or resend messages.

Creating a new session can be canceled by an extension or take longer than expected. The UI reports cancellation/errors; after an uncertain timeout it checks the actual state instead of automatically issuing another creation request. A permanently blocked extension or broken process may still require an explicit Pi reload. After installing a companion update, reload the IDE window to activate its new host code as well as its web UI.

## Find in chat

Use **Find in chat** in the header (magnifying glass on narrow panels), or press **Ctrl+F** / **Cmd+F** while the chat has focus. Search is literal and case-insensitive, including phrases across inline markdown formatting. Matches are highlighted and counted; **Enter** / **Shift+Enter** move to the next / previous match, wrapping at the ends. **Esc** closes search without stopping an active response.

Search covers the currently loaded messages, not the entire saved session. Expand collapsed thinking/tool blocks to include their rendered text. To load older messages, increase **History (messages)** in settings. The search is local to the UI and does not send queries to the model.

## Links in chat

Relative file links in Markdown resolve from the session workspace. In VS Code, clicking a workspace file reveals it in the Explorer and opens it in its usual editor (including image previews); folder links reveal the folder. Outside the workspace, VS Code uses the system's default app. The standalone browser and Chrome Side Panel open local links on the machine running `piw`, not on the browser's machine if the bridge is remote. Native opening supports common documents, media and folders, but does not launch scripts, shortcuts or executables.

Right-click a link and choose **Copy link**, alongside the usual text-editing actions, to copy the complete destination. Hover to see the first 50 characters. If a linked image loads, the tooltip is replaced by a preview with the same destination text. Local previews support PNG, JPEG, GIF, WebP, AVIF and BMP up to 8 MiB; web previews depend on what the browser can load. To use a different limit, add `"linkTooltipMaxChars": 80` (or another positive integer) to the pi-webview `config.json` and restart the bridge or reload the IDE window. This preference is not shown in Settings. The file is under `$XDG_CONFIG_HOME/pi-webview` (normally `~/.config/pi-webview`) on Linux, `~/Library/Application Support/pi-webview` on macOS and `%APPDATA%\pi-webview` on Windows.

## Standalone (browser)

The package also includes the web UI and a local bridge, launchable from the shell with the `piw` binary (script on Linux/macOS, `piw.cmd` on Windows):

```bash
piw                 # starts the bridge, serves the UI and opens the browser
piw --port 8900     # fixed port (default: random port)
piw --ip 192.168.1.20 # also listens on this IPv4 address and on 127.0.0.1
piw --ip 0.0.0.0    # listens on every IPv4 interface (including loopback)
piw --no-open       # does not open the browser: prints the link to the console
piw --session <id>  # resumes a session (partial id or path)
piw --no-idle       # disables the automatic idle shutdown
piw --background    # starts detached in the background and opens the browser
piw -b              # same as --background
piw -k              # stops the background bridge (same as --kill)
piw --install-chrome # opens the official Chrome installation flow
piw --uninstall-chrome # opens Chrome extension management for removal
```

`piw` resolves `pi` on the `PATH` (on Windows the `pi.cmd` shim), spawns it with `--mode rpc` and opens `http://127.0.0.1:<port>/`. A new session starts in the shell directory from which `piw` was invoked—even when reusing an existing bridge—and falls back to the user home if that directory is unavailable. Exit with Ctrl+C.

The default bind remains loopback-only. `--ip <IPv4>` (also accepted as `--host <IPv4>`) adds a specific local address while preserving `127.0.0.1`; `--ip 0.0.0.0` listens on every IPv4 interface. For a non-loopback bind, `piw` prints authenticated remote-access links. Treat those links as secrets: anyone who has one can operate pi with your local user permissions. Use this only on a trusted network, preferably behind a host firewall or private VPN. If the active single-instance bridge has a different binding, stop it with `piw -k` before restarting it with the desired `--ip`.

A reverse proxy on the same machine may keep `piw` loopback-only and forward HTTP/WebSocket traffic to it. The bridge trusts `X-Forwarded-For` and `X-Forwarded-Proto` only when the direct peer is loopback, so remote token checks remain active and HTTPS proxies receive a `wss://` URL.

### Chrome Side Panel companion

The Chrome companion runs the same chat UI in the browser’s Side Panel. It connects to a `piw` server that is already running and does not start or stop it.

Its connection setting accepts a complete HTTP or HTTPS URL and defaults to:

```text
http://127.0.0.1:7361
```

Authenticated URLs printed by `piw-public`, including HTTP addresses over Tailscale, are supported. The complete URL can contain a private token and is stored only in Chrome’s local extension storage. Session-resume intents are stored separately, so the settings field always contains only the endpoint entered by the user. If the connection fails, the panel explains the problem before opening connection settings.

A direct Side Panel connection starts new sessions in the operating-system user’s home directory. Resumed sessions keep the workspace stored in their session header, while an accepted handoff keeps the standalone session’s current workspace.

When the standalone UI detects the enabled companion, it asks whether to move the current session into the Side Panel before loading config, sessions and history. An accepted handoff reuses the existing bridge channel and pi process; as soon as the bridge confirms atomic adoption, Chrome replaces the original standalone tab with a normal New Tab without waiting for the panel history loader.

The composer shows the active page favicon and title, with the page URL on hover. URL and title remain prompt context even when no text is selected. A current selection is added to the same visible context chip.

Where Chrome exposes a usable speech engine, dictation opens a short pi-webview permission window only after an explicit action in the Side Panel. Chrome asks for microphone access only when the user selects **Allow microphone** in that window. It captures only the selected microphone input—never tab, desktop, meeting or file audio—and does not record or send raw audio to `piw`. Cloud transcription remains off until the user explicitly enables it.

The agent gains eleven browser tools while running through `piw`:

- `browser_page_dom` returns a **compact view by default**: the visible controls with their accessible labels, current values, state and a unique CSS selector, skipping `script`, `style`, `template`, `noscript`, `svg`, `iframe` content and redacting secrets (`password`/`hidden` values, token-like names and strings). `mode: "full"` serializes the complete HTML as before, and large results are saved in a private temporary file on the piw machine;
- `browser_page_element_dom` serializes only the element matching a known CSS selector, avoiding repeated full-page reads;
- `browser_page_screenshot` captures the visible viewport as an image result;
- `browser_page_class` adds or removes CSS class tokens on selected elements;
- `browser_page_style` sets or removes validated inline CSS properties on selected elements;
- `browser_page_click` clicks the element visually covering a selected control, clicks the selected node directly, or uses viewport CSS coordinates as a controlled fallback. With `defaultAction: "suppress"` the page handlers still run but the browser default is canceled, which is what SPA controls need (anchors with `href="#"`, submit controls whose handler does not call `preventDefault`) so the view is not reset by a hash change or a duplicate submit;
- `browser_page_navigation` reloads the active page or navigates its tab to an absolute HTTP/HTTPS URL through Chrome's Tabs API;
- `browser_page_scroll` scrolls the page or a container by bounded deltas, or brings a selected element into view;
- `browser_page_editor` reads and modifies the real document of a code editor instead of typing into its DOM. Editors are recognised by the **shape of the API they expose**, never by library name: `value-api` (getValue/setValue plus an editing surface), `offset-document` (a document with offsets and a `dispatch({changes})` function) and `model-registry` (a global registry of models with value and offset helpers). Any current or future editor following one of those shapes works without an adapter, and `list` reports which shape matched, along with the label or model URI, language, size, line count, read-only state and content hash. `read` returns the document; `replace` and `apply` (1-based line/column ranges) require the hash obtained from the current read, so a document that changed in the meantime is rejected instead of overwritten; every write is verified by re-reading the editor document. The pi package and the Chrome companion share a protocol version: when the extension is older than the pi package, the tool now refuses explicitly ("reload the extension") instead of rendering missing fields as an empty but successful result — a compact DOM request answered with a full payload is an error, and duplicate editor ids are refused instead of silently picking one. Editor ids are unique per frame (hidden helper fields included) and a read or write is refused when an id would match more than one target; `list` accepts `filters: { visibleOnly, editableOnly }` so off-screen or read-only helper fields can be excluded before choosing a target. Editors built only on the standard editing pipeline (textarea, text input, contenteditable, including the hidden field some editors use) fall back to `dom-field` and are labelled **DOM-verified only**: the change is applied through `beforeinput`/`input` and confirmed on the DOM, but the application model cannot be inspected. That distinction is what keeps the tool honest: no standard browser API exposes an editor's model, so nothing claims more than it can verify.
- `browser_page_script` runs JavaScript supplied by the agent in the page's own JavaScript context and returns a JSON-serializable result snapshot. It is the only tool that executes arbitrary code, it requires its own dedicated authorization (see below), and it is bounded by a timeout and an output limit;
- `browser_page_action` performs a validated sequence of click, type, select, focus and scroll actions. None of the other tools evaluates arbitrary JavaScript.

Complete and targeted DOM reads share the DOM authorization, and editor reads (`list`, `read`) use the same grant because they return page content. Editor writes (`replace`, `apply`) use the page-action authorization and show the target editor plus a preview of the new content before the first confirmation. JavaScript execution has its own `script` authorization, never implied by the DOM, screenshot or page-action grants: the dialog shows the exact code and timeout, and the scope is the current pi session, one site, or every site. Resetting the Chrome permissions clears it together with the other grants. Screenshot access remains independent. Selector/visual/coordinate clicks, type/select/focus/scroll actions, reload/navigation and CSS-class/inline-style mutations share the page-action authorization. For each operation, the user can authorize the current pi session, the current website across sessions, or every website globally. The first page-action request shows its targets, coordinates and value previews and explains that later sequences run without another prompt within the selected scope. Session grants live inside the pi session; site and global grants live in piw config and can be reset from the Chrome-only settings. Navigation accepts only absolute HTTP/HTTPS URLs. Pointer actions are synthetic DOM events: the companion does not request Chrome's `debugger` permission or use CDP. Those events are cancelable, so a page `preventDefault()` really cancels the click and no form submit, hash change or navigation runs; the click result reports `defaultPrevented` and an `outcome` (`dispatched`, `canceled`, `suppressed`) plus the element that actually received the events and the URL hash afterwards, while the result header reports the tab URL before and after the sequence and an `actionId`. Use `native` for real hash routes, `suppress` for `href="#"` controls whose handler manages navigation itself. When the page does not cancel, the real default action runs once, exactly like a native click. The only case the page cannot express is a handler that ignores synthetic events or acts during pointer events: there `defaultAction: "suppress"` cancels the browser default deterministically (reported as `defaultActionSuppressed`) while page handlers keep running. Chrome-protected pages cannot be read, captured or controlled.

The editor tool accesses editor objects through a packaged function injected in the page's own JavaScript context (`world: "MAIN"`), which Chrome requires to reach editor APIs at all. Apart from that packaged function, the only arbitrary code the companion will run is what `browser_page_script` receives, and only after the dedicated script authorization. Editing a document is separate from the application's own Save: neither tool saves, submits or publishes, so persistence must be confirmed with the normal `browser_page_click` and by reopening the document.

Install it from the Chrome Web Store with:

```bash
piw --install-chrome
```

Chrome opens the Web Store listing and requires the normal browser confirmation. `piw --uninstall-chrome` opens Chrome’s extension manager for user-confirmed removal.

For development, run `pnpm package:chrome`, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `dist/pi-webview-chrome`.

### Browser-local attachments

The paperclip in standalone mode opens the browser’s native file picker. This matters when the browser and bridge run on different machines: the picker shows files from the **browser device**, never the remote bridge filesystem. The browser reads the selected files and uploads their name, MIME type and bytes; it does not send a local path. The bridge stores a temporary copy so pi and its tools can access it.

Paste, drag and drop, multiple selection and image previews use the same upload path. In VS Code the paperclip continues to use the IDE’s native file dialog.

### Public-access QR launcher

The cross-platform `piw-public` launcher starts `piw` on a requested port and IPv4 address with idle shutdown disabled, creates a **new authentication token**, and prints both the complete remote URL and a terminal QR code. The address can be supplied explicitly or detected through Tailscale:

```bash
piw-public 7361 --ip 192.168.1.20
piw-public 7361 --tailscale
piw-public 7361 --tailscale --wait # keep a shortcut-launched terminal open
```

If a managed `piw` bridge is already active, the launcher shows its port and asks for confirmation before stopping it. Declining leaves the existing bridge untouched; if no bridge is active, no confirmation is shown. A non-interactive invocation never stops an existing bridge because it cannot obtain confirmation. `--tailscale` requires the Tailscale CLI to be installed and connected; `--ip` has no Tailscale dependency. QR rendering is built in and does not require `qrencode`.

The generated URL contains a private bearer credential. Expose the selected address only on a trusted network and do not publish, log, or share the URL.

### Persistent remote sessions

A **blue dot** means the browser or Chrome Side Panel is connected to a remote `piw` server in persistent mode. You can put your phone to sleep or close the tab: pi keeps working on the server. Return to the same page or select the session from the remote session picker to catch up on messages and follow the current response. If another remote client opens the same session, it takes control. The previous client disconnects rather than competing for control.

The server releases the process only after **60 consecutive minutes with no client connected and no work in progress**. If an agent finishes while you are away, the hour starts when it finishes. Saved history remains available after expiry. This does not keep the server computer awake or protect a running task from a bridge restart or shutdown.

Loopback connections (`localhost`, `127.0.0.1`, `::1`) stay green and close their pi process on disconnect. A red dot means the client is disconnected.

### One bridge per system

`piw` is single-instance: if a bridge is already running, a new invocation **does not start a second one** — it just opens a new browser tab (with a new session). The active bridge is recorded in `~/.pi/pi-webview/bridge.json` and validated at every startup (pid + health check), so a crash never leaves a stale lock.

### Running in the background (fire-and-forget)

`piw` stays alive while the bridge is running. To detach it from the terminal, use the built-in switch (cross-platform, recommended):

```bash
piw --background          # starts the bridge in the background and opens the browser
piw -b                    # same as --background
piw -b --no-open          # background without the browser: prints the link instead
piw -k                    # stops the background bridge (reads the pid from the lock)
```

On Linux/macOS it re-launches itself detached (`setsid`-like), on Windows it runs hidden without a console window. The background process shuts down by itself with the automatic idle shutdown (see below).

Manual alternatives (if you prefer to manage it yourself):

- **Linux / macOS** (bash/zsh):
  ```bash
  nohup piw >/dev/null 2>&1 &
  ```
- **Windows** (cmd):
  ```cmd
  start /b piw
  ```
- **Windows** (PowerShell):
  ```powershell
  Start-Process -WindowStyle Hidden piw
  ```

To stop a background bridge, the recommended way is the built-in switch:

```bash
piw -k   # stops the bridge (reads the pid from the lock file and cleans up)
```

Manually, the pid is in the lock file:

```bash
cat ~/.pi/pi-webview/bridge.json   # reads the bridge pid
kill <pid>                          # Linux/macOS — on Windows: taskkill /PID <pid> /F
```

### Automatic shutdown

By default the bridge shuts down **1 minute** after the last client disconnects and no persistent remote sessions remain. The next `piw` starts it again. `piw --no-idle` and `piw-public` disable bridge shutdown, not the 60-minute expiry of individual disconnected sessions.

## Install

```bash
pi install npm:@magiusche/pi-webview
```

On the first start after an install or update, pi-webview shows one informational card, styled like the Context / Skills / Extensions startup summary. It lists every available mode—Browser View (`piw` / `piw-public`), the automatically managed VS Code and Visual Studio companions, and the [Google Chrome Side Panel companion](https://chromewebstore.google.com/detail/hcdjfkcgojomhpmcfgipginghhlncamn)—followed by the English notes for that version from the bundled [`CHANGELOG.md`](https://github.com/MagiusCHE/pi-webview/blob/main/CHANGELOG.md), with a localized heading. The reminder is stored outside conversation sessions and is not repeated for the same version.

> **The companions are checked at every pi start in the background.**
> Session loading can complete while a check or installation is pending.
> The check steps are silent while nothing is being done; the **first
> action** (install/update/error) flushes the whole trace immediately and the
> following steps are streamed as they happen — console,
> `~/.pi/pi-webview/companion-install.log` and notifications. When everything
> is already current the check is **totally silent**: no log lines, no
> notifications. The explicit commands `/piw install|reinstall|uninstall`
> **always log**: every step is streamed and the final recap (one notify)
> summarizes what was done with a **single reload hint per IDE** — never one
> per installed extension. The extension installs/updates the companions from
> the bundled VSIXes if missing or outdated — idempotent:
>
> - **VS Code** companion: checked always — the `code` CLI is resolved from
>   `PATH` or from the standard install locations. Without the CLI, the bundled
>   VSIX is extracted directly and safely into every detected desktop or VS Code
>   Server extensions directory, including Remote SSH and Insiders variants;
>   no external archive command is required, and the check stays silent when no
>   VS Code installation is detected;
> - **Visual Studio** companion (Windows only): detected via `vswhere.exe`,
>   installed per instance with `VSIXInstaller.exe /quiet /instanceIds:`
>   (VS 2022 + 2026; VS 2019 is out of the manifest range) when VS is present;
> - **Chrome** companion: `/piw install` opens the browser-managed installation
>   flow. Chrome always requires the user’s confirmation; the package does not
>   claim a silent installation;
>   disable the automatic IDE check with `PI_WEBVIEW_AUTO_INSTALL=0` (explicit
>   commands below are NOT affected).
>   You can also install explicitly with **`/piw install`** (or reinstall
>   with **`/piw reinstall`**) from a pi terminal: the command reports every
>   step as it runs (e.g. "VS Code: checking code CLI…", "Visual Studio
>   2026: installing the bundled version (per-user)…"), or manually
>   (`code --install-extension companion/pi-webview-ide.vsix`
>   / `VSIXInstaller /q companion/pi-webview-visualstudio.vsix` from the package
>   dir), then reload the window / restart Visual Studio.

Try it without installing permanently:

```bash
pi -e npm:@magiusche/pi-webview
```

### Launcher links (no install scripts)

This package has **no npm install scripts** (nothing to approve, no `npm warn install-scripts`). Start Pi once after installing: the extension creates the `piw` and `piw-public` launchers in `~/.local/bin` (on Windows, `%APPDATA%\npm`), and re-creates them if they go missing.

On macOS and Linux, Pi checks whether its current `PATH` resolves both commands to this installation. A warning explains what to do if either is missing or another executable takes precedence. You can repeat the check with `/piw status`, `/piw install`, or `/piw reinstall` inside Pi. An IDE may have a different `PATH` from your terminal, so verify in a new terminal with `command -v piw` and `command -v piw-public`.

If `~/.local/bin` is missing from your terminal’s `PATH`, add `export PATH="$HOME/.local/bin:$PATH"` to your shell’s startup file (usually `~/.zshrc` for zsh, or `~/.bashrc` for interactive non-login Bash). For fish, run `fish_add_path --move "$HOME/.local/bin"`. The installer does not edit shell startup files or require exposing Pi’s internal `node_modules/.bin` directory.

### Uninstalling

`pi remove` cannot clean up by itself (no uninstall scripts in the package, and pi has no package-removal hook). Run this **inside pi** (while the extension is still loaded) — it removes everything and then uninstalls the package from pi itself:

```
/piw uninstall
```

It removes, in order:

1. the IDE companion extension (`magiusche.pi-webview-ide`, if installed in VS Code — via `code --uninstall-extension`, or directly from every detected desktop/Server extensions directory when the CLI is unavailable), and opens Chrome’s extension manager so the browser companion can be removed with Chrome’s required confirmation;
2. the `piw` and `piw-public` links on your `PATH` (`~/.local/bin/<name>` / `%APPDATA%\npm\<name>.cmd` — only when they point to this package, never user files), and
3. the package itself from pi (`pi remove npm:@magiusche/pi-webview` — il prefisso `npm:` è richiesto, come per `pi install`).

Then **restart pi** to finish (and **reload the VS Code window** if the companion was removed).

If `pi remove` fails, or you already removed the package manually, do it by hand: `pi remove npm:@magiusche/pi-webview` (the `npm:` prefix is required). If launcher links remain as dangling symlinks, verify them with `ls -la` and remove `~/.local/bin/piw` and `~/.local/bin/piw-public` manually.

## How it works

The extension and standalone bridge run the **same centralized companion logic** (`ensureCompanions` in `src/bridge/companions.ts`):

- **`pi` start (the extension)**: (1) checks the **VS Code companion** against the bundled VSIX (installs/updates if missing or outdated; idempotent; the `code` CLI is resolved from `PATH` or known install locations, falling back to safe in-process VSIX extraction across detected desktop and VS Code Server/Remote SSH extension directories when no CLI exists; silent when VS Code is not installed; disable with `PI_WEBVIEW_AUTO_INSTALL=0`), (2) checks the **Visual Studio companion** on Windows (vswhere → `VSIXInstaller /instanceIds:` for **each** VS 2022/2026 instance, silent when no VS or no bundled vsix) and (3) re-creates missing **`piw` and `piw-public` links** and checks their `PATH` resolution on macOS and Linux (see above).
- **`piw` start (standalone bridge)**: runs the same silent IDE companion check (VS Code + Visual Studio), printing an outcome only when work is required. Browser installation remains an explicit, user-confirmed action.

Every install/update/error is reported — in the pi.dev TUI and in the webview (via `ui.notify`, `pi-webview: …`) and on the `piw` console (`piw: …`). Only two cases stay silent: the target app is not installed, or the installed companion already matches the bundled VSIX.

The companion can also be installed explicitly:

```
/piw install
```

(or `code --install-extension companion/pi-webview-ide.vsix` from the package dir), then **reload the VS Code window** — a **pi** icon appears in the activity bar with the webview chat. Subcommands: `status | install | reinstall | uninstall | update.check | update.pi.core.exts` (`/piw` for the list). `install` installs only what is missing or outdated and ensures both launcher links; `reinstall` forces a full reinstall of the companions and re-creates both links. `uninstall` removes the companions and both links.

### Updating pi and the extensions

The shield in the header is always visible. Every pi process performs a fresh, non-blocking registry check for pi core and npm-installed extensions; results are not cached:

- **blue shield**: everything is current. Clicking it runs `/piw update.check` immediately and refreshes the result in place;
- **yellow animated shield**: updates are available. Clicking it opens a review dialog before running `/piw update.pi.core.exts`.

The update command executes `pi update --all --approve` in a child process. It updates the `@earendil-works/pi-coding-agent` core package and all installed npm extensions without prompting. Local and git extension sources are intentionally excluded from registry comparisons.

If npm stops an update with `EALLOWREMOTE` because an extension depends directly on a remote URL, the **Webview** settings include **Allow remote npm dependencies during updates**. Enabling it requires confirmation of a supply-chain warning; while enabled, only Webview-started update child processes receive `npm_config_allow_remote=all`. The npm override is not applied to pi, the bridge, the IDE, or terminal-started updates. The chat suggests this setting when it recognizes the corresponding npm failure.

npm can also complete an update while warning that dependency install scripts were blocked by `allowScripts`. The chat reports this condition and points to the separate **Allow all npm install scripts during updates** Webview setting. Enabling it requires confirmation of the arbitrary-code-execution risk and adds `npm_config_dangerously_allow_all_scripts=true` only to Webview-started update child processes. This bypass allows every dependency lifecycle script, including explicitly denied ones; leave it disabled unless every involved package is trusted.

The running process keeps its loaded code until pi is restarted. The reload button in the header restarts pi, resumes the current session and reloads the page or IDE webview. In standalone mode the page reload is local and still happens if the bridge connection has already dropped; restarting pi is best-effort in that case.

The companion spawns `pi --mode rpc` and bridges the UI via `postMessage` (same UI and protocol as standalone; editor selection flows directly to the webview).

- **Standalone mode**: a Node bridge spawns `pi --mode rpc` and exposes it over a local WebSocket; open the UI in your browser.
- **IDE mode**: the same UI runs inside a VS Code webview via `postMessage` or inside a Visual Studio WebView2 tool window "pi" (virtual host `piw.local`, `window.chrome.webview`) — transport-agnostic.

## Requirements

- Node.js >= 22.6
- VS Code ^1.90 (for the VS Code companion)
- Visual Studio 2022/2026 (for the VS companion, Windows only — the vsix is included in the package)
- Google Chrome 116 or newer (for the Side Panel companion)
- pi installed on the same machine as `piw`

## Features

- **Full chat UI** — streaming Markdown (`marked` + `DOMPurify`), thinking with elapsed time, collapsible tool cards, copy actions and smart auto-scroll
- **Agentic thinking** — optional global presentation mode, disabled by default. It groups each consecutive thinking/tool chain in one collapsible block with a global spinner, elapsed timer and live counters for `thought`, `read`, `write` (`write` + `edit`), `bash` and other `tools`. Thinking remains expanded inside the block; individual tools keep their normal collapsible behavior. Visible assistant text, `ask_user`, compaction and injected steering messages close the current thought/Agentic chain; later internal activity starts a new block. Internal-only messages do not create empty assistant wrappers. Before the first real thought/tool, the live header shows `Waiting for response` one second after processing starts; it changes to `Agentic thinking` only when internal activity actually begins
- **Final tool outputs** — if the agent run ends with tool results and no later visible assistant response, the final tool batch is promoted outside the Agentic block as the chat response. Plain text, JSON, fenced code, images, files, audio/video and resource links use dedicated renderers; images have a lightbox and download, files can be downloaded or opened through the host. Resume/reload reconstructs the same presentation
- **Sessions** — switch, rename, delete, filter by folder, move or fork across workspaces and create new sessions. Changing the folder from the session picker offers to move the current session there (the conversation continues in the new folder and the old copy is removed), to fork it (a copy, the original stays) or to start a new session. Confirmed session-changing operations immediately show the loading overlay and lock the complete UI until the refreshed history is ready. Resume summaries include relative activity, compaction count and session-file size. Browser refresh resumes the same session in its saved workspace
- **Composer controls** — model picker, thinking level and project trust. The trust chip always shows the effective status of the running pi process (trusted / untrusted): pi never prompts in RPC mode, so with no saved decision the project-local resources are ignored. Clicking it opens the same choices as the pi terminal prompt (Trust / Trust parent folder / Trust this session only / Do not trust / Do not trust this session only); a session-only choice is not persisted and starts pi with `--approve` / `--no-approve` for that process only. A new decision is applied by restarting pi: the restart is automatic on an idle session, otherwise the dialog asks for _Restart now_ / _Restart later_, and a red `!` next to the icon marks the pending restart until it happens
- **Attachments** — paperclip picker, paste and drag and drop, multiple files and inline image previews. Browser mode selects files on the browser device and uploads their bytes to the bridge
- **Editor and browser context** — editor selection is available in the VS Code sidebar. The Chrome companion keeps active-page URL/title visible and attached to prompts, adds the current page selection, and offers consent-gated complete/targeted DOM, viewport-screenshot, visual/coordinate click, CSS mutation, navigation, scrolling and structured page-action tools
- **Built-in commands** — `/compact`, `/new` and `/name` map to their webview actions. Terminal-only commands are blocked locally with an explanatory chat message instead of being sent to the model
- **Header controls** — session picker, connection state, reload and live update shield
- **Automatic reconnect (browser)** — if the bridge is restarted or disappears, the page retries every 5 seconds while the window/tab is active (and immediately when it becomes visible again). When the bridge is back the status dot turns green (local) or blue (remote) and the same session resumes without a manual page reload
- **Extension status** — `setStatus`/`setWidget` output rendered in the footer; placement, compactness and hidden sources are configurable
- **Themes and localization** — light/dark/system themes and Italian/English UI
- **Settings modal** — webview preferences include language, theme, history limit, Agentic thinking, notification defaults, status-bar layout and hidden sources. Staged pi.dev settings include new-session model/thinking defaults and dynamic extension CLI flags

CLI flags are **per-session**: they are stored as a `pi-webview-cli-flags` custom entry inside the session `.jsonl` file, so each session retains its launch configuration. New sessions start without flags; applying flags while a session is still empty takes effect on the immediate restart and is persisted as soon as its JSONL path is materialized. Forks inherit the parent entry. Changing Agentic thinking affects future events only; reloading the session re-renders its complete history without modifying the JSONL.

## Security

Pi extensions run with your full system permissions and can execute arbitrary code. Review the source before installing — as you would with any third-party package.

The Chrome companion declares `<all_urls>` host access because Chrome requires it for asynchronous `captureVisibleTab` screenshots. The implementation still limits page context and tools to HTTP and HTTPS pages. URL/title and selected text are visible in the composer. Complete/targeted DOM reads, screenshots and structured actions remain separately authorized; visual/coordinate clicks, CSS mutations, scrolling and reload/navigation use the structured-action grant. Navigation rejects non-HTTP(S) URLs. Grants can be scoped to the current pi session, one website across sessions, or every website globally, and subsequent requests within the selected scope do not prompt again. The companion does not request Chrome's `debugger` permission or use CDP. Chrome-protected pages remain inaccessible. See the [privacy policy](https://github.com/MagiusCHE/pi-webview/blob/main/PRIVACY.md).

## License

MIT. See [LICENSE](LICENSE). The bundled Material Design Icons webfont by Pictogrammers is licensed separately under Apache 2.0. Its notice and license are included in `dist/web/fonts/`.
