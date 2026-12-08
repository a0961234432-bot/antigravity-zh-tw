import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(__dirname, "..");

const mainI18n = require(path.join(projectDir, "runtime", "mainI18n.js"));
const preloadI18n = require(path.join(projectDir, "runtime", "preloadI18n.js"));
const zhDict = JSON.parse(fs.readFileSync(path.join(projectDir, "dict", "zh-TW.json"), "utf8"));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- 1. Fake Electron Menu + Dialog + Dual-layer + fs.watch tests for mainI18n.js ----------
function makeFakeElectron() {
  let appMenu = null;
  class FakeMenuItem {
    constructor(opts) {
      Object.assign(this, opts);
      if (Array.isArray(opts.submenu)) {
        this.submenu = new FakeMenu(opts.submenu.map((s) => (s instanceof FakeMenuItem ? s : new FakeMenuItem(s))));
      }
    }
  }
  class FakeMenu {
    constructor(items = []) {
      this.items = items;
    }
    static buildFromTemplate(tpl) {
      return new FakeMenu(tpl.map((t) => (t instanceof FakeMenuItem ? t : new FakeMenuItem(t))));
    }
    static setApplicationMenu(m) {
      appMenu = m;
    }
    static getApplicationMenu() {
      return appMenu;
    }
  }
  class FakeTray {
    setContextMenu(m) {
      this._ctx = m;
    }
  }
  const handlers = new Map();
  const sent = [];
  const dialogCalls = [];
  const sharedMainWc = {
    isDestroyed: () => false,
    send: (ch, payload) => sent.push({ ch, payload }),
  };
  return {
    Menu: FakeMenu,
    MenuItem: FakeMenuItem,
    Tray: FakeTray,
    dialog: {
      showMessageBox: async (a, b) => {
        const opts = b !== undefined ? b : a;
        dialogCalls.push(opts);
        return { response: 0 };
      },
      showMessageBoxSync: (a, b) => {
        const opts = b !== undefined ? b : a;
        dialogCalls.push(opts);
        return 0;
      },
    },
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: sharedMainWc,
        },
      ],
    },
    webContents: { getAllWebContents: () => [sharedMainWc] },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    shell: { openPath: async () => "" },
    _getAppMenu: () => appMenu,
    _handlers: handlers,
    _sent: sent,
    _dialogCalls: dialogCalls,
  };
}

