"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_CONFIG_PATH = "__ANTIGRAVITY_I18N_CONFIG_PATH__";
const I18N_MENU_ID = "ag-i18n-menu";

function resolveConfigPath() {
  if (process.env.ANTIGRAVITY_I18N_CONFIG) {
    return process.env.ANTIGRAVITY_I18N_CONFIG;
  }
  if (DEFAULT_CONFIG_PATH && !DEFAULT_CONFIG_PATH.startsWith("__ANTIGRAVITY_")) {
    return DEFAULT_CONFIG_PATH;
  }
  return path.resolve(__dirname, "..", "..", "dict", "config.json");
}

function safeReadJson(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return fallback;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function readJsonStrict(filePath, allowMissing = false) {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return allowMissing ? { ok: true, data: {} } : { ok: false, data: null };
    }
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      return { ok: false, data: null };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, data: null };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, data: null };
  }
}

function safeWriteJson(filePath, data) {
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

function compilePatterns(rawPatterns) {
  if (!Array.isArray(rawPatterns)) {
    return [];
  }
  const out = [];
  for (const entry of rawPatterns) {
    if (!entry || typeof entry.regex !== "string" || typeof entry.replace !== "string") {
      continue;
    }
    try {
      out.push({
        re: new RegExp(entry.regex),
        replace: entry.replace,
      });
    } catch {
      // Ignore malformed pattern entries.
    }
  }
  return out;
}

function normalizeDict(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  return {
    meta: d.meta && typeof d.meta === "object" ? d.meta : {},
    menu: d.menu && typeof d.menu === "object" ? d.menu : {},
    exact: d.exact && typeof d.exact === "object" ? d.exact : {},
    patterns: Array.isArray(d.patterns) ? d.patterns : [],
    _compiledPatterns: compilePatterns(d.patterns),
  };
}

function mergeDicts(baseRaw, customRaw) {
  const base = normalizeDict(baseRaw);
  const custom = normalizeDict(customRaw);
  const mergedPatterns = [...custom.patterns, ...base.patterns];
  return {
    meta: { ...base.meta, customVersion: custom.meta.version || null },
    menu: { ...base.menu, ...custom.menu },
    exact: { ...base.exact, ...custom.exact },
    patterns: mergedPatterns,
    _compiledPatterns: compilePatterns(mergedPatterns),
  };
}

function lookupDictExact(key, dict, useMenuFirst) {
  if (useMenuFirst) {
    if (dict.menu && Object.prototype.hasOwnProperty.call(dict.menu, key)) return dict.menu[key];
    if (dict.exact && Object.prototype.hasOwnProperty.call(dict.exact, key)) return dict.exact[key];
  } else {
    if (dict.exact && Object.prototype.hasOwnProperty.call(dict.exact, key)) return dict.exact[key];
    if (dict.menu && Object.prototype.hasOwnProperty.call(dict.menu, key)) return dict.menu[key];
  }
  return null;
}

function translateLabel(text, dict, useMenuFirst = true) {
  if (typeof text !== "string" || !text) {
    return text;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return text;
  }
  const leading = text.slice(0, text.length - text.trimStart().length);
  const trailing = text.slice(text.trimEnd().length);
  const normDots = trimmed.replace(/\u2026/g, "...");

  let hit = lookupDictExact(trimmed, dict, useMenuFirst);
  if (typeof hit !== "string" && normDots !== trimmed) {
    hit = lookupDictExact(normDots, dict, useMenuFirst);
  }
  if (typeof hit !== "string" && trimmed.length > 2 && trimmed.endsWith(":")) {
    const stem = trimmed.slice(0, -1).trim();
    const stemHit =
      lookupDictExact(stem, dict, useMenuFirst) ||
      lookupDictExact(stem.replace(/\u2026/g, "..."), dict, useMenuFirst);
    if (typeof stemHit === "string" && stemHit.length > 0) {
      hit = `${stemHit}：`;
    }
  }

  if (typeof hit !== "string" && Array.isArray(dict._compiledPatterns)) {
    for (const pat of dict._compiledPatterns) {
      if (pat.re.test(trimmed)) {
        hit = trimmed.replace(pat.re, pat.replace);
        break;
      }
      if (normDots !== trimmed && pat.re.test(normDots)) {
        hit = normDots.replace(pat.re, pat.replace);
        break;
      }
    }
  }

  if (typeof hit === "string" && hit.length > 0) {
    return `${leading}${hit}${trailing}`;
  }
  return text;
}

function translateDialogOptions(options, controller) {
  if (!options || typeof options !== "object" || !controller.config.enabled) {
    return options;
  }
  const cloned = { ...options };
  for (const key of ["title", "message", "detail", "checkboxLabel"]) {
    if (typeof cloned[key] === "string") {
      cloned[key] = controller.translateMenuLabel(cloned[key]);
    }
  }
  if (Array.isArray(cloned.buttons)) {
    cloned.buttons = cloned.buttons.map((b) =>
      typeof b === "string" ? controller.translateMenuLabel(b) : b
    );
  }
  return cloned;
}

function resolvePathRelativeTo(baseDir, maybeRel) {
  if (typeof maybeRel !== "string" || !maybeRel) {
    return maybeRel;
  }
  return path.isAbsolute(maybeRel) ? maybeRel : path.resolve(baseDir, maybeRel);
}

function createI18nController(options = {}) {
  const configPath = options.configPath || resolveConfigPath();
  const dictDir = path.dirname(configPath);
  let config = {
    enabled: true,
    collectMissing: false,
    dictPath: path.join(dictDir, "zh-TW.json"),
    customDictPath: path.join(dictDir, "custom.json"),
    missingPath: path.join(dictDir, "missing.json"),
  };
  let dict = normalizeDict({});
  let hasLoadedOnce = false;
  let missingCache = null;
  let missingFlushTimer = null;
  let watchers = [];
  let watchDebounceTimer = null;

  function loadAll() {
    const loadedCfg = safeReadJson(configPath, {});
    if (loadedCfg && typeof loadedCfg === "object") {
      if (typeof loadedCfg.enabled === "boolean") config.enabled = loadedCfg.enabled;
      if (typeof loadedCfg.collectMissing === "boolean") config.collectMissing = loadedCfg.collectMissing;
      if (typeof loadedCfg.dictPath === "string" && loadedCfg.dictPath) {
        config.dictPath = resolvePathRelativeTo(dictDir, loadedCfg.dictPath);
      }
      if (typeof loadedCfg.customDictPath === "string" && loadedCfg.customDictPath) {
        config.customDictPath = resolvePathRelativeTo(dictDir, loadedCfg.customDictPath);
      } else {
        config.customDictPath = path.join(path.dirname(config.dictPath), "custom.json");
      }
      if (typeof loadedCfg.missingPath === "string" && loadedCfg.missingPath) {
        config.missingPath = resolvePathRelativeTo(dictDir, loadedCfg.missingPath);
      }
    }

    const baseRes = readJsonStrict(config.dictPath, !hasLoadedOnce);
    const customRes = readJsonStrict(config.customDictPath, true);
    if (!baseRes.ok || !customRes.ok) {
      return false;
    }
    dict = mergeDicts(baseRes.data, customRes.data);
    hasLoadedOnce = true;
    return true;
  }

  function saveConfig() {
    safeWriteJson(configPath, config);
  }

  function getPayload() {
    return {
      enabled: config.enabled,
      collectMissing: config.collectMissing,
      dict: {
        meta: dict.meta,
        menu: dict.menu,
        exact: dict.exact,
        patterns: dict.patterns,
      },
    };
  }

  function reportMissing(items) {
    if (!config.collectMissing || !Array.isArray(items) || items.length === 0) {
      return 0;
    }
    if (!missingCache) {
      const loaded = safeReadJson(config.missingPath, { items: {} });
      missingCache = loaded && typeof loaded.items === "object" ? loaded : { items: {} };
    }
    let added = 0;
    const now = new Date().toISOString();
    for (const item of items) {
      const text = typeof item === "string" ? item : item && item.text;
      if (typeof text !== "string") continue;
      const key = text.trim();
      if (!key || key.length > 160) continue;
      if (
        Object.prototype.hasOwnProperty.call(dict.exact, key) ||
        Object.prototype.hasOwnProperty.call(dict.menu, key)
      ) {
        continue;
      }
      if (!missingCache.items[key]) {
        missingCache.items[key] = {
          count: 1,
          context: (item && item.context) || "",
          firstSeen: now,
          lastSeen: now,
        };
        added++;
      } else {
        missingCache.items[key].count += 1;
        missingCache.items[key].lastSeen = now;
      }
    }
    if (added > 0 && !missingFlushTimer) {
      missingFlushTimer = setTimeout(() => {
        missingFlushTimer = null;
        if (missingCache) {
          safeWriteJson(config.missingPath, missingCache);
        }
      }, 1500);
      if (typeof missingFlushTimer.unref === "function") {
        missingFlushTimer.unref();
      }
    }
    return added;
  }

  function stopWatching() {
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Ignore close errors.
      }
    }
    watchers = [];
  }

  function startWatching(onReload) {
    stopWatching();
    const watchTargets = new Set([path.dirname(config.dictPath)]);
    if (config.customDictPath) {
      watchTargets.add(path.dirname(config.customDictPath));
    }
    const baseName = path.basename(config.dictPath).toLowerCase();
    const customName = path.basename(config.customDictPath || "custom.json").toLowerCase();

    for (const dir of watchTargets) {
      if (!fs.existsSync(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
          if (filename) {
            const lower = String(filename).toLowerCase();
            if (lower !== baseName && lower !== customName) {
              return;
            }
          }
          if (watchDebounceTimer) {
            clearTimeout(watchDebounceTimer);
          }
          watchDebounceTimer = setTimeout(() => {
            watchDebounceTimer = null;
            if (loadAll() && typeof onReload === "function") {
              onReload();
            }
          }, typeof options.watchDebounceMs === "number" ? options.watchDebounceMs : 300);
          if (typeof watchDebounceTimer.unref === "function") {
            watchDebounceTimer.unref();
          }
        });
        if (typeof w.unref === "function") {
          w.unref();
        }
        watchers.push(w);
      } catch {
        // Ignore watch errors on unsupported filesystems.
      }
    }
  }

  loadAll();

  return {
    get config() {
      return config;
    },
    get dict() {
      return dict;
    },
    loadAll,
    saveConfig,
    getPayload,
    reportMissing,
    startWatching,
    stopWatching,
    setEnabled(val) {
      config.enabled = Boolean(val);
      saveConfig();
      return config.enabled;
    },
    toggleEnabled() {
      return this.setEnabled(!config.enabled);
    },
    setCollectMissing(val) {
      config.collectMissing = Boolean(val);
      saveConfig();
      return config.collectMissing;
    },
    toggleCollectMissing() {
      return this.setCollectMissing(!config.collectMissing);
    },
    translateMenuLabel(label) {
      return config.enabled ? translateLabel(label, dict, true) : label;
    },
  };
}

