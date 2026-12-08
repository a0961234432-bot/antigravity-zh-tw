/* ANTIGRAVITY_ZH_TW_BEGIN */
(function (root) {
  "use strict";

  var SKIP_TAGS = {
    SCRIPT: 1,
    STYLE: 1,
    NOSCRIPT: 1,
    PRE: 1,
    CODE: 1,
    KBD: 1,
    SAMP: 1,
    VAR: 1,
    TEXTAREA: 1,
    INPUT: 1,
    SVG: 1,
    CANVAS: 1,
    MATH: 1,
    IFRAME: 1,
    WEBVIEW: 1
  };

  var SKIP_TESTIDS = {
    "agent-message-bubble": 1,
    "user-message": 1,
    "user-message-bubble": 1,
    "user-message-content": 1,
    "teammate-message-bubble": 1,
    "code-gutter": 1,
    "code-gutter-diff": 1,
    "vcs-commit-message": 1,
    "user-message-document-chip": 1,
    "session-message-quote-block": 1
  };

  var SKIP_CLASS_RE = /\b(monaco-editor|cm-editor|cm-content|view-lines|xterm|hljs|shiki|prism|syntax-highlighter|markdown|prose|code-block|code-viewer|diff-line|terminal)\b/i;
  var TRANSLATABLE_ATTRS = ["placeholder", "title", "aria-label"];

  var FILENAME_EXT_RE = /^[\w.\-]+\.(py|pyw|js|mjs|cjs|ts|tsx|jsx|json|bat|cmd|ps1|md|log|txt|bak|html|css|scss|yml|yaml|exe|lnk|pdf|png|jpg|jpeg|svg|zip|gz|asar|go|rs|java|cpp|c|h|sh|xml|toml|ini|env)$/i;
  var SHORTCUT_RE = /^(?:Ctrl|Alt|Shift|Cmd|Meta|Esc|Enter|Tab|Space)(?:\+[A-Za-z0-9,./;\[\]\\`\-=]+)*$/i;
  var REL_PATH_RE = /^[A-Za-z0-9_.\-]+\/[A-Za-z0-9_.\-/]+$/;
  var MODEL_NAME_RE = /^(?:Gemini\s+\d|Gemini\s+Flash\s+Next|Claude\s+(?:Opus|Sonnet|Haiku|\d)|GPT-\d|o[134](?:-|\b)|Llama[-\s]?\d|DeepSeek[-\s]|Qwen[-\s]?\d)/i;

  function compilePatterns(patterns) {
    if (!Array.isArray(patterns)) return [];
    var out = [];
    for (var i = 0; i < patterns.length; i++) {
      var p = patterns[i];
      if (!p || typeof p.regex !== "string" || typeof p.replace !== "string") continue;
      try {
        out.push({ re: new RegExp(p.regex), replace: p.replace });
      } catch (_e) {
        // Skip invalid pattern.
      }
    }
    return out;
  }

  function isSafeCaseFoldKey(key) {
    if (typeof key !== "string" || key.length < 4) return false;
    // Only multi-word phrases may case-fold; single tokens require exact casing.
    if (!/\s/.test(key)) return false;
    if (key === key.toUpperCase() && /[A-Z]/.test(key)) return false;
    return true;
  }

  function normalizeEllipsis(str) {
    return str.replace(/\u2026/g, "...");
  }

  function looksNonUiText(trimmed) {
    if (!trimmed || trimmed.length > 200) return true;
    if (trimmed.indexOf("\n") !== -1) return true;
    if (MODEL_NAME_RE.test(trimmed)) return true;
    if (/^(https?:\/\/|file:\/\/|mailto:)/i.test(trimmed)) return true;
    if (/^[A-Za-z]:\\/.test(trimmed) || /^(\/|\.\/|\.\.\/|~\/)/.test(trimmed)) return true;
    if (REL_PATH_RE.test(trimmed)) return true;
    if (FILENAME_EXT_RE.test(trimmed)) return true;
    if (SHORTCUT_RE.test(trimmed)) return true;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return true;
    if (/^[\d\s.,:%+\-/*=<>()[\]{}|\\!?@#&~`'"]+$/.test(trimmed)) return true;
    return false;
  }

  function looksLikeMissingUiCandidate(trimmed) {
    if (!trimmed || trimmed.length < 2 || trimmed.length > 80) return false;
    if (looksNonUiText(trimmed)) return false;
    if (!/[A-Za-z]{2,}/.test(trimmed)) return false;
    if (/[\u4e00-\u9fff]/.test(trimmed)) return false;
    if (/[{};]/.test(trimmed)) return false;
    if (/^["'`].*["'`]$/.test(trimmed)) return false;
    if (/^--[a-z0-9-]+$/i.test(trimmed)) return false;
    if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(trimmed)) return false;
    if (/^[0-9a-f]{8,}$/i.test(trimmed)) return false;
    return true;
  }

  function hasAttr(el, name) {
    if (!el) return false;
    if (typeof el.hasAttribute === "function") return el.hasAttribute(name);
    if (el.attributes && typeof el.attributes === "object") {
      return Object.prototype.hasOwnProperty.call(el.attributes, name);
    }
    return false;
  }

  function getAttr(el, name) {
    if (!el) return null;
    if (typeof el.getAttribute === "function") return el.getAttribute(name);
    if (el.attributes && Object.prototype.hasOwnProperty.call(el.attributes, name)) {
      return el.attributes[name];
    }
    return null;
  }

  function setAttr(el, name, val) {
    if (!el) return;
    if (typeof el.setAttribute === "function") {
      el.setAttribute(name, val);
    } else if (el.attributes) {
      el.attributes[name] = val;
    }
  }

  function shouldSkipElement(el, allowInputAttrs) {
    var startTag = el ? (el.tagName || el.nodeName || "").toUpperCase() : "";
    var cur = el;
    var isSelf = true;
    var insideProtectedHeader = false;

    while (cur) {
      var tag = (cur.tagName || cur.nodeName || "").toUpperCase();
      if (SKIP_TAGS[tag]) {
        if (!(isSelf && allowInputAttrs && (tag === "INPUT" || tag === "TEXTAREA"))) {
          return true;
        }
      }
      if (hasAttr(cur, "data-i18n-skip")) return true;
      if (hasAttr(cur, "data-uri")) return true;

      var role = (getAttr(cur, "role") || "").toLowerCase();
      if (role === "code" || role === "treeitem") return true;

      var ce = getAttr(cur, "contenteditable");
      if (ce === "" || ce === "true") return true;

      var testId = getAttr(cur, "data-testid") || "";
      if (testId && SKIP_TESTIDS[testId]) return true;

      var aria = getAttr(cur, "aria-label") || "";
      if (
        aria === "File Viewer header" ||
        aria === "檔案檢視器標頭" ||
        aria === "Background Task Output header" ||
        aria === "背景任務輸出標頭"
      ) {
        insideProtectedHeader = true;
      }

      if (!isSelf) {
        if (aria === "File path breadcrumbs" || aria === "檔案路徑導覽") {
          return true;
        }
        if (
          !insideProtectedHeader &&
          (aria === "File Viewer" ||
            aria === "檔案檢視器" ||
            aria === "Background Task Output" ||
            aria === "背景任務輸出")
        ) {
          return true;
        }
        if (aria === "File Explorer" || aria === "檔案總管") {
          if (!(allowInputAttrs && (startTag === "INPUT" || startTag === "TEXTAREA"))) {
            return true;
          }
        }
      }

      var cls = typeof cur.className === "string" ? cur.className : (getAttr(cur, "class") || "");
      if (cls && SKIP_CLASS_RE.test(cls)) return true;

      isSelf = false;
      cur = cur.parentElement || cur.parentNode;
      if (cur && cur.nodeType === 9) break;
    }
    return false;
  }

  function createDomTranslator(doc, options) {
    var opts = options || {};
    var state = {
      enabled: true,
      collectMissing: false,
      menu: {},
      exact: {},
      exactLower: {},
      patterns: []
    };

    var textMap = new WeakMap();
    var attrMap = new WeakMap();
    var missingBuffer = [];
    var missingSeen = new Set();
    var flushTimer = null;
    var onReportMissing = typeof opts.onReportMissing === "function" ? opts.onReportMissing : null;

    function rebuildIndexes() {
      var lower = Object.create(null);
      // exact wins over menu, matching lookupExact
      var sources = [state.exact, state.menu];
      for (var s = 0; s < sources.length; s++) {
        var src = sources[s];
        if (!src) continue;
        for (var k in src) {
          if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
          if (!isSafeCaseFoldKey(k)) continue;
          var val = src[k];
          if (typeof val !== "string" || !val) continue;
          var lk = normalizeEllipsis(k).toLowerCase();
          if (!lower[lk]) {
            lower[lk] = val;
          }
        }
      }
      state.exactLower = lower;
    }

    function setPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      if (typeof payload.enabled === "boolean") state.enabled = payload.enabled;
      if (typeof payload.collectMissing === "boolean") state.collectMissing = payload.collectMissing;
      if (payload.dict && typeof payload.dict === "object") {
        state.menu = payload.dict.menu && typeof payload.dict.menu === "object" ? payload.dict.menu : {};
        state.exact = payload.dict.exact && typeof payload.dict.exact === "object" ? payload.dict.exact : {};
        state.patterns = compilePatterns(payload.dict.patterns);
        rebuildIndexes();
      }
    }

    if (opts.payload) {
      setPayload(opts.payload);
    }

    function enqueueMissing(text, context) {
      if (!state.collectMissing || !onReportMissing) return;
      if (context === "A@aria-label") return;
      if (!looksLikeMissingUiCandidate(text)) return;
      if (missingSeen.has(text)) return;
      missingSeen.add(text);
      missingBuffer.push({ text: text, context: context || "" });
      if (!flushTimer) {
        flushTimer = setTimeout(function () {
          flushTimer = null;
          if (missingBuffer.length > 0) {
            var batch = missingBuffer.splice(0, missingBuffer.length);
            try {
              onReportMissing(batch);
            } catch (_e) {
              // Ignore IPC failures.
            }
          }
        }, typeof opts.flushMs === "number" ? opts.flushMs : 2000);
        if (flushTimer && typeof flushTimer.unref === "function") {
          flushTimer.unref();
        }
      }
    }

    function lookupExact(key) {
      if (Object.prototype.hasOwnProperty.call(state.exact, key)) {
        return state.exact[key];
      }
      if (Object.prototype.hasOwnProperty.call(state.menu, key)) {
        return state.menu[key];
      }
      return null;
    }

    function translateRaw(raw, context) {
      if (typeof raw !== "string" || !raw) return null;
      var trimmed = raw.trim();
      if (!trimmed || looksNonUiText(trimmed)) return null;

      // Stage 1: Exact lookup
      var hit = lookupExact(trimmed);

      // Stage 2: Ellipsis & trailing colon normalization
      var normDots = normalizeEllipsis(trimmed);
      if (typeof hit !== "string" && normDots !== trimmed) {
        hit = lookupExact(normDots);
      }
      if (typeof hit !== "string" && trimmed.length > 2 && trimmed.charAt(trimmed.length - 1) === ":") {
        var stem = trimmed.slice(0, -1).trim();
        var stemHit = lookupExact(stem) || lookupExact(normalizeEllipsis(stem));
        if (typeof stemHit === "string" && stemHit.length > 0) {
          hit = stemHit + "：";
        }
      }

      // Stage 3: Safe multi-word case-insensitive fallback
      if (typeof hit !== "string" && isSafeCaseFoldKey(trimmed)) {
        var lk = normDots.toLowerCase();
        if (state.exactLower[lk]) {
          hit = state.exactLower[lk];
        } else if (trimmed.length > 2 && trimmed.charAt(trimmed.length - 1) === ":") {
          var stemLow = normalizeEllipsis(trimmed.slice(0, -1).trim()).toLowerCase();
          if (isSafeCaseFoldKey(stemLow) && state.exactLower[stemLow]) {
            hit = state.exactLower[stemLow] + "：";
          }
        }
      }

      // Stage 4: Dynamic regex patterns
      if (typeof hit !== "string") {
        for (var i = 0; i < state.patterns.length; i++) {
          var p = state.patterns[i];
          if (p.re.test(trimmed)) {
            hit = trimmed.replace(p.re, p.replace);
            break;
          }
          if (normDots !== trimmed && p.re.test(normDots)) {
            hit = normDots.replace(p.re, p.replace);
            break;
          }
        }
      }

      if (typeof hit === "string" && hit.length > 0) {
        var leading = raw.slice(0, raw.length - raw.trimStart().length);
        var trailing = raw.slice(raw.trimEnd().length);
        return leading + hit + trailing;
      }

      enqueueMissing(trimmed, context);
      return null;
    }

    function processTextNode(node) {
      if (!node || node.nodeType !== 3) return;
      var parent = node.parentElement || node.parentNode;
      if (parent && shouldSkipElement(parent, false)) return;

      var currentVal = node.nodeValue;
      var rec = textMap.get(node);

      if (!state.enabled) {
        if (rec && currentVal === rec.translated) {
          node.nodeValue = rec.orig;
        }
        return;
      }

      var orig = currentVal;
      if (rec && (currentVal === rec.translated || currentVal === rec.orig)) {
        orig = rec.orig;
      }

      var ctx = parent ? ((parent.tagName || "") + (getAttr(parent, "role") ? "[role=" + getAttr(parent, "role") + "]" : "")) : "";
      var nextVal = translateRaw(orig, ctx);
      if (nextVal && nextVal !== orig) {
        textMap.set(node, { orig: orig, translated: nextVal });
        if (currentVal !== nextVal) {
          node.nodeValue = nextVal;
        }
      } else if (rec && currentVal === rec.translated && (!nextVal || nextVal === orig)) {
        node.nodeValue = rec.orig;
        textMap.delete(node);
      }
    }

    function processElementAttrs(el) {
      if (!el || el.nodeType !== 1 || shouldSkipElement(el, true)) return;
      var recMap = attrMap.get(el) || {};
      var changed = false;

      for (var i = 0; i < TRANSLATABLE_ATTRS.length; i++) {
        var attr = TRANSLATABLE_ATTRS[i];
        if (!hasAttr(el, attr)) continue;
        var currentVal = getAttr(el, attr);
        if (typeof currentVal !== "string" || !currentVal) continue;
        var rec = recMap[attr];

        if (!state.enabled) {
          if (rec && currentVal === rec.translated) {
            setAttr(el, attr, rec.orig);
          }
          continue;
        }

        var orig = rec && currentVal === rec.translated ? rec.orig : currentVal;
        var nextVal = translateRaw(orig, (el.tagName || "") + "@" + attr);
        if (nextVal && nextVal !== orig) {
          recMap[attr] = { orig: orig, translated: nextVal };
          changed = true;
          if (currentVal !== nextVal) {
            setAttr(el, attr, nextVal);
          }
        } else if (rec && currentVal === rec.translated && (!nextVal || nextVal === orig)) {
          setAttr(el, attr, rec.orig);
          delete recMap[attr];
          changed = true;
        }
      }

      if (changed) {
        attrMap.set(el, recMap);
      }
    }

    function walkSubtree(rootNode) {
      if (!rootNode) return;
      if (rootNode.nodeType === 3) {
        processTextNode(rootNode);
        return;
      }
      if (rootNode.nodeType === 1) {
        processElementAttrs(rootNode);
        if (shouldSkipElement(rootNode, false)) return;
      }
      var children = rootNode.childNodes;
      if (!children) return;
      for (var i = 0; i < children.length; i++) {
        walkSubtree(children[i]);
      }
    }

    function restoreSubtree(rootNode) {
      if (!rootNode) return;
      if (rootNode.nodeType === 3) {
        var tRec = textMap.get(rootNode);
        if (tRec && rootNode.nodeValue === tRec.translated) {
          rootNode.nodeValue = tRec.orig;
        }
        return;
      }
      if (rootNode.nodeType === 1) {
        var recMap = attrMap.get(rootNode);
        if (recMap) {
          for (var attr in recMap) {
            if (!Object.prototype.hasOwnProperty.call(recMap, attr)) continue;
            var aRec = recMap[attr];
            if (getAttr(rootNode, attr) === aRec.translated) {
              setAttr(rootNode, attr, aRec.orig);
            }
          }
        }
      }
      var children = rootNode.childNodes;
      if (!children) return;
      for (var i = 0; i < children.length; i++) {
        restoreSubtree(children[i]);
      }
    }

    function restoreAll() {
      var target = doc && (doc.body || doc.documentElement || doc);
      if (target) {
        restoreSubtree(target);
      }
    }

    function applyToDocument() {
      if (!state.enabled) {
        restoreAll();
        return;
      }
      var target = doc && (doc.body || doc.documentElement || doc);
      if (target) {
        walkSubtree(target);
      }
    }

    function isOwnMutation(mutation) {
      if (!mutation) return false;
      if (mutation.type === "characterData") {
        var tRec = textMap.get(mutation.target);
        return Boolean(tRec && mutation.target.nodeValue === tRec.translated);
      }
      if (mutation.type === "attributes" && mutation.attributeName) {
        var recMap = attrMap.get(mutation.target);
        var aRec = recMap && recMap[mutation.attributeName];
        return Boolean(aRec && getAttr(mutation.target, mutation.attributeName) === aRec.translated);
      }
      return false;
    }

    function flushMissingNow() {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (missingBuffer.length > 0 && onReportMissing) {
        var batch = missingBuffer.splice(0, missingBuffer.length);
        onReportMissing(batch);
      }
    }

    return {
      get state() {
        return state;
      },
      setPayload: setPayload,
      shouldSkipElement: shouldSkipElement,
      isOwnMutation: isOwnMutation,
      processTextNode: processTextNode,
      processElementAttrs: processElementAttrs,
      walkSubtree: walkSubtree,
      applyToDocument: applyToDocument,
      restoreAll: restoreAll,
      flushMissingNow: flushMissingNow
    };
  }

  // Export for Node.js tests when running under CommonJS (not in browser/Electron preload)
  if (typeof window === "undefined" && typeof module !== "undefined" && module.exports) {
    module.exports = {
      createDomTranslator: createDomTranslator,
      shouldSkipElement: shouldSkipElement,
      looksLikeMissingUiCandidate: looksLikeMissingUiCandidate,
      isSafeCaseFoldKey: isSafeCaseFoldKey
    };
  }

  // Browser / Electron Sandboxed Preload bootstrap
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    var electronApi = null;
    try {
      electronApi = require("electron");
    } catch (_e) {
      electronApi = null;
    }
    var ipc = electronApi && electronApi.ipcRenderer;
    if (!ipc) return;

    var translator = createDomTranslator(document, {
      onReportMissing: function (batch) {
        void ipc.invoke("ag-i18n:report-missing", batch).catch(function () {});
      }
    });

    var pendingNodes = new Set();
    var rafScheduled = false;

    function scheduleFlush() {
      if (rafScheduled) return;
      rafScheduled = true;
      var run = function () {
        rafScheduled = false;
        if (!translator.state.enabled) {
          pendingNodes.clear();
          return;
        }
        var batch = Array.from(pendingNodes);
        pendingNodes.clear();
        for (var i = 0; i < batch.length; i++) {
          translator.walkSubtree(batch[i]);
        }
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(run);
      } else {
        setTimeout(run, 16);
      }
    }

    var observer = null;
    function startObserver() {
      if (observer || typeof MutationObserver !== "function") return;
      var target = document.documentElement || document.body;
      if (!target) return;
      observer = new MutationObserver(function (mutations) {
        if (!translator.state.enabled) return;
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (translator.isOwnMutation(m)) continue;
          if (m.type === "characterData") {
            pendingNodes.add(m.target);
          } else if (m.type === "attributes") {
            pendingNodes.add(m.target);
          } else if (m.type === "childList" && m.addedNodes) {
            for (var j = 0; j < m.addedNodes.length; j++) {
              pendingNodes.add(m.addedNodes[j]);
            }
          }
        }
        if (pendingNodes.size > 0) {
          scheduleFlush();
        }
      });
      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: TRANSLATABLE_ATTRS
      });
    }

    function initFromMain() {
      ipc
        .invoke("ag-i18n:get-payload")
        .then(function (payload) {
          translator.setPayload(payload);
          translator.applyToDocument();
          startObserver();
        })
        .catch(function () {});
    }

    ipc.on("ag-i18n:state-changed", function (_event, payload) {
      translator.setPayload(payload);
      translator.applyToDocument();
    });

    window.addEventListener("keydown", function (ev) {
      if (ev.ctrlKey && ev.altKey && ev.shiftKey && (ev.key === "L" || ev.key === "l")) {
        ev.preventDefault();
        void ipc.invoke("ag-i18n:toggle-enabled").catch(function () {});
      } else if (ev.ctrlKey && ev.altKey && ev.shiftKey && (ev.key === "R" || ev.key === "r")) {
        ev.preventDefault();
        void ipc.invoke("ag-i18n:reload-dict").catch(function () {});
      }
    });

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () {
        initFromMain();
      });
    } else {
      initFromMain();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
/* ANTIGRAVITY_ZH_TW_END */