{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-main-test-"));
  const cfgPath = path.join(tmpDir, "config.json");
  const customPath = path.join(tmpDir, "custom.json");
  const missingPath = path.join(tmpDir, "missing.json");
  fs.writeFileSync(
    customPath,
    JSON.stringify({
      meta: { version: "1.0.0" },
      menu: { Docs: "自訂說明文件" },
      exact: { "Custom Override Key": "個人覆寫值" },
      patterns: [{ regex: "^Custom\\s+(\\d+)$", replace: "自訂編號 $1" }],
    }),
    "utf8"
  );
  // Test relative path resolution in config.json (portable config.example.json pattern)
  const relCfgPath = path.join(tmpDir, "rel_config.json");
  fs.writeFileSync(
    relCfgPath,
    JSON.stringify({
      enabled: true,
      collectMissing: false,
      dictPath: path.relative(tmpDir, path.join(projectDir, "dict", "zh-TW.json")),
      customDictPath: "custom.json",
      missingPath: "missing.json",
    }),
    "utf8"
  );
  const relController = mainI18n.createI18nController({ configPath: relCfgPath });
  assert.equal(path.resolve(relController.config.customDictPath), path.resolve(customPath));
  assert.equal(relController.dict.menu.Docs, "自訂說明文件");

  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      enabled: true,
      collectMissing: true,
      dictPath: path.join(projectDir, "dict", "zh-TW.json"),
      customDictPath: customPath,
      missingPath,
    }),
    "utf8"
  );
  process.env.ANTIGRAVITY_I18N_CONFIG = cfgPath;

  const fakeElectron = makeFakeElectron();
  const controller = mainI18n.initMainI18n(fakeElectron, { watchDebounceMs: 60 });
  assert.ok(controller, "Controller initialized");

  // Build original English menu like menu.js does
  const origMenu = new fakeElectron.Menu([
    new fakeElectron.MenuItem({
      label: "File",
      role: "fileMenu",
      submenu: [new fakeElectron.MenuItem({ label: "New Window", click: () => {} })],
    }),
    new fakeElectron.MenuItem({
      label: "Help",
      role: "help",
      submenu: [new fakeElectron.MenuItem({ label: "Docs", click: () => {} })],
    }),
  ]);
  fakeElectron.Menu.setApplicationMenu(origMenu);

  // Original menu MUST retain English 'File' and 'Help' for async addWslConnectMenu
  assert.equal(origMenu.items[0].label, "File");
  assert.equal(origMenu.items[1].label, "Help");
  assert.equal(fakeElectron.Menu.getApplicationMenu().items[0].label, "File");

  // Installed Electron app menu MUST be translated + custom.json overrides zh-TW.json
  const applied = fakeElectron._getAppMenu();
  assert.equal(applied.items[0].label, "檔案");
  assert.equal(applied.items[0].submenu.items[0].label, "新增視窗");
  assert.equal(applied.items[1].label, "說明");
  assert.equal(applied.items[1].submenu.items[0].label, "自訂說明文件");
  assert.equal(applied.items[2].id, mainI18n.I18N_MENU_ID);

  // Native dialog.showMessageBox & showMessageBoxSync translation (without mutating input object)
  const rawDialogOpts = {
    title: "Confirm Quit",
    message: "Are you sure you want to quit?",
    detail: "There may be agents or background tasks running.",
    buttons: ["Quit", "Cancel"],
  };
  await fakeElectron.dialog.showMessageBox({}, rawDialogOpts);
  assert.equal(rawDialogOpts.title, "Confirm Quit"); // original object untouched
  assert.equal(fakeElectron._dialogCalls[0].title, "確認結束");
  assert.equal(fakeElectron._dialogCalls[0].message, "確定要結束 Antigravity 嗎？");
  assert.deepEqual(fakeElectron._dialogCalls[0].buttons, ["結束", "取消"]);

  fakeElectron.dialog.showMessageBoxSync({ title: "Check for Updates", message: "No updates available", buttons: ["OK"] });
  assert.equal(fakeElectron._dialogCalls[1].title, "檢查更新");
  assert.equal(fakeElectron._dialogCalls[1].message, "目前已是最新版本");
  assert.deepEqual(fakeElectron._dialogCalls[1].buttons, ["確定"]);

  // P2-3: Ellipsis normalization in dialog.showMessageBoxSync
  fakeElectron.dialog.showMessageBoxSync({ title: "Checking for Updates\u2026" });
  assert.equal(fakeElectron._dialogCalls[2].title, "正在檢查更新...");

  // Tray template + dynamic agent count update
  const tray = new fakeElectron.Tray();
  const trayMenu = fakeElectron.Menu.buildFromTemplate([
    { id: "running-agents", label: "No agents running", enabled: false },
    { type: "separator" },
    { label: "Open Antigravity", click: () => {} },
    { label: "Quit", click: () => {} },
  ]);
  tray.setContextMenu(trayMenu);
  assert.equal(tray._ctx.items[0].label, "目前無執行中的代理");
  assert.equal(tray._ctx.items[2].label, "開啟 Antigravity");
  assert.equal(tray._ctx.items[3].label, "結束");
  assert.equal(tray._ctx.items[4].id, mainI18n.I18N_MENU_ID);

  // Simulate updateTrayAgentCount(2)
  tray._ctx.items[0].label = "2 agents running";
  tray.setContextMenu(tray._ctx);
  assert.equal(tray._ctx.items[0].label, "執行中代理：2 個");
  assert.equal(tray._ctx.items.filter((x) => x.id === mainI18n.I18N_MENU_ID).length, 1);

  // Reload IPC test (must also deduplicate broadcastState across BrowserWindow + webContents)
  const sentBeforeReload = fakeElectron._sent.length;
  const reloadRes = fakeElectron._handlers.get("ag-i18n:reload-dict")();
  assert.equal(reloadRes.ok, true);
  assert.ok(reloadRes.exactCount > 2000);
  assert.equal(fakeElectron._sent.length - sentBeforeReload, 1, "broadcastState must send only once per WebContents");

  // fs.watch auto-reload on valid custom.json edit + corrupt JSON resilience
  fs.writeFileSync(
    customPath,
    JSON.stringify({ meta: { version: "1.0.0" }, menu: { Docs: "即時熱重載文件" }, exact: {}, patterns: [] }),
    "utf8"
  );
  await sleep(300);
  assert.equal(fakeElectron._getAppMenu().items[1].submenu.items[0].label, "即時熱重載文件");

  // Write corrupt JSON -> previous valid dict MUST be preserved!
  fs.writeFileSync(customPath, "{ broken json !!!", "utf8");
  await sleep(300);
  assert.equal(controller.dict.menu.Docs, "即時熱重載文件");

  // Toggle enabled OFF -> BOTH app menu AND tray menu MUST revert to English; dialogs pass through untranslated
  const newState = fakeElectron._handlers.get("ag-i18n:toggle-enabled")();
  assert.equal(newState, false);
  assert.equal(fakeElectron._getAppMenu().items[0].label, "File");
  assert.equal(tray._ctx.items[0].label, "2 agents running");
  assert.equal(tray._ctx.items[2].label, "Open Antigravity");
  assert.equal(tray._ctx.items[3].label, "Quit");
  fakeElectron.dialog.showMessageBoxSync(rawDialogOpts);
  assert.equal(fakeElectron._dialogCalls[3].title, "Confirm Quit");

  // P1-1: Menu.setApplicationMenu(Menu.buildFromTemplate([...])) flow MUST attach i18n submenu and keep English getApplicationMenu()
  fakeElectron._handlers.get("ag-i18n:toggle-enabled")(); // back ON
  const builtAppMenu = fakeElectron.Menu.buildFromTemplate([
    { label: "File", submenu: [{ label: "New Window", click: () => {} }] },
    { label: "View", submenu: [{ label: "Zoom In", click: () => {} }] },
  ]);
  fakeElectron.Menu.setApplicationMenu(builtAppMenu);
  assert.equal(fakeElectron.Menu.getApplicationMenu().items[0].label, "File");
  assert.equal(fakeElectron._getAppMenu().items[0].label, "檔案");
  assert.equal(fakeElectron._getAppMenu().items[1].label, "檢視");
  assert.equal(fakeElectron._getAppMenu().items[2].id, mainI18n.I18N_MENU_ID);

  // Toggle OFF again -> builtAppMenu flow reverts cleanly to English
  fakeElectron._handlers.get("ag-i18n:toggle-enabled")();
  assert.equal(fakeElectron._getAppMenu().items[0].label, "File");
  assert.equal(fakeElectron._getAppMenu().items[1].label, "View");

  controller.stopWatching();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// ---------- 2. Fake DOM tests for preloadI18n.js ----------