function buildI18nSubmenuTemplate(controller, handlers) {
  return {
    id: I18N_MENU_ID,
    label: controller.config.enabled ? "中文化 (zh-TW)" : "Localization (zh-TW)",
    submenu: [
      {
        id: "ag-i18n-toggle-enabled",
        label: "啟用繁體中文介面 (Ctrl+Alt+Shift+L)",
        type: "checkbox",
        checked: Boolean(controller.config.enabled),
        click: () => handlers.onToggleEnabled(),
      },
      {
        id: "ag-i18n-toggle-collect",
        label: "漏字自動採集模式",
        type: "checkbox",
        checked: Boolean(controller.config.collectMissing),
        click: () => handlers.onToggleCollect(),
      },
      { type: "separator" },
      {
        id: "ag-i18n-reload-dict",
        label: "重新載入詞典 (Ctrl+Alt+Shift+R)",
        click: () => handlers.onReloadDict(),
      },
      {
        id: "ag-i18n-open-custom-dict",
        label: "開啟個人覆寫詞典 (custom.json)",
        click: () => handlers.onOpenCustomDict(),
      },
      {
        id: "ag-i18n-open-dict-dir",
        label: "開啟詞典資料夾",
        click: () => handlers.onOpenDictDir(),
      },
    ],
  };
}

