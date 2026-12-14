# AGENTS.md

## Cos'è

`pi-webview` — extension VS Code che sostituisce il terminale integrato usato
da "Pi x IDE" con un **WebView**, per interazione mouse/tastiera, selezione e
rendering ricco. Il core di pi gira in **headless** (`pi --mode rpc`), la
webview è la UI.

## Stack

- Extension host: TypeScript, VS Code Extension API
- Browser companion: TypeScript, Chrome Manifest V3 + Side Panel API
- Frontend webview: HTML/CSS/JS (TypeScript compilato), nessun framework
  deciso — da definire
- Package manager: **pnpm**
- Runtime: Node.js (extension host)

## Comandi

- `pnpm dev` — avvio dev completo: bridge (`--debug`) + vite (HMR) + browser
- `pnpm dev:bridge` — solo bridge in watch (`--debug`)
- `pnpm dev:web` — solo vite (HMR)
- `pnpm build` — build UI → `dist/web` (vite)
- `pnpm start` — uso standalone: build + bridge con `--serve dist/web --open`
- `pnpm test` — test unitari (`node --test`, TS nativo, niente tsx)
- `pnpm test:watch` — test in watch
- `pnpm smoke` — smoke test del bridge contro pi reale (no LLM)
- `pnpm smoke:chrome` — build/validazione pacchetto Chrome; prova anche il runtime Side Panel se la build Chrome locale consente `--load-extension`
- `pnpm compile` — build UI + adapter VS Code (per F5)
- `pnpm package:vscode` — vsix del companion VS Code (→ `dist/pi-webview-ide.vsix`)
- `pnpm package:visualstudio` — build UI + vsix del companion Visual Studio (→ `dist/pi-webview-visualstudio.vsix`; su Linux richiede `node tools/setup-vs-wine.mjs` una tantum: prefix wine dedicato nel progetto + patch al VSSDK nel nuget cache)
- `pnpm package:chrome` — build companion Chrome Manifest V3 (→ `dist/pi-webview-chrome/` + ZIP)
- `pnpm package:pi` — assembly del package pi (vsix VS Code + vsix Visual Studio + companion Chrome + estensione pi-webview lato pi)
- `pnpm release -- --version 0.1.1` — prepara soltanto: bump versioni in entrambi i package.json, spostamento delle note inglesi da `CHANGELOG.md` / `[Unreleased]`, rebuild VSIX+bundle+UI, crea un tarball hashato e registra il manifest degli artefatti (gitignored). Non pubblica mai. Dopo il commit della preparazione, `pnpm release -- --publish [--tag <dist-tag>]` rifà la build completa, richiede worktree pulito, gestisce login/2FA npm via browser quando necessari, pubblica il medesimo tarball e ne verifica l'integrità sul registry npm e solo allora crea/verifica tag git e GitHub release. `--version --publish` è deliberatamente rifiutato: un tag non deve mai puntare a un commit precedente al bump. `pnpm release -- --publish --publish-only` è un retry idempotente che richiede manifest, commit e hash degli artefatti identici alla build completa già riuscita.
- **Release — build completa obbligatoria**: quando l'utente chiede una nuova release, compilare sempre tutti gli artefatti sulla macchina corrente, inclusi companion Chrome e VSIX Visual Studio tramite Wine quando si opera su Linux. Non riutilizzare artefatti preesistenti o obsoleti e non chiedere se si debba compilare tutto: la richiesta di release autorizza e richiede la build completa. `--publish-only` è ammesso esclusivamente come retry della fase di pubblicazione dopo che la stessa release e la stessa versione hanno già completato con successo la build completa; non sostituisce mai la build iniziale.
- **Version bump — mai manuale**: cambiare la versione esclusivamente tramite `pnpm release -- --version <version>`, poi fare commit e usare `pnpm release -- --publish`; non modificare mai a mano i campi `version` nei `package.json`. `--version` e `--publish` non sono combinabili. La preparazione sposta automaticamente le note inglesi da `CHANGELOG.md` / `[Unreleased]` alla nuova versione; una release senza note deve fallire.
- `pnpm format` / `pnpm format:check` — prettier
- `pnpm typecheck` — `tsc --noEmit`
- Install: solo pnpm (bloccato da `preinstall` → `tools/check-package-manager.mjs`)
- pnpm 11: le impostazioni vivono in `pnpm-workspace.yaml`
  (il campo `pnpm` di package.json non è più letto)

## Aggiornamento degli artefatti locali solo su richiesta

Al termine dello sviluppo ordinario **NON** compilare o reinstallare
automaticamente i companion VS Code/Visual Studio, non aggiornare il package
locale `piw` e non arrestare o riavviare il bridge. Eseguire la procedura
seguente solo quando l'utente lo richiede esplicitamente dicendo di
**aggiornare gli artefatti**. La richiesta di una release costituisce invece
autorizzazione separata e, in quel caso, prevale la regola di build completa
indicata sopra, incluso il VSIX Visual Studio compilato tramite Wine su Linux.