function makeNode(nodeType, tagOrVal, attrs = {}, children = []) {
  if (nodeType === 3) {
    return { nodeType: 3, nodeValue: tagOrVal, parentNode: null, parentElement: null };
  }
  const el = {
    nodeType: 1,
    tagName: tagOrVal.toUpperCase(),
    attributes: { ...attrs },
    className: attrs.class || "",
    childNodes: [],
    parentNode: null,
    parentElement: null,
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k);
    },
    getAttribute(k) {
      return this.hasAttribute(k) ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
  };
  for (const ch of children) {
    ch.parentNode = el;
    ch.parentElement = el;
    el.childNodes.push(ch);
  }
  return el;
}

{
  const reported = [];
  const btnText = makeNode(3, "  New Conversation  ");
  const dynamicText = makeNode(3, "3 files changed");
  const codeText = makeNode(3, "Settings");
  const preText = makeNode(3, "Scheduled Tasks");
  const monacoText = makeNode(3, "Permission Grants");
  const proseText = makeNode(3, "New Conversation");
  const pathText = makeNode(3, "C:\\Users\\demo\\Settings");
  const unknownUiText = makeNode(3, "Experimental Quantum Canvas");

  const searchInput = makeNode(1, "INPUT", { placeholder: "Search conversations...", "aria-label": "Search" });
  const textareaDefault = makeNode(3, "Settings");
  const promptTextarea = makeNode(1, "TEXTAREA", { placeholder: "Ask anything..." }, [textareaDefault]);
  const monacoInput = makeNode(1, "INPUT", { placeholder: "Search" });
  const btn = makeNode(1, "BUTTON", { title: "Save changes" }, [btnText]);
  const statusSpan = makeNode(1, "SPAN", {}, [dynamicText]);
  const codeEl = makeNode(1, "CODE", {}, [codeText]);
  const preEl = makeNode(1, "PRE", {}, [preText]);
  const monacoEl = makeNode(1, "DIV", { class: "monaco-editor active" }, [monacoText, monacoInput]);
  const proseEl = makeNode(1, "DIV", { class: "markdown prose" }, [proseText]);
  const pathEl = makeNode(1, "SPAN", {}, [pathText]);
  const unknownEl = makeNode(1, "BUTTON", {}, [unknownUiText]);

  const body = makeNode(1, "BODY", {}, [
    btn,
    statusSpan,
    searchInput,
    promptTextarea,
    codeEl,
    preEl,
    monacoEl,
    proseEl,
    pathEl,
    unknownEl,
  ]);

  const translator = preloadI18n.createDomTranslator(
    { body },
    {
      payload: { enabled: true, collectMissing: true, dict: zhDict },
      onReportMissing: (batch) => reported.push(...batch),
    }
  );

  translator.applyToDocument();

  // Exact + whitespace preservation + in-place node identity
  assert.equal(btn.childNodes[0], btnText);
  assert.equal(btnText.nodeValue, "  新對話  ");
  assert.equal(btn.getAttribute("title"), "儲存變更");

  // Dynamic pattern
  assert.equal(dynamicText.nodeValue, "已變更 3 個檔案");

  // Input/textarea placeholder & aria-label translated, while textarea text content is preserved
  assert.equal(searchInput.getAttribute("placeholder"), "搜尋對話...");
  assert.equal(searchInput.getAttribute("aria-label"), "搜尋");
  assert.equal(promptTextarea.getAttribute("placeholder"), "輸入任何問題或任務...");
  assert.equal(textareaDefault.nodeValue, "Settings");
  assert.equal(monacoInput.getAttribute("placeholder"), "Search");

  // Strict Skip Guards: code, pre, monaco-editor, prose, paths MUST remain untouched!
  assert.equal(codeText.nodeValue, "Settings");
  assert.equal(preText.nodeValue, "Scheduled Tasks");
  assert.equal(monacoText.nodeValue, "Permission Grants");
  assert.equal(proseText.nodeValue, "New Conversation");
  assert.equal(pathText.nodeValue, "C:\\Users\\demo\\Settings");

  // Missing collector catches only genuine untranslated UI text (not paths or skipped zones)
  translator.flushMissingNow();
  assert.equal(reported.length, 1);
  assert.equal(reported[0].text, "Experimental Quantum Canvas");

  // Toggle OFF -> restores exact original English text + attributes
  translator.setPayload({ enabled: false, collectMissing: false, dict: zhDict });
  translator.applyToDocument();
  assert.equal(btnText.nodeValue, "  New Conversation  ");
  assert.equal(btn.getAttribute("title"), "Save changes");
  assert.equal(dynamicText.nodeValue, "3 files changed");
  assert.equal(searchInput.getAttribute("placeholder"), "Search conversations...");
}

