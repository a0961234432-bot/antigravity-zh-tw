# 貢獻指南 / Contributing Guide

歡迎協助擴充或潤飾 **Antigravity 2.0 繁體中文化**詞典與防誤譯護欄！

## 詞典規範
1. 一律使用**繁體中文（台灣慣用語）**。
2. 保留核心英文工程術語：`MCP`、`Skill`、`Subagent`、`Git`、`Terminal`、`Sandbox`、`Artifact`、`Workspace`、`Worktree`、`API`、`URL`、`SSH`、`WSL`、`IDE`、`Diff`、`Cron`、`OAuth`、`Token`、`JSON`。
3. 切勿翻譯模型名稱、產品／品牌名稱、鍵盤按鍵帽（如 `Enter`、`Ctrl+Enter`）或程式語言關鍵字。
4. 撰寫 `patterns` 正則時必須精確錨定語境，避免使用無邊界的 `(.+)` 誤吞一般英文句子或使用者標題。

## 補齊漏字流程
1. 在 Antigravity 中啟用選單「**中文化 (zh-TW) → 漏字自動採集模式**」，操作尚未中文化的介面後關閉採集。
2. 執行整理腳本去除已覆蓋項目與檔名／對話標題噪音：
   ```powershell
   python dict_tool.py --clean-missing
   ```
3. 打開產生的 `dict/todo.json`，填入繁體中文譯文（留空者會自動略過）。
4. 合併回主詞典：
   ```powershell
   python dict_tool.py --merge dict/todo.json
   ```
5. 驗證測試是否全部通過：
   ```powershell
   python -m unittest discover -s tests -p "test_*.py" -v
   node tests/test_preload_dom.mjs
   ```
6. 確認沒有提交任何 `.gitignore` 排除的個人檔案（如 `dict/missing.json`、`dict/todo.json`、`dict/config.json`、`dict/custom.json`、`state.json`、`shortcut_backup.json`）後送出 Pull Request。
