> [!CAUTION]
> **RETIRED / ARCHIVED (2026-12-25)**
> Antigravity 官方中文介面已上線，本專案已正式退役並停止維護，僅保留歷史參考。既有使用者請先從系統匣完全關閉 Antigravity，再執行 `restore.bat` 即可還原原廠 `app.asar` 與系統捷徑；若同時使用視覺擴充，**[`antigravity-aurora-fx`](../antigravity-aurora-fx/README.md)** 現已改由獨立 `launcher.pyw` 接手並支援自動清除舊版 `zh-TW` 補丁。

# Antigravity 2.0 繁體中文化工具 (`antigravity-zh-tw`)

> **English Summary**: An unofficial, zero-dependency Traditional Chinese (`zh-TW`, Taiwan phrasing) localization toolkit and auto-repatching smart launcher for the **Antigravity 2.0 Desktop App** on Windows. Preserves core English developer terms (`MCP`, `Skill`, `Subagent`, `Terminal`, `Sandbox`, `Artifact`, etc.), supports dual-layer dictionary overrides (`zh-TW.json` + `custom.json`), live `fs.watch` hot-reload, React-safe DOM translation with strict code/file-tree guards, and one-click rollback.

---

> [!WARNING]
> **非官方社群專案免責聲明 / Unofficial Community Project Disclaimer**
> 本專案為獨立社群工具，與 Google 或 Antigravity 官方無任何隸屬或合作關係。工具僅對本機安裝目錄內的 `resources/app.asar` 進行最小化可逆補丁，**絕不修改** `language_server.exe`；套用前會自動建立原廠備份（`app.asar.orig.bak`）與捷徑備份，並可透過 `restore.bat` 一鍵還原。請自行評估使用風險。

---

## 核心特色（v2.2.0）

- **高覆蓋率繁中詞庫（台灣慣用語）**：內建 **2,200+ 筆精譯詞條、63 筆原生選單、75 條動態模板**，涵蓋選單列、系統匣、原生彈窗、側邊欄、設定頁、權限預設檔、Browser／Models 與外掛市集（對快取前端套件實質 UI 覆蓋率達 **95.7%**），同時保留 `MCP`、`Skill`、`Subagent`、`Git`、`Terminal`、`Sandbox`、`Artifact` 等核心英文工程術語。
- **雙層詞典與即時熱重載**：
  - [dict/zh-TW.json](dict/zh-TW.json)：主詞典。
  - [dict/custom.example.json](dict/custom.example.json)（複製為 `dict/custom.json`）：個人覆寫層，優先權高於主詞典，可自由調整個人偏好譯名而不衝突更新。
  - 內建 `fs.watch` 監看詞典目錄，存檔後 0.3 秒自動刷新介面與選單（JSON 語法錯誤時會保留既有詞典不閃退）。
- **React-safe 與 Sandbox-safe DOM 引擎**：
  - 原地更新 `Text.nodeValue` 與 `placeholder`/`title`/`aria-label`，不破壞 React 節點結構，也不會累積卸載節點的記憶體洩漏。
  - 實作**安全三段式匹配**（精準查表 → `…`/`...` 與尾端冒號正規化 → 僅限多詞片語的安全大小寫備援 → 動態模板）。
  - **嚴格防誤譯護欄**：跳過程式碼區塊、終端機、對話氣泡、`File Viewer`／`Background Task Output` 內文、`File Explorer` 與路徑麵包屑、檔名副檔名、鍵盤快捷鍵與 Model 名稱。
- **保留官方自動更新＋智慧啟動器**：
  - `install_shortcut.bat` 會自動掃描桌面（含子資料夾）、開始功能表與工作列中指向 `Antigravity.exe` 的捷徑，改為無黑窗 `launcher.pyw`。
  - 每次開啟 Antigravity 前自動檢查 `app.asar` 是否被官方更新覆寫或有新版引擎，未補則於 0.3 秒內秒補後啟動；支援透過 `restore.bat` 一鍵全數還原。

---

## 系統需求

- **作業系統**：Windows 10 / 11
- **目標軟體**：Antigravity 2.0 桌面 App（預設安裝於 `%LOCALAPPDATA%\Programs\antigravity`）
- **執行環境**：Python 3.10+（零外部 pip／npm 套件依賴；若要執行單元測試或 JS 語法預檢則可選裝 Node.js 18+）

---

## 快速安裝與使用

### 1. 取得專案
```powershell
git clone https://github.com/a0961234432-bot/antigravity-zh-tw.git
cd antigravity-zh-tw
```
（選用）若需個人設定或覆寫詞典，可複製範本（不複製亦可直接開箱運作）：
- `dict\config.example.json` → `dict\config.json`
- `dict\custom.example.json` → `dict\custom.json`

### 2. 套用中文化補丁
1. **完全結束 Antigravity**（右下角系統匣圖示右鍵 → `Quit`，確保 `app.asar` 未被鎖定）。
2. 雙擊執行 **`apply.bat`**（或執行 `python patcher.py --apply`）。
3. （強烈建議）雙擊執行 **`install_shortcut.bat`**，自動將桌面、開始功能表與工作列中的 Antigravity 捷徑綁定到智慧啟動器，日後官方自動更新後點擊原圖示就會自動重補並啟動。

### 3. 一鍵還原原廠英文
1. 完全結束 Antigravity。
2. 雙擊執行 **`restore.bat`**（可一併還原所有被綁定的原廠捷徑）。

---

## 日常操作與快捷鍵

- **`Ctrl + Alt + Shift + L`**：即時切換繁體中文／英文介面（無需重開程式，選單與系統匣同步還原）。
- **`Ctrl + Alt + Shift + R`**：手動立即重新載入 `zh-TW.json` 與 `custom.json`。
- **系統匣 / 上方選單「中文化 (zh-TW)」**：提供中英切換、**漏字自動採集模式**開關、重新載入詞典、開啟 `custom.json` 與開啟詞典資料夾。

---

## 詞典維護與覆蓋率工具

| 工具 / 腳本 | 用途說明 |
|---|---|
| `status.bat` | 檢查 `app.asar` 補丁版本、SHA-256 校驗、備份與捷徑狀態 |
| `dict_report.bat` | 執行 `python dict_tool.py --coverage`，查看詞典覆蓋率與高頻漏字 |
| `python dict_tool.py --clean-missing` | 清除 `missing.json` 中已覆蓋與噪音項目，匯出排序後的 `dict/todo.json` |
| `python dict_tool.py --merge dict/todo.json` | 將填好譯文的 `todo.json` 合併進主詞典（加 `--custom` 則合併進 `custom.json`） |
| `python extract_ui_strings.py --dump` | 官方改版後唯讀掃描本機 `app.asar`、`language_server.exe` 與快取 React 套件實字 |

歡迎貢獻更多翻譯！請參閱 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 開發測試

```powershell
python -m unittest discover -s tests -p "test_*.py" -v
node tests/test_preload_dom.mjs
```

## 授權條款

本專案採用 [Apache License 2.0](LICENSE) 授權。