// ---------- 3. Screenshot exact regression assertions ----------
{
  const searchSettings = makeNode(1, "INPUT", { placeholder: "Search settings" });
  const composerTextarea = makeNode(1, "TEXTAREA", { placeholder: "Ask anything, @ to mention, / for actions" });
  const winMenu = makeNode(3, "Window");
  const layoutTitle = makeNode(3, "Interface Layout");
  const globalPermDesc = makeNode(3, "Configure global allowed and denied resource permissions.");
  const queuedTitle = makeNode(3, "Queued messages");
  const sendImmBtn = makeNode(3, "Send Immediately");
  const kbShortcuts = makeNode(3, "Keyboard shortcuts");
  const automationsNav = makeNode(3, "Automations");

  const body = makeNode(1, "BODY", {}, [
    searchSettings,
    composerTextarea,
    makeNode(1, "DIV", {}, [
      winMenu,
      layoutTitle,
      globalPermDesc,
      queuedTitle,
      sendImmBtn,
      kbShortcuts,
      automationsNav,
    ]),
  ]);

  const t = preloadI18n.createDomTranslator(
    { body },
    { payload: { enabled: true, collectMissing: false, dict: zhDict } }
  );
  t.applyToDocument();

  assert.equal(searchSettings.getAttribute("placeholder"), "搜尋設定");
  assert.equal(composerTextarea.getAttribute("placeholder"), "輸入任何問題，@ 提及項目，/ 呼叫指令");
  assert.equal(winMenu.nodeValue, "視窗");
  assert.equal(layoutTitle.nodeValue, "介面版面配置");
  assert.equal(globalPermDesc.nodeValue, "設定全域允許與拒絕的資源存取權限。");
  assert.equal(queuedTitle.nodeValue, "排隊訊息");
  assert.equal(sendImmBtn.nodeValue, "立即送出");
  assert.equal(kbShortcuts.nodeValue, "鍵盤快捷鍵");
  assert.equal(automationsNav.nodeValue, "自動化");
}