- **Riavvio del bridge attivo — tutte le piattaforme**: quando si aggiornano gli
  artefatti, se un bridge `piw` è attivo leggere e conservare dal lock porta,
  bind e token senza mai stampare il token; preservare anche tutte le opzioni
  runtime attive, in particolare `--no-idle`. Eseguire `piw -k` e riavviare in
  background sulla stessa porta/bind passando il token precedente al nuovo
  launcher esclusivamente tramite la variabile interna `PIW_RESTART_TOKEN`. Il
  riavvio usa **sempre `--background --no-open`**: durante l'aggiornamento degli
  artefatti il browser NON si apre (nessuna tab nuova) e l'eventuale link
  autenticato stampato da `piw` va filtrato o non riportato, perché contiene il
  token. Il vecchio URL autenticato deve continuare a funzionare. Verificare
  dopo il riavvio che configurazione e token siano rimasti invariati. Se nessun
  era attivo, non inventare una porta e non avviarne uno implicitamente:
  segnalarlo chiaramente nel riepilogo finale.
- **Aggiornamento artefatti su Linux**: compilare il companion VS Code,
  reinstallarlo forzatamente e aggiornare anche il package locale `piw` (bundle
  launcher, bridge e UI servita dal browser). A fine lavoro comunicare
  all'utente che può eseguire il reload di VS Code e, se inizialmente attivo,
  che `piw` è stato riavviato in background, indicando la porta.
- **Aggiornamento artefatti su Windows**: compilare i companion VS Code e Visual
  Studio, reinstallare forzatamente entrambi e aggiornare anche il package
  locale `piw` (bundle launcher, bridge e UI servita dal browser). A fine lavoro
  comunicare all'utente che può eseguire il reload di VS Code e/o Visual Studio
  e, se inizialmente attivo, che `piw` è stato riavviato in background, indicando
  la porta.

## Architettura prevista (concept 0001 + 0002)

- Layering: UI web pura ↔ IDE bridge protocol ↔ host adapter ↔ pi core
- `pi --mode rpc` spawnato dall'host (JSONL su stdin/stdout, split solo su
  `\n`, mai `readline` di Node)
- Bridge Node stdio↔WebSocket per l'uso standalone (D5, decisione presa)
- Adapter VS Code = primo di tanti deploy (D3)
- Webview completa, no emulazione terminale (D1); UI lazy header/footer (D4)
- **Selezione/contesto editor: via API dell'IDE direttamente nell'adapter**
  (VS Code: `activeTextEditor` + `onDidChange*`, inviati con `selection_changed` /
  `selection_cleared` sul bridge protocol). Nessun WS né lock file di "Pi x IDE":
  pi-webview NON deve collidere con pi-x-ide in alcun punto (niente
  `~/.pi/pi-x-ide/`, niente porte/file condivisi). Il riuso dei lock file citato
  nel concept 0001 è stato superato dal piano 0002 (webview in-process).
  Il companion VS Code conserva l'ultima selezione in `workspaceState` e la
  ripubblica su richiesta della Webview dopo che il transport è pronto, così
  un Reload Window non la perde anche se il broadcast iniziale arriva troppo
  presto o il focus viene ripristinato direttamente sulla sidebar
- Riferimenti: `docs/concept/0001-webview-al-posto-del-terminale.md`,
  `docs/concept/0002-architettura-standalone-multi-ide-lazy-ui.md`,
  `docs/concept/0003-extension-ui-in-webview.md` (come i plugin "interfacciati"
  raggiungono la UI: gruppi A/B/C)

## Struttura directory

- `docs/concept/` — documenti di concept (numerati)
- `docs/plans/` + `docs/plans/done/` — piani (in corso / implementati)
- `src/` — codice sorgente (committato): `ide/` (IDE bridge protocol),
  `bridge/` (standalone, con `pi-process.ts` condiviso), `web/` (UI),
  `adapters/browser/` (core browser + companion Chrome Manifest V3),
  `adapters/vscode/` (companion VS Code), `adapters/visualstudio/`
  (companion Visual Studio, C# — build su Linux via wine,
  `tools/setup-vs-wine.mjs`)
- `packages/pi-webview/` — **package pi** distribuito via `pi install`:
  estensione pi-webview lato pi (auto-install/auto-update dei companion
  VS Code + Visual Studio, confronto di versione coi vsix inclusi) + vsix
  companion inclusi + **standalone**
  (UI buildata `dist/web`, bridge `dist/bridge.cjs` e bin npm `piw` per aprire la
  UI nel browser da shell — `src/bridge/piw.ts`); `scripts/` contiene utility
  CLI multipiattaforma aggiuntive, incluso `piw-public.mjs`, bundle e bin
  `piw-public` distribuito nello stesso package
- `tests/` — test unitari (`pnpm test`, `node --test tests/`)
- `tools/` — script di sviluppo (es. `check-package-manager.mjs`)
- `dist/` — output build, **gitignored**, specchia `src/`
- `.vscode-example/` — template impostazioni workspace (`.vscode/` è gitignored):
  `settings.json` disabilita il follow dei symlink ed esclude `**/.wine/**` da
  search/files/watcher. Su Linux il prefix wine (`src/adapters/visualstudio/.wine/`)
  espone `z:` → `/`: senza queste regole VS Code scansiona tutto il filesystem.
  L'utente lo usa copiando/rinominando la cartella in `.vscode/` quando serve

## Convenzioni

- **Commenti nel codice: SOLO in inglese** (mai commenti in italiano). Vale per tutto il sorgente: TS, CSS, HTML, script `tools/`, test.
- **Stringhe visibili all'utente: MAI hardcoded in una sola lingua** — passano SEMPRE dalla localizzazione: webview → `t()`/`tpl()` (JSON in `src/web/locale/`), companion VS Code → `hostT(locale, it, en)` con la locale letta dal config (`config.get().locale`). Notifiche desktop incluse. Nuove stringhe: aggiungere la chiave in `it.json` E `en.json`.
- Commit message in **inglese** (da ora in poi). Niente push automatico.
- **Firma dei commit**: aggiungere SEMPRE in coda il trailer
  `Co-authored-by: pi.dev <agent@pi.dev> (DeepSeek V4 Flash)` — con il nome
  del modello corrente della sessione al posto di "DeepSeek V4 Flash" (nome
  leggibile da provider+modello, es. da `PI_PROVIDER`/`PI_MODEL`). Deroga
  esplicita dell'utente alla regola globale che vieta le firme AI: vale solo
  per questo repo.