function resolveRawField(item, fieldName, translatedFieldName, origLabelsMap) {
  const current = item[fieldName];
  if (typeof current !== "string") {
    return undefined;
  }
  if (!origLabelsMap) {
    return current;
  }
  const rec = origLabelsMap.get(item);
  if (!rec || typeof rec[fieldName] !== "string") {
    return current;
  }
  // If caller mutated item[fieldName] to a new value (e.g. updateTrayAgentCount), accept the new value as raw.
  if (current === rec[fieldName] || current === rec[translatedFieldName]) {
    return rec[fieldName];
  }
  return current;
}

function cloneMenuTemplateWithMeta(items, translateFn, extraRootItem = null, origLabelsMap = null) {
  if (!Array.isArray(items)) {
    return { template: [], metaList: [] };
  }
  const template = [];
  const metaList = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (item.id === I18N_MENU_ID) continue;

    if (item.type === "separator") {
      template.push({ type: "separator" });
      metaList.push(null);
      continue;
    }

    const rawLabel = resolveRawField(item, "label", "translatedLabel", origLabelsMap);
    const rawSublabel = resolveRawField(item, "sublabel", "translatedSublabel", origLabelsMap);
    const rawToolTip = resolveRawField(item, "toolTip", "translatedToolTip", origLabelsMap);

    const nextLabel = typeof rawLabel === "string" ? translateFn(rawLabel) : undefined;
    const nextSublabel = typeof rawSublabel === "string" ? translateFn(rawSublabel) : undefined;
    const nextToolTip = typeof rawToolTip === "string" ? translateFn(rawToolTip) : undefined;

    if (origLabelsMap) {
      origLabelsMap.set(item, {
        label: rawLabel,
        translatedLabel: nextLabel,
        sublabel: rawSublabel,
        translatedSublabel: nextSublabel,
        toolTip: rawToolTip,
        translatedToolTip: nextToolTip,
      });
    }

    const cloned = {};
    if (item.id !== undefined) cloned.id = item.id;
    if (item.type !== undefined) cloned.type = item.type;
    if (item.role !== undefined && item.role !== null) cloned.role = item.role;
    if (typeof nextLabel === "string") cloned.label = nextLabel;
    if (typeof nextSublabel === "string") cloned.sublabel = nextSublabel;
    if (typeof nextToolTip === "string") cloned.toolTip = nextToolTip;
    if (item.accelerator !== undefined && item.accelerator !== null) {
      cloned.accelerator = item.accelerator;
    }
    if (item.acceleratorWorksWhenHidden !== undefined) {
      cloned.acceleratorWorksWhenHidden = item.acceleratorWorksWhenHidden;
    }
    if (item.enabled !== undefined) cloned.enabled = item.enabled;
    if (item.visible !== undefined) cloned.visible = item.visible;
    if (item.checked !== undefined) cloned.checked = item.checked;
    if (item.registerAccelerator !== undefined) {
      cloned.registerAccelerator = item.registerAccelerator;
    }
    if (item.icon !== undefined && item.icon !== null) {
      cloned.icon = item.icon;
    }

    let childMeta = [];
    if (item.submenu) {
      const subItems = Array.isArray(item.submenu)
        ? item.submenu
        : Array.isArray(item.submenu.items)
        ? item.submenu.items
        : [];
      const subRes = cloneMenuTemplateWithMeta(subItems, translateFn, null, origLabelsMap);
      cloned.submenu = subRes.template;
      childMeta = subRes.metaList;
    } else if (typeof item.click === "function" && !item.role) {
      cloned.click = item.click;
    }

    template.push(cloned);
    metaList.push({
      label: rawLabel,
      translatedLabel: nextLabel,
      sublabel: rawSublabel,
      translatedSublabel: nextSublabel,
      toolTip: rawToolTip,
      translatedToolTip: nextToolTip,
      submenuMeta: childMeta,
    });
  }

  if (extraRootItem) {
    template.push(extraRootItem);
    metaList.push(null);
  }

  return { template, metaList };
}