// ---------- 4. v2.0 3-Stage Matcher, Surgical data-testid, File/Bubble Protection, Greetings & Timeline ----------
{
  const reported = [];
  const unicodeEllipsis = makeNode(3, "Loading older messages\u2026");
  const trailingColon = makeNode(3, "Scope:");
  const caseFoldText = makeNode(3, "keyboard shortcuts");
  const acronymText = makeNode(3, "ok"); // 2-char acronym MUST NOT case-fold
  const keybindingsBtnText = makeNode(3, "Open Keyboard Shortcuts");
  const keybindingsBtn = makeNode(1, "BUTTON", { "data-testid": "open-vscode-keybindings-btn" }, [keybindingsBtnText]);
  const queuedCardText = makeNode(3, "Queued messages");
  const queuedCard = makeNode(1, "DIV", { "data-testid": "queued-messages-card" }, [queuedCardText]);
  const agentBubbleText = makeNode(3, "New Conversation");
  const agentBubble = makeNode(1, "DIV", { "data-testid": "agent-message-bubble" }, [agentBubbleText]);
  const userBubbleText = makeNode(3, "Settings");
  const userBubble = makeNode(1, "DIV", { "data-testid": "user-message-bubble" }, [userBubbleText]);

  const breadcrumbFolder = makeNode(3, "Settings");
  const breadcrumbBtn = makeNode(1, "BUTTON", {}, [breadcrumbFolder]);
  const breadcrumbsNav = makeNode(1, "NAV", { "aria-label": "File path breadcrumbs" }, [breadcrumbBtn]);

  const dataUriText = makeNode(3, "Settings");
  const dataUriItem = makeNode(1, "DIV", { "data-uri": "file:///a/Settings", title: "Settings" }, [dataUriText]);

  const batFileText = makeNode(3, "apply.bat");
  const shortcutText = makeNode(3, "Ctrl+Enter");
  const greetingText = makeNode(3, "Good to see you, Alex. What's next?");
  const workedText = makeNode(3, "Worked for 3m");
  const stepsText = makeNode(3, "5/5 steps");
  const toolsText = makeNode(3, "3 tools enabled");
  const modelSelectBtn = makeNode(1, "BUTTON", {
    "aria-label": "Select model, current: Gemini 4 Neon High",
  });
  const convLink = makeNode(1, "A", { "aria-label": "My Custom Conversation Title" });
  const genuineNewUi = makeNode(3, "Brand New Telemetry Setting");

  const body = makeNode(1, "BODY", {}, [
    makeNode(1, "DIV", {}, [
      unicodeEllipsis,
      trailingColon,
      caseFoldText,
      acronymText,
      batFileText,
      shortcutText,
      greetingText,
      workedText,
      stepsText,
      toolsText,
      genuineNewUi,
    ]),
    keybindingsBtn,
    queuedCard,
    agentBubble,
    userBubble,
    breadcrumbsNav,
    dataUriItem,
    modelSelectBtn,
    convLink,
  ]);

  const t = preloadI18n.createDomTranslator(
    { body },
    {
      payload: { enabled: true, collectMissing: true, dict: zhDict },
      onReportMissing: (batch) => reported.push(...batch),
    }
  );
  t.applyToDocument();
  t.flushMissingNow();

  // 3-stage matcher
  assert.equal(unicodeEllipsis.nodeValue, "正在載入較早的訊息...");
  assert.equal(trailingColon.nodeValue, "範圍：");
  assert.equal(caseFoldText.nodeValue, "鍵盤快捷鍵");
  assert.equal(acronymText.nodeValue, "ok");

  // Surgical data-testid unlock vs protection
  assert.equal(keybindingsBtnText.nodeValue, "開啟鍵盤快捷鍵設定");
  assert.equal(queuedCardText.nodeValue, "排隊訊息");
  assert.equal(agentBubbleText.nodeValue, "New Conversation");
  assert.equal(userBubbleText.nodeValue, "Settings");

  // File protection & breadcrumbs
  assert.equal(breadcrumbsNav.getAttribute("aria-label"), "檔案路徑導覽");
  assert.equal(breadcrumbFolder.nodeValue, "Settings");
  assert.equal(dataUriText.nodeValue, "Settings");
  assert.equal(dataUriItem.getAttribute("title"), "Settings");

  // Dynamic patterns
  assert.equal(greetingText.nodeValue, "很高興見到你，Alex。接下來要做什麼？");
  assert.equal(workedText.nodeValue, "執行耗時 3 分鐘");
  assert.equal(stepsText.nodeValue, "5/5 個步驟");
  assert.equal(toolsText.nodeValue, "已啟用 3 個工具");
  assert.equal(modelSelectBtn.getAttribute("aria-label"), "選擇 Model（目前：Gemini 4 Neon High）");

  // Collector denoising: apply.bat, Ctrl+Enter, A@aria-label, ok MUST NOT be reported; untranslated "ok" and genuineNewUi are collected
  assert.deepEqual(
    reported.map((x) => x.text),
    ["ok", "Brand New Telemetry Setting"]
  );
}