- **README: ruoli separati, mai duplicare**. La documentazione UTENTE
  (install, `piw`, install scripts/npm 12, uninstall, companion IDE) vive
  SOLO in `packages/pi-webview/README.md` (la pagina npmjs la mostra). Il
  `README.md` root è il landing per sviluppatori (cos'è, stato, quick start
  dev, struttura, architettura) e NON ripete la doc utente: al massimo un link
  alla npm page (`https://www.npmjs.com/package/@magiusche/pi-webview`).
  Quando serve aggiornare una sezione utente, aggiornare SOLO il README del
  pacchetto; cambi di design del packaging vanno riflessi in entrambi i punti
  dove necessario ma senza duplicare contenuto
- **Reminder versione e changelog**: al primo avvio dopo install/update,
  l'estensione mostra una sola volta per versione una card informativa nello
  stesso formato del riepilogo Context/Skills/Extensions, con tutte le modalità
  d'uso (Browser View, VS Code, Visual Studio, Chrome con URL Web Store) e le
  note della stessa versione. Lo stato globale vive in
  `~/.pi/pi-webview/release-reminder.json`, mai nella sessione.
  `CHANGELOG.md` è solo in inglese e viene incluso nel package npm; il titolo
  delle note resta localizzato nella UI.
- **README: matrice companion sempre aggiornata**. `README.md` (GitHub) e
  `packages/pi-webview/README.md` (npmjs) devono indicare chiaramente e in una
  lista dedicata tutti i companion IDE effettivamente implementati. Aggiornare
  entrambe le liste ogni volta che un companion viene aggiunto, rimosso o
  cambia supporto; non presentare come implementati adapter solo pianificati.
- Nessun secret/dato personale committato: `.env*`, file locali gitignored
- Nome progetto: `pi-webview`
- Package manager: **solo pnpm** (bloccato via `preinstall` →
  `tools/check-package-manager.mjs`)
- Script pnpm standard: `dev`/`dev:*`, `build`, `start`, `test`, `format`,
  `typecheck` (vedi piani in `docs/plans/`)
- Sorgente in `src/`, build in `dist/` (mai il contrario)
- **Deploy cross-platform** (Linux/macOS/Windows, D6): niente path o
  comandi unix hard-coded; `os.tmpdir()`/`path.join`; risoluzione binario
  `pi` (shim `.cmd` su Windows). La risoluzione della shell e gli eventuali
  errori del tool `bash` restano responsabilità del core di pi
- **Tema (D7)**: standalone → preferenza utente light/dark/system (default
  system), config in `src/bridge/config.ts` (cartella config utente per SO,
  accesso via `getConfig`/`setConfig`); in webview VS Code → tema dell'IDE
  (`data-vscode-theme-kind`, `--vscode-*`, `vscode-theme-changed`)
- **Grafica**: design system allineato a Codex (extension VS Code) — token
  derivati da `--vscode-*` con fallback standalone "Absolutely" (dark/light);
  thread centrato max 56rem, contenuti allineati a sinistra, niente bubble
  per l'assistente, accento terracotta `#cc7d5e` standalone, font base 16.5px.
  Loader spinner nel blocco pensiero durante l'elaborazione (niente status
  line ridondanti). Copia: un solo componente `.copy-btn` nei blocchi codice.
  Per verificare la grafica senza modello: `?demo=1` (+ `?theme=` `?lang=`)
- **Icona di prodotto unica (tile terracotta)**: ovunque il fondo non sia noto,
  il marchio è il tile terracotta opaco — `media/icon.png` (128×128) per favicon
  standalone, notifiche desktop, icona estensione VS Code (activity bar e vista
  comprese), vsix IDE e icona 32×32 del companion Visual Studio; il companion
  Chrome usa `src/adapters/browser/chrome/icons/icon-{16,32,48,128}.png`.
  Mai glifi chiari su trasparenza in questi punti: spariscono sul chiaro.
  I glifi monocromatici `media/icon-light.png` / `media/icon-dark.png` restano
  solo per i pulsanti della title bar dell'editor (VS Code `{light,dark}`)
- **i18n (locale)**: pattern radv-2/client — JSON per lingua in
  `src/web/locale/{it,en}.json`, `src/web/i18n.ts` (`t()`, fallback it),
  lingua di sistema dal browser, preferenza salvata in localStorage
  (`pi-webview-locale`) e nella config utente (campo `locale`,
  via `getConfig`/`setConfig`). Tutte le stringhe UI passano da `t()`