function attachMetaToBuiltMenu(menuItems, metaList, origLabelsMap) {
  if (!Array.isArray(menuItems) || !Array.isArray(metaList) || !origLabelsMap) {
    return;
  }
  const len = Math.min(menuItems.length, metaList.length);
  for (let i = 0; i < len; i++) {
    const builtItem = menuItems[i];
    const meta = metaList[i];
    if (!builtItem || !meta) continue;
    origLabelsMap.set(builtItem, {
      label: meta.label,
      translatedLabel: meta.translatedLabel,
      sublabel: meta.sublabel,
      translatedSublabel: meta.translatedSublabel,
      toolTip: meta.toolTip,
      translatedToolTip: meta.translatedToolTip,
    });
    if (builtItem.submenu && Array.isArray(builtItem.submenu.items) && Array.isArray(meta.submenuMeta)) {
      attachMetaToBuiltMenu(builtItem.submenu.items, meta.submenuMeta, origLabelsMap);
    }
  }
}

function cloneMenuTemplate(items, controller, extraRootItem = null, origLabelsMap = null) {
  return cloneMenuTemplateWithMeta(
    items,
    (lbl) => controller.translateMenuLabel(lbl),
    extraRootItem,
    origLabelsMap
  ).template;
}

function isTrayTemplate(items) {
  if (!Array.isArray(items)) return false;
  return items.some(
    (it) =>
      it &&
      (it.id === "running-agents" ||
        it.label === "Quit" ||
        it.label === "結束" ||
        (typeof it.label === "string" && it.label.startsWith("Open ")))
  );
}