// ---------- 5. P0/P1/P2 Fail-First Remediation Tests (JS Regex, File Viewer/Explorer, Single-Word Case-Fold, Greedy Patterns, Custom Revert, OwnMutation) ----------
{
  // 5a. Every pattern in zh-TW.json MUST compile as valid JS RegExp
  for (const pat of zhDict.patterns) {
    assert.doesNotThrow(() => new RegExp(pat.regex), `Invalid JS RegExp: ${pat.regex}`);
  }

  // 5b. File Viewer body code tokens protected while File Viewer header translates
  const fvHeaderBtn = makeNode(1, "BUTTON", { "aria-label": "View Diff" });
  const fvHeader = makeNode(1, "DIV", { "aria-label": "File Viewer header" }, [fvHeaderBtn]);
  const fvCodeExit = makeNode(3, "Exit");
  const fvCodeSpan = makeNode(1, "SPAN", {}, [fvCodeExit]);
  const fileViewer = makeNode(1, "DIV", { "aria-label": "File Viewer" }, [fvHeader, fvCodeSpan]);

  // 5c. File Explorer folder rows protected while search input placeholder translates
  const feInput = makeNode(1, "INPUT", { placeholder: "Filter files..." });
  const feFolderLogs = makeNode(3, "Logs");
  const feFolderCode = makeNode(3, "Code");
  const fileExplorer = makeNode(1, "DIV", { "aria-label": "File Explorer" }, [
    feInput,
    makeNode(1, "DIV", {}, [feFolderLogs]),
    makeNode(1, "DIV", {}, [feFolderCode]),
  ]);

  // 5d. Single-word lowercase MUST NOT case-fold; multi-word lowercase DOES case-fold
  const singleLowerExit = makeNode(3, "exit");
  const singleLowerCode = makeNode(3, "code");
  const multiLower = makeNode(3, "keyboard shortcuts");

  // 5e. Model names untouched & uncollected, while Gemini/Claude settings UI strings DO translate
  const modelText = makeNode(3, "Gemini 4 Neon High");
  const claudeText = makeNode(3, "Claude Opus 5.5");
  const geminiApiKeyText = makeNode(3, "Gemini API Key");
  const claudeGptModelsText = makeNode(3, "Claude and GPT models");

  // 5f. Anti-greedy pattern checks
  const openResearch = makeNode(3, "Open Source Research");
  const closeWithoutSaving = makeNode(3, "Close without saving");
  const closeFile = makeNode(3, "Close apply.bat");
  const updatedPkg = makeNode(3, "Updated package.json");
  const updatedAgo = makeNode(3, "Updated 5 minutes ago");
  const runningCredits = makeNode(3, "Running out of credits");
  const readingMode = makeNode(3, "Reading mode");
  const addItems = makeNode(3, "Add top genuine missing items");

  // 5g. Custom revert to English + isOwnMutation check
  const revertableText = makeNode(3, "New Conversation");
  const revertableBtn = makeNode(1, "BUTTON", { title: "Save changes" }, [revertableText]);

  const body = makeNode(1, "BODY", {}, [
    fileViewer,
    fileExplorer,
    makeNode(1, "DIV", {}, [
      singleLowerExit,
      singleLowerCode,
      multiLower,
      modelText,
      claudeText,
      geminiApiKeyText,
      claudeGptModelsText,
      openResearch,
      closeWithoutSaving,
      closeFile,
      updatedPkg,
      updatedAgo,
      runningCredits,
      readingMode,
      addItems,
    ]),
    revertableBtn,
  ]);

  const reported = [];
  const t = preloadI18n.createDomTranslator(
    { body },
    {
      payload: { enabled: true, collectMissing: true, dict: zhDict },
      onReportMissing: (b) => reported.push(...b),
    }
  );
  t.applyToDocument();
  t.flushMissingNow();

  // Assert File Viewer / File Explorer
  assert.equal(fvHeaderBtn.getAttribute("aria-label"), "檢視 Diff");
  assert.equal(fvCodeExit.nodeValue, "Exit");
  assert.equal(feInput.getAttribute("placeholder"), "篩選檔案...");
  assert.equal(feFolderLogs.nodeValue, "Logs");
  assert.equal(feFolderCode.nodeValue, "Code");

  // Assert single-word vs multi-word case-fold
  assert.equal(singleLowerExit.nodeValue, "exit");
  assert.equal(singleLowerCode.nodeValue, "code");
  assert.equal(multiLower.nodeValue, "鍵盤快捷鍵");

  // Assert model names skipped & uncollected, while Gemini/Claude settings UI strings translate
  assert.equal(modelText.nodeValue, "Gemini 4 Neon High");
  assert.equal(claudeText.nodeValue, "Claude Opus 5.5");
  assert.equal(geminiApiKeyText.nodeValue, "Gemini API 金鑰");
  assert.equal(claudeGptModelsText.nodeValue, "Claude 與 GPT 模型");
  assert.ok(!reported.some((r) => r.text.includes("Gemini") || r.text.includes("Claude")));

  // Assert anti-greedy patterns
  assert.equal(openResearch.nodeValue, "Open Source Research");
  assert.equal(closeWithoutSaving.nodeValue, "Close without saving");
  assert.equal(closeFile.nodeValue, "關閉 apply.bat");
  assert.equal(updatedPkg.nodeValue, "Updated package.json");
  assert.equal(updatedAgo.nodeValue, "更新於 5 分鐘前");
  assert.equal(runningCredits.nodeValue, "Running out of credits");
  assert.equal(readingMode.nodeValue, "Reading mode");
  assert.equal(addItems.nodeValue, "Add top genuine missing items");

  // Assert isOwnMutation detects own translation vs fresh React change
  assert.equal(revertableText.nodeValue, "新對話");
  assert.equal(t.isOwnMutation({ type: "characterData", target: revertableText }), true);
  assert.equal(t.isOwnMutation({ type: "attributes", target: revertableBtn, attributeName: "title" }), true);
  revertableText.nodeValue = "Fresh React Update";
  assert.equal(t.isOwnMutation({ type: "characterData", target: revertableText }), false);

  // Restore revertableText -> test P2-2: custom override back to identical English reverts DOM!
  revertableText.nodeValue = "New Conversation";
  t.applyToDocument();
  assert.equal(revertableText.nodeValue, "新對話");
  const customRevertDict = {
    ...zhDict,
    exact: { ...zhDict.exact, "New Conversation": "New Conversation", "Save changes": "Save changes" },
  };
  t.setPayload({ enabled: true, collectMissing: false, dict: customRevertDict });
  t.applyToDocument();
  assert.equal(revertableText.nodeValue, "New Conversation");
  assert.equal(revertableBtn.getAttribute("title"), "Save changes");
}

console.log("ALL JS TESTS PASSED");