- **Markdown**: risposte renderizzate con `marked` + `DOMPurify`
  (`src/web/markdown.ts`), streaming con re-render a rAF; blocchi codice
  trasformati nel pattern `.code-block` con `Copia`. Anche il blocco pensiero
  rende markdown (`renderThinkingBody`), ma in modo **pigro**: nessuna
  formattazione se il blocco è chiuso, prima passata all'apertura, e durante
  lo streaming si ridisegna solo il blocco visibile (`thinkingPaintDecision`
  in `src/web/thinking-render.ts`). I blocchi pensiero consecutivi del provider
  restano una card unica (l'accumulo ignora il `contentIndex`). Il blocco pensiero
  è SEMPRE prima del testo (slot dedicato nel DOM), loader + timer secondi
  durante lo streaming, collassato per default (click per aprire)
- **Agentic thinking**: raggruppa attività interne consecutive senza creare
  wrapper assistant vuoti. Testo visibile, `ask_user`, compaction, messaggi
  utente iniettati via steering e messaggi `custom` arrivati da un'altra
  sessione (`session-control send`) chiudono sia il blocco Agentic sia
  l'eventuale thought normale; l'attività interna successiva apre sempre un
  nuovo blocco. Live e history devono spezzare allo stesso punto: la card del
  messaggio custom resta quindi FUORI dal blocco, come nella cronologia
  ricostruita. Prima di attività reale, dopo 1 secondo dall'avvio
  dell'elaborazione, il live shell mostra `Waiting for response`; diventa
  `Agentic thinking` solo al primo thought/tool. Durante una compaction
  automatica l'outer agent run resta attivo fino ad `agent_settled`: al
  `compaction_end` e al successivo `turn_start` composer, steering e STOP
  devono quindi restare attivi
- **Tool result come risposta finale**: durante un agent run la Webview conserva
  l'ultima sequenza di tool result. Se `agent_settled` arriva senza contenuto
  assistant visibile successivo, quei risultati vengono promossi fuori dalle
  card e dall'Agentic thinking come risposta finale. Dopo STOP o un run
  `aborted`, invece, nessun risultato viene promosso (nemmeno quelli tardivi):
  resta nelle card e compare un evento d'interruzione localizzato. L'estensione
  persiste l'evento come entry `custom` non-context `pi-webview-agent-stop` a
  `agent_settled`; la UI lo ricostruisce da `get_entries` nel branch attivo,
  rispettando la compaction, e riconosce anche gli assistant `aborted` legacy.
  La history ricostruisce la stessa decisione. Il renderer è type-aware: testo,
  JSON, code fence, immagini, file, media e resource link hanno presentazioni
  dedicate; un tipo sconosciuto usa sempre un fallback JSON e non viene perso
- **Link in chat**: le destinazioni locali Markdown sono inerti nel DOM e
  il click esplicito invia `openLocalLink` all'host, che risolve i percorsi
  relativi al workspace della sessione. VS Code rivela il file in Explorer e
  lo apre con `vscode.open`; fuori workspace, o da browser/Chrome, apre il
  sistema operativo dell'host (solo documenti/media ammessi e cartelle).
  `openFile` resta l'azione separata dei tool/allegati. Solo dopo un hover
  si caricano le anteprime immagine: `readLinkImage` per i file locali (raster
  verificato, massimo 8 MiB), direttamente nel browser senza referrer per
  gli URL web. `linkTooltipMaxChars` vive solo in `config.json`, fallback 50.
- **Cambio cartella dalla dropdown sessioni**: standalone e Chrome mostrano il pulsante cartella (`changeWorkspace` → `askWorkspaceAction`) con tre scelte — **sposta la sessione** nella nuova cartella, **fork**, **nuova sessione** (`setWorkspace`, `action: "move" | "fork" | "new"`). `move` copia la conversazione con l'header del nuovo workspace e rimuove l'originale (nessun duplicato; la copia eredita il `parentSession` dell'originale per non lasciare un riferimento pendente): il bridge ferma pi prima della copia/rimozione, riparte sulla copia e, se la copia fallisce, riavvia pi sulla sessione intatta. Una sessione vuota salta il dialog e si sposta direttamente.
- **Header**: niente brand/stato testuale — dropdown sessioni (lista da
  `src/bridge/sessions.ts`, `~/.pi/agent/sessions/`; switch via
  `switch_session` RPC + ricarica cronologia) + dot connessione + pulsante
  reload + gear (settings: lingua e tema in pannello). `color-scheme` per
  tema sui form nativi (dropdown che rispettano il tema). Ogni cambio,
  creazione, fork o cancellazione sessione attiva subito il loading overlay e
  blocca mouse, composer e shortcut fino al caricamento della nuova cronologia
- **Chip costo/saldo del provider**: il saldo è risolto dall'**host dell'API**
  del provider, mai da un id provider hardcoded — la webview manda il `baseUrl`
  del modello corrente (da `get_available_models`, con fallback `models.json`),
  gli host risolvono il reader del payload (`balance.ts`, mirror C#
  `BalanceClient.cs`). Un provider custom che punta allo stesso host (es. una
  seconda chiave DeepSeek) si comporta come quello integrato. Il costo sessione
  resta visibile da solo (`cost-only`) quando il provider non espone un saldo,
  con 3-4 decimali sotto il centesimo
- **Pulsante reload**: riavvia il processo pi (IdeRequest `restartPi`,
  gestito dai 3 host con la stessa meccanica dell'apply dei CLI flags:
  `connection_closed(reason restart)` + `pi_restarted` → re-init trasparente,
  sessione corrente ripresa) e poi ricarica la pagina (standalone:
  `location.reload`; IDE: `reloadWebview`, re-servita dall'host). Il prompt
  `/reload` non viene mai inviato a pi
- **CLI flags su sessioni vuote**: i flag restano per-sessione nel JSONL, ma
  durante `Applica` una sessione nuova e ancora vuota può perdere il proprio
  file mentre il vecchio processo pi termina. I 3 host devono quindi riavviare
  usando direttamente i valori appena applicati, mantenerli in memoria finché
  la sessione non espone il nuovo path e persisterli al successivo
  `storeSession`; non rileggerli soltanto dal file appena eliminato
- **Settings — Applica unico**: il dialog mostra un solo `Applica` globale,
  visibile esclusivamente quando URL browser, impostazioni pi.dev staged o flag
  CLI differiscono dai valori salvati. Le preferenze Webview applicabili live
  restano immediate. Le modifiche pi.dev file-backed e i flag CLI vengono
  inviate insieme ai 3 host e causano un solo riavvio della sessione; il cambio
  URL Chrome usa la stessa azione e riconnette l'interfaccia
- **Controllo aggiornamenti (scudo header)**: il check pi core + estensioni
  npm è **live, senza cache** (modulo `packages/pi-webview/lib/update-check.ts`):
  ogni avvio di pi lo esegue non bloccante a load dell'estensione e il
  risultato va nello startup-info per-pid con `updateCheckedAt` (timestamp
  dell'ultimo check completato). Lo scudo è SEMPRE visibile: azzurro = tutto
  all'ultima versione (click → check manuale ORA via `/piw update.check` +
  polling di `getStartupInfo` finché `updateCheckedAt` supera il momento del
  click; se emerge un aggiornamento → scudo giallo + dialog), giallo pulsante
  = aggiornamento disponibile (click → dialog di revisione →
  `/piw update.pi.core.exts`). I 3 host servono `getStartupInfo` dallo stesso
  file `~/.pi/pi-webview/startup-info-<pid>.json`. L'opt-in Webview
  `allowRemoteNpmUpdates`, protetto da conferma del rischio supply-chain,
  aggiunge `npm_config_allow_remote=all` solo all'ambiente del child
  `pi update`; un fallimento `EALLOWREMOTE` senza opt-in produce anche un
  suggerimento warning localizzato nella chat. L'opt-in separato
  `dangerouslyAllowAllNpmScripts`, con conferma esplicita del rischio di
  esecuzione arbitraria, aggiunge
  `npm_config_dangerously_allow_all_scripts=true` allo stesso child; il warning
  npm sugli install script bloccati suggerisce questa impostazione senza
  trasformare l'update riuscito in errore. Al termine dell'update, un errore
  riabilita lo scudo giallo per il retry; il successo lo rende azzurro,
  senza pulse e disabilitato fino al riavvio richiesto di pi, segnalato anche
  da un warning localizzato nella chat
- **Comandi TUI di pi nel composer**: `/compact`, `/new` e `/name` ripetono
  le azioni GUI omonime (compact RPC, nuova sessione, rename della sessione
  corrente via `set_session_name`). I comandi senza equivalente webview
  (`/reload`, `/login`, `/logout`, `/import`, `/share`, `/scoped-models`,
  `/changelog`, `/hotkeys`, `/quit`, `/model`, `/thinking`) non vengono mai
  inviati a pi (né prompt né steering): mostrano solo un messaggio in chat
  («validi solo da terminale»). I comandi delle estensioni vengono inviati col
  testo esatto, senza allegare automaticamente il contesto editor; se
  `get_commands` fallisce, un input slash non verificato viene bloccato invece
  di rischiare di finire come prompt/steering al modello
- **Project trust (chip + dialog)**: il chip mostra solo lo stato effettivo del
  processo pi in esecuzione (`trusted`/`untrusted`). In RPC non esiste il
  livello `ask`: senza decisione salvata e con `defaultProjectTrust: "ask"` le
  risorse protette del progetto vengono ignorate, quindi lo stato è
  `untrusted`. Il click apre un dialog con le stesse opzioni del prompt TUI di
  pi (`trust`, `trust-parent`, `trust-session`, `untrust`, `untrust-session`,
  lista fornita dall'host); le opzioni `*-session` non persistono nulla e
  lanciano pi con `--approve`/`--no-approve` validi per il solo processo
  successivo. Una decisione è applicata da un riavvio di pi: automatico se la
  sessione non sta lavorando, altrimenti il dialog chiede "riavvia ora /
  riavvia più tardi"; con "più tardi" l'icona resta quella del processo in
  esecuzione con un `!` rosso accanto. Lo stato vive nell'host
  (`TrustRuntime` in `src/bridge/trust.ts`, mirror C#
  `PiWebview.Vs.Core/Platform/TrustRuntime.cs`), mai nel JSONL di sessione
- **Recupero readiness sessione**: `SessionRecovery` nella UI ritenta solo letture
  dopo avvii lenti, senza sovrapporre tentativi né ricostruire history durante
  un run attivo. `getStartupInfo` aggiunge lo snapshot opzionale `statusSnapshot`
  (ultimi `setStatus`, clear inclusi), volatile per processo e coerente nei tre
  host. Snapshot tardivi non sovrascrivono eventi live più recenti. Mai ritentare
  automaticamente `new_session`, prompt o steering dopo un timeout: riconciliare
  con `get_state`. Vedi `docs/concept/0006-session-readiness-recovery.md`.
- **Riconnessione standalone**: la pagina browser ritenta la connessione al
  bridge ogni 5 s solo con `document.visibilityState === "visible"` e tenta
  subito quando torna visibile; quando il bridge è di nuovo su, la stessa
  sessione viene ripresa senza reload
  (la URL contiene l'id, e ogni tentativo ri-risolve `bridge-config.json`, quindi
  funziona anche se il token è stato ruotato su loopback). Logica in
  `src/web/reconnect.ts` (`ReconnectLoop`), non duplicata negli host IDE e nei
  companion. In loopback (spia verde) la chiusura del socket ferma pi. Per un
  endpoint remoto, anche in Chrome, il bridge conferma `persistent_session`
  (spia azzurra) e mantiene il processo fino a 60 minuti consecutivi senza
  client né lavoro (`agent_settled`, non `agent_end`; compaction inclusa).
  Un canale trattenuto impedisce lo shutdown idle del bridge. Il riaggancio
  autenticato per id, anche dalla dropdown, sostituisce il socket precedente
  (4001, niente retry). `get_messages` resta autoritativo: `live` aggiunge
  solo lo stato volatile al confine della risposta (stream incompleto, tool,
  interazione e ultimo `queue_update`), mai comandi da reinviare.
- **Steering — pi è l'unica fonte autoritativa**: la webview invia subito a pi
  (`prompt` con `streamingBehavior: "steer"`, oppure `steer` durante la
  compaction), rende la coda esclusivamente da `queue_update` e usa
  `clear_queue` per dequeue/STOP. Vietati code semantiche locali, persistenza,
  retry, attese di consegna, riconciliazione o riapplicazione locale delle
  modalità; restano ammessi solo buffer tecnici di trasporto/backpressure
- **Barra stato**: posizione (`above`/`below`/`topbar`) e compattezza sono
  preferenze globali indipendenti. Gli slot `setStatus` sono identificati dal
  `statusKey` RPC: click con conferma per nasconderli, ripristino dai settings;
  le chiavi nascoste vivono in `hiddenStatusKeys` nella config utente
- **Griglia del composer**: tutto ciò che è statico (riga del contesto editor/pagina
  `#selection-panel`, badge di stato, input box, toolbar) vive DENTRO `<footer>`,
  cioè sotto il suo bordo superiore, e con la stessa geometria
  (`width: 100%` + `max-width: var(--thread-max-width)` centrata). Sopra il
  divider c'è solo la chat scrollabile più la coda steering (contenuto di
  conversazione, non contesto del composer): nessun elemento statico deve
  flottare sopra il bordo, sembrerebbe appartenere alla chat
- **Avvio standalone**: una nuova sessione aperta da `piw` usa il `cwd` della
  shell che ha invocato il comando, anche quando riutilizza un bridge già
  attivo; se il `cwd` non è leggibile usa la home dell'utente. Il path resta
  interno al bridge e nell'URL compare solo un identificativo opaco di lancio.
  Il bind resta `127.0.0.1` per default; `--ip <IPv4>`/`--host <IPv4>` aggiunge
  uno specifico indirizzo mantenendo il loopback, mentre `0.0.0.0` include
  tutte le interfacce. L'accesso non-loopback richiede il link autenticato
  stampato da `piw`. Dietro un reverse proxy locale, il bridge considera
  `X-Forwarded-For`/`X-Forwarded-Proto` solo se il peer diretto è loopback,
  preservando autenticazione remota e WebSocket `ws://`/`wss://` corretti.
  Il comando multipiattaforma `piw-public <port> (--ip <IPv4> | --tailscale)
[--wait]` usa l'IPv4 esplicito o rileva quello Tailscale, chiede conferma solo
  se deve fermare un bridge `piw` già attivo, genera sempre un token nuovo e
  mostra URL autenticato + QR nel terminale; `piw` e `piw-public` vengono
  linkati/rimossi insieme dall'estensione pi
  (`~/.local/bin` su Unix, shim `.cmd` in `%APPDATA%\\npm` su Windows)
- **Refresh standalone**: la pagina sostituisce `?new=1` con `?s=<sessionId>`
  appena pi espone il file sessione (in remoto basta l’id di `get_state`,
  anche prima della prima scrittura). Il path locale non compare nell'URL: al
  refresh il bridge risolve l'id e riprende la sessione nel `cwd` salvato nel
  suo header
- **Runtime**: `src/web/environment.ts` rileva la modalità all'avvio
  (`standalone` | `browser-extension` | `vscode` | `ide`) per variare il comportamento in base
  all'ambiente (es. trasporto, tema, futuri comportamenti IDE)

## Integrazione IDE (distribuzione)

L'addon si installa con **`pi install ./packages/pi-webview`** (o da git/npm).
L'estensione pi-webview (lato pi) rileva gli IDE installati e **auto-installa i
companion** — modello pi-x-ide, ognuno solo se l'IDE è presente:

> **Il check/install dei companion è CENTRALIZZATO** in un unico modulo,
> `src/bridge/companions.ts` (`ensureCompanions` + `formatCompanionNotes`):
> l'estensione pi (`packages/pi-webview/extension.ts`, canale ui.notify) e
> `piw` (`src/bridge/piw.ts`, canale console) chiamano la STESSA implementazione
> per entrambi i companion. Contratto unico: skip silenzioso se l'app non è
> installata o se la versione installata eguaglia il vsix; in ogni altro caso
> (installato/aggiornato/errore) una nota viene riportata in entrambi i canali.
> Niente logica companion duplicata negli entry point — solo formattazione dei
> messaggi (inglese per l'estensione, italiano per piw).
> **Progresso visibile**: `ensureCompanions` accetta `opts.onStep` (riga di
> progresso per OGNI fase, skip inclusi; flag `action` sui passi che portano a
> lavoro reale). All'avvio automatico (pi.dev, `piw`, bridge) i passi di check
> sono bufferizzati e flushati alla PRIMA azione (prima dell'install), poi
> streammati uno per uno; niente azione = silenzio totale. I comandi espliciti
> `/piw install|reinstall|uninstall` loggano SEMPRE: streammano ogni passo e
> chiudono con UN recap (note + reload hint singolo per IDE toccato, mai uno
> per installazione). `piw` stampa in console, l'estensione notifica
> (status line per passo, recap finale unico) e scrive in
> `~/.pi/pi-webview/companion-install.log`.
> **Manutenzione in background**: il factory avvia l'auto-install in modo
> asincrono e consente il completamento dell'avvio RPC durante i check/install.
> Gli esiti raggiungono la UI anche dopo `session_start`; i comandi espliciti passano
> `ignoreAutoInstall: true` (funzionano anche con `PI_WEBVIEW_AUTO_INSTALL=0`).

- **VS Code**: il CLI `code` è risolto da `PATH` o dalle posizioni di
  installazione standard; ultima risorsa: estrazione ZIP in-process del VSIX in
  tutte le directory extensions desktop/Server rilevate (`VSCODE_AGENT_FOLDER`,
  `.vscode-server`, varianti Insiders), senza utility esterne e senza rimuovere
  la copia precedente prima della validazione — `code --install-extension` sul
  vsix incluso (`companion/pi-webview-ide.vsix`); il companion crea la webview
  della sidebar, spawna `pi --mode rpc` (env `PI_WEBVIEW_COMPANION=1`) e parla
  l'IDE bridge protocol via postMessage. Sviluppo dell'adapter: F5 con
  `launch.json` (Extension Development Host) dopo `pnpm compile`.
- **Chrome**: companion Manifest V3 in `src/adapters/browser/chrome/`; la stessa
  Web UI gira nel Side Panel e si collega a un `piw` già attivo tramite URL
  HTTP(S) completo (default `http://127.0.0.1:7361`). Il contesto visibile
  contiene favicon/titolo/URL e selezione. L'handoff viene proposto prima del
  caricamento completo della standalone, riassocia il WebSocket allo stesso
  channel/processo pi e chiude la tab sorgente subito dopo l'ack di adozione,
  senza attendere il loader del pannello. Una connessione diretta avvia le nuove
  sessioni nella home utente; resume e handoff conservano il workspace della
  sessione. Nel filtro `All`, scegliere una sessione di un altro workspace nel
  companion Chrome riprende sempre l'originale nel suo path senza dialog di
  fork e senza duplicarla; soltanto gli host IDE a workspace fisso mantengono
  il flusso di fork cross-workspace.
  I tool `browser_page_dom`, `browser_page_element_dom`,
  `browser_page_screenshot`, `browser_page_editor`, `browser_page_class`,
  `browser_page_style`, `browser_page_click`, `browser_page_navigation`,
  `browser_page_scroll` e `browser_page_action`
  usano un broker privato per-channel solo loopback. Il DOM completo e quello
  mirato condividono il consenso DOM; mutazioni di classi CSS/stili inline,
  click tramite selettore/hit-test visuale/coordinate, reload/navigazione
  HTTP(S) e azioni strutturate (`click`, `type`, `select`, `focus`, `scroll`)
  condividono il consenso azioni; screenshot resta indipendente. Gli eventi
  sintetici del click devono restare `cancelable: true` (non è il default del
  costruttore `MouseEvent`/`PointerEvent`): altrimenti il `preventDefault()`
  della pagina è inefficace e il browser esegue comunque l'attivazione (`submit`
  GET, cambio hash, navigazione), duplicando o forzando l'azione predefinita. Il
  risultato dell'azione riporta `defaultPrevented`, `outcome`
  (`dispatched`/`canceled`/`suppressed`), il target realmente colpito, l'hash
  risultante e a livello di payload `actionId` con URL prima/dopo. "Dispatched N
  of M" conferma solo la consegna degli eventi, mai l'esito applicativo: un
  timeout, un abort o un errore riportano `outcome: "unknown"` (la pagina può
  aver agito) e nessun retry automatico è ammesso. Il default viene annullato
  solo su richiesta esplicita dell'azione (`defaultAction: "suppress"`, riportato
  come `defaultActionSuppressed`), applicata con un listener capture sul singolo
  evento perché `dispatchEvent` azzera il canceled flag; serve per i controlli SPA
  (`a[href="#"]`, submit il cui handler non chiama `preventDefault`) e non deve
  diventare il comportamento predefinito. L'estensione non forza e non duplica
  mai il default. Il click
  visuale usa `elementFromPoint` anche per overlay fratelli; le coordinate sono
  pixel CSS del viewport e costituiscono solo un fallback. Lo scroll supporta
  pagina/contenitore per delta e `scrollIntoView` mirato; la navigazione usa la
  Tabs API, mai script pagina. Gli eventi puntatore restano sintetici: il
  companion non richiede il permesso Chrome `debugger` e non usa CDP.
  `browser_page_editor` legge e scrive il documento reale degli editor di codice
  web tramite le API dell'editor, anche dentro gli iframe. Il riconoscimento è
  per **forma di API**, mai per nome di libreria (`value-api`,
  `offset-document`, `model-registry`). La scoperta è _shape-first e per elemento_:
  nessun budget globale di oggetti (una pagina grande + expando dei framework lo
  esaurirebbe prima del wrapper reale), chiavi `__react*`/`__vue*`/`__ngContext*`/
  `__svelte*`/`__zone_symbol__*`/`jQuery*` ignorate, cap elementi 50000. Il click
  attende i frame prima del dispatch con budget 250 ms: con rAF sospeso (finestra
  occlusa/background) l'azione procede e riporta `rafTimedOut`, invece di finire
  in timeout del bridge. pi e companion Chrome condividono
  `COMPANION_PROTOCOL_VERSION` (in `src/ide/browser-tools.ts`, oggi 2): il
  companion timbra ogni risultato e il tool rifiuta esplicitamente i payload di
  un companion più vecchio, invece di mostrare campi mancanti come risultato
  vuoto ma valido (un compact DOM risposto con HTML completo è un errore; id
  duplicati sono rifiutati). Un editor nuovo che espone una di queste
  forme funziona senza codice nuovo, e il ramo `dom-field` copre la sola pipeline
  di editing standard dichiarando `verificationLevel: "dom-only"` (nessuna API
  standard espone il modello: non si deve mai dichiarare più di quanto si può
  verificare). Gli `editorId` devono essere univoci nel frame (indice per
  posizione, mai per conteggio: il caso `f0:dom-field:0` duplicato era un bug
  reale) e una richiesta che risolve più target va rifiutata; `filters`
  `visibleOnly`/`editableOnly` servono a scartare i campi helper nascosti o
  readonly. `browser_page_dom` restituisce di default una vista **compatta**
  (controlli visibili con etichetta, valore, stato e selettore univoco; niente
  `script`/`style`/`template`/`noscript`/`svg`/`iframe`; valori e attributi simili
  a segreti redatti), con `mode: "full"` come lettura completa esplicita. Un
  elemento visibile richiede anche `rect.right > 0 && rect.bottom > 0`: i widget
  parcheggiati fuori schermo non sono visibili. Dettagli: iniezione di una funzione pacchettizzata in `world: "MAIN"` (unico modo
  per raggiungere gli oggetti dell'editor), `list`/`read` con hash del contenuto,
  scritture vincolate all'hash precedente e sempre rilette per verifica. La
  modifica del documento è separata dal Salva dell'applicazione (nessun
  salvataggio/invio automatico).
  **JavaScript arbitrario — regola esplicita (decisione utente, 2026-10-26)**:
  è ammesso SOLO tramite `browser_page_script`, che esegue il codice in
  `world: "MAIN"` con privilegi della pagina, timeout (100–10000 ms) e limite di
  output serializzato (~32 KB, troncato e segnalato). Richiede una classe di
  consenso dedicata `script`, mai implicita nei grant `dom`/`action`/`screenshot`,
  con i tre ambiti esistenti (sessione pi, sito, globale) e dialog che mostra il
  codice e il timeout richiesti. Nessun altro punto del codice può valutare
  codice dinamico: `new Function` esiste solo in
  `src/adapters/browser/chrome/page-script.ts`. Restano vietati bypass di
  login/OAuth/MFA/CAPTCHA, dump di credenziali/cookie o dati personali,
  salvataggi/invii automatici e l'uso di Chrome debugger/CDP. Se il codice
  ufficiale deve essere ridotto o rimosso (es. policy Chrome Web Store), va
  aggiornata questa regola e la dichiarazione in `docs/chrome-web-store.md`.
  Ogni
  consenso ha tre ambiti: sessione pi corrente (salvato nel JSONL della
  sessione), origine in ogni sessione o globale (salvati nella config piw).
  Dopo il consenso non vengono mostrate altre conferme per la stessa operazione
  nell'ambito scelto; la dialog delle azioni avverte degli effetti esterni e
  mostra target e anteprime della prima sequenza. I settings Chrome consentono
  di azzerare i grant persistenti e quelli della sessione corrente. Non viene
  mai eseguito JavaScript arbitrario.
  L'intento di sessione vive in `chrome.storage.session` per finestra: una
  nuova finestra apre sempre una sessione nuova, mentre handoff, reload e
  reconnect conservano la sessione della sola finestra interessata.
  Chrome impone conferma utente per installazione e rimozione: `/piw install`
  apre il Web Store quando `CHROME_WEB_STORE_ID` è valorizzato, altrimenti il
  flusso Load unpacked. Firefox resta fuori dal perimetro fino al completamento
  della pubblicazione Chrome.
- **Visual Studio** (solo Windows): rilevamento istanze con `vswhere.exe`
  (`-products * -prerelease` — VS 2026/18.0 è preview e senza `-prerelease`
  l'istanza non viene listata; nessun filtro workload) + installazione
  `VSIXInstaller.exe` **per istanza** con `/instanceIds:` (senza di esso il
  vsix finisce SOLO nell'istanza più recente — la 2022 non verrebbe mai
  installata quando c'è anche la 2026), per-user (`/q`, nessuna elevazione)
  con fallback `/q /a`, sul vsix incluso
  (`companion/pi-webview-visualstudio.vsix`, build su Linux via wine —
  `tools/setup-vs-wine.mjs`); le istanze fuori range manifest [17.0, 19.0)
  (es. VS 2019/16.x) vengono saltate; skip silenzioso senza Visual Studio.

## Aggiornamento automatico

Aggiorna questo file solo quando introduci modifiche importanti, strutturali
e durevoli, come nuove librerie, cambi architetturali, nuove convenzioni,
comandi/tooling, contratti API o procedure di deploy. Non aggiornarlo per fix
ordinari, ritocchi UI, implementazioni banali, dettagli temporanei o
cronologia delle attività. Mantieni il file snello e utile alle sessioni
future.