let initialized = false;

function initMainI18n(electronArg, initOptions = {}) {
  if (initialized && !initOptions.forceReinit) return null;
  initialized = true;

  let electron = electronArg;
  if (!electron) {
    try {
      electron = require("electron");
    } catch {
      return null;
    }
  }

  const controller = createI18nController(initOptions);
  const origBuildFromTemplate = electron.Menu.buildFromTemplate.bind(electron.Menu);
  const origSetApplicationMenu = electron.Menu.setApplicationMenu.bind(electron.Menu);
  const origGetApplicationMenu = electron.Menu.getApplicationMenu.bind(electron.Menu);

  const builtByI18n = new WeakSet();
  const appliedAppMenus = new WeakSet();
  const origLabelsMap = new WeakMap();
  const trayMenuMap = new WeakMap();
  const activeTrays = new Set();
  let lastOriginalAppMenu = null;
  let lastTrayTemplateSource = null;

  function broadcastState() {
    const payload = controller.getPayload();
    const sentWebContents = new Set();
    const sendOnce = (wc) => {
      if (!wc || wc.isDestroyed() || sentWebContents.has(wc)) {
        return;
      }
      sentWebContents.add(wc);
      wc.send("ag-i18n:state-changed", payload);
    };

    try {
      if (electron.BrowserWindow && typeof electron.BrowserWindow.getAllWindows === "function") {
        for (const win of electron.BrowserWindow.getAllWindows()) {
          if (win && !win.isDestroyed()) {
            sendOnce(win.webContents);
          }
        }
      }
      if (electron.webContents && typeof electron.webContents.getAllWebContents === "function") {
        for (const wc of electron.webContents.getAllWebContents()) {
          sendOnce(wc);
        }
      }
    } catch {
      // Ignore broadcast errors during teardown.
    }
  }

  function refreshAllMenus() {
    if (lastOriginalAppMenu) {
      applyTranslatedAppMenu(lastOriginalAppMenu);
    }
    for (const tray of activeTrays) {
      try {
        if (tray && typeof tray.isDestroyed === "function" && tray.isDestroyed()) {
          activeTrays.delete(tray);
          continue;
        }
        const curMenu = trayMenuMap.get(tray);
        if (curMenu) {
          const rebuilt = buildTranslatedMenu(curMenu.items, true);
          trayMenuMap.set(tray, rebuilt);
          tray.__origSetContextMenu(rebuilt);
        } else if (lastTrayTemplateSource) {
          const rebuilt = buildTranslatedMenu(lastTrayTemplateSource, true);
          tray.__origSetContextMenu(rebuilt);
        }
      } catch {
        // Ignore destroyed trays.
      }
    }
  }

  const menuHandlers = {
    onToggleEnabled() {
      controller.toggleEnabled();
      broadcastState();
      refreshAllMenus();
    },
    onToggleCollect() {
      controller.toggleCollectMissing();
      broadcastState();
      refreshAllMenus();
    },
    onReloadDict() {
      controller.loadAll();
      broadcastState();
      refreshAllMenus();
    },
    onOpenCustomDict() {
      try {
        if (controller.config.customDictPath) {
          void electron.shell.openPath(controller.config.customDictPath);
        }
      } catch {
        // Ignore shell errors.
      }
    },
    onOpenDictDir() {
      try {
        const dir = path.dirname(controller.config.dictPath || resolveConfigPath());
        void electron.shell.openPath(dir);
      } catch {
        // Ignore shell errors.
      }
    },
  };

  function buildTranslatedMenu(items, appendI18n) {
    const i18nSubmenu = appendI18n ? buildI18nSubmenuTemplate(controller, menuHandlers) : null;
    const { template, metaList } = cloneMenuTemplateWithMeta(
      items,
      (lbl) => controller.translateMenuLabel(lbl),
      i18nSubmenu,
      origLabelsMap
    );
    const built = origBuildFromTemplate(template);
    attachMetaToBuiltMenu(built && built.items, metaList, origLabelsMap);
    builtByI18n.add(built);
    return built;
  }

  function buildUntranslatedMenuFromItems(items) {
    const { template, metaList } = cloneMenuTemplateWithMeta(
      items,
      (lbl) => lbl,
      null,
      origLabelsMap
    );
    const built = origBuildFromTemplate(template);
    attachMetaToBuiltMenu(built && built.items, metaList, origLabelsMap);
    return built;
  }

  function applyTranslatedAppMenu(origMenu) {
    if (!origMenu) {
      return origSetApplicationMenu(origMenu);
    }
    const built = buildTranslatedMenu(origMenu.items || [], true);
    appliedAppMenus.add(built);
    return origSetApplicationMenu(built);
  }

  electron.Menu.buildFromTemplate = function patchedBuildFromTemplate(template) {
    try {
      const isTray = isTrayTemplate(template);
      if (isTray) {
        lastTrayTemplateSource = template;
      }
      return buildTranslatedMenu(template, isTray);
    } catch {
      return origBuildFromTemplate(template);
    }
  };

  electron.Menu.setApplicationMenu = function patchedSetApplicationMenu(menu) {
    try {
      if (!menu) {
        lastOriginalAppMenu = null;
        return origSetApplicationMenu(menu);
      }
      if (appliedAppMenus.has(menu)) {
        return origSetApplicationMenu(menu);
      }
      lastOriginalAppMenu = builtByI18n.has(menu)
        ? buildUntranslatedMenuFromItems(menu.items || [])
        : menu;
      return applyTranslatedAppMenu(lastOriginalAppMenu);
    } catch {
      return origSetApplicationMenu(menu);
    }
  };

  electron.Menu.getApplicationMenu = function patchedGetApplicationMenu() {
    if (lastOriginalAppMenu) {
      return lastOriginalAppMenu;
    }
    return origGetApplicationMenu();
  };

  if (electron.Tray && electron.Tray.prototype && electron.Tray.prototype.setContextMenu) {
    const origSetContextMenu = electron.Tray.prototype.setContextMenu;
    electron.Tray.prototype.setContextMenu = function patchedSetContextMenu(menu) {
      try {
        if (!this.__origSetContextMenu) {
          this.__origSetContextMenu = origSetContextMenu.bind(this);
        }
        activeTrays.add(this);
        if (menu && menu.items) {
          const rebuilt = buildTranslatedMenu(menu.items, true);
          trayMenuMap.set(this, rebuilt);
          return origSetContextMenu.call(this, rebuilt);
        }
      } catch {
        // Fallback to original menu.
      }
      return origSetContextMenu.call(this, menu);
    };
  }

  if (electron.dialog) {
    if (typeof electron.dialog.showMessageBox === "function") {
      const origShowMessageBox = electron.dialog.showMessageBox.bind(electron.dialog);
      electron.dialog.showMessageBox = function patchedShowMessageBox(arg1, arg2) {
        try {
          if (arg2 !== undefined) {
            return origShowMessageBox(arg1, translateDialogOptions(arg2, controller));
          }
          return origShowMessageBox(translateDialogOptions(arg1, controller));
        } catch {
          return arg2 !== undefined ? origShowMessageBox(arg1, arg2) : origShowMessageBox(arg1);
        }
      };
    }
    if (typeof electron.dialog.showMessageBoxSync === "function") {
      const origShowMessageBoxSync = electron.dialog.showMessageBoxSync.bind(electron.dialog);
      electron.dialog.showMessageBoxSync = function patchedShowMessageBoxSync(arg1, arg2) {
        try {
          if (arg2 !== undefined) {
            return origShowMessageBoxSync(arg1, translateDialogOptions(arg2, controller));
          }
          return origShowMessageBoxSync(translateDialogOptions(arg1, controller));
        } catch {
          return arg2 !== undefined ? origShowMessageBoxSync(arg1, arg2) : origShowMessageBoxSync(arg1);
        }
      };
    }
  }

  if (electron.ipcMain && typeof electron.ipcMain.handle === "function") {
    try {
      electron.ipcMain.handle("ag-i18n:get-payload", () => controller.getPayload());
      electron.ipcMain.handle("ag-i18n:toggle-enabled", () => {
        const enabled = controller.toggleEnabled();
        broadcastState();
        refreshAllMenus();
        return enabled;
      });
      electron.ipcMain.handle("ag-i18n:reload-dict", () => {
        const ok = controller.loadAll();
        broadcastState();
        refreshAllMenus();
        return {
          ok,
          exactCount: Object.keys(controller.dict.exact || {}).length,
          patternCount: (controller.dict.patterns || []).length,
        };
      });
      electron.ipcMain.handle("ag-i18n:report-missing", (_event, items) => {
        return controller.reportMissing(items);
      });
    } catch {
      // Ignore if handler already registered.
    }
  }

  if (initOptions.watch !== false) {
    controller.startWatching(() => {
      broadcastState();
      refreshAllMenus();
    });
  }

  return controller;
}

module.exports = {
  I18N_MENU_ID,
  translateLabel,
  translateDialogOptions,
  normalizeDict,
  mergeDicts,
  createI18nController,
  cloneMenuTemplate,
  buildI18nSubmenuTemplate,
  initMainI18n,
};
