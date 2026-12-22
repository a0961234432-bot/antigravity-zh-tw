import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent.parent
if str(PROJECT_DIR) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR))

import asar_tool  # noqa: E402
import dict_tool  # noqa: E402
import patcher  # noqa: E402


def build_synthetic_asar(path: Path, files: dict[str, bytes], unpacked: list[str] | None = None) -> None:
    header: dict = {"files": {}}
    payload = bytearray()
    offset = 0

    def insert_node(rel: str, entry: dict) -> None:
        parts = rel.split("/")
        cur = header["files"]
        for p in parts[:-1]:
            cur = cur.setdefault(p, {"files": {}})["files"]
        cur[parts[-1]] = entry

    for rel, content in files.items():
        insert_node(rel, {"size": len(content), "offset": str(offset)})
        payload.extend(content)
        offset += len(content)

    for rel in unpacked or []:
        insert_node(rel, {"size": 123, "unpacked": True})

    raw_json = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad = (4 - (len(raw_json) % 4)) % 4
    inner = 4 + len(raw_json) + pad
    pickle_sz = 4 + inner
    prefix = struct.pack("<IIII", 4, pickle_sz, inner, len(raw_json))
    path.write_bytes(prefix + raw_json + (b"\x00" * pad) + bytes(payload))


class TestAsarAndPatcher(unittest.TestCase):
    def test_synthetic_asar_roundtrip_and_unpacked_preserved(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "test.asar"
            dst = Path(td) / "out.asar"
            orig_files = {
                "package.json": b'{"name":"demo","version":"1.0.0"}',
                "dist/main.js": b'"use strict";\nconsole.log("ok");\n',
                "dist/bin.dat": bytes(range(256)),
            }
            build_synthetic_asar(src, orig_files, unpacked=["node_modules/native/mod.node"])

            self.assertEqual(asar_tool.read_asar_file(src, "package.json"), orig_files["package.json"])
            self.assertEqual(asar_tool.read_asar_file(src, "dist/bin.dat"), orig_files["dist/bin.dat"])

            asar_tool.patch_asar_files(
                src,
                dst,
                {
                    "dist/main.js": '"use strict";\nconsole.log("patched-繁中");\n'.encode("utf-8"),
                    "dist/i18n/extra.txt": "測試內容".encode("utf-8"),
                },
            )
            self.assertEqual(asar_tool.read_asar_file(dst, "package.json"), orig_files["package.json"])
            self.assertEqual(asar_tool.read_asar_file(dst, "dist/bin.dat"), orig_files["dist/bin.dat"])
            self.assertEqual(
                asar_tool.read_asar_file(dst, "dist/i18n/extra.txt").decode("utf-8"),
                "測試內容",
            )
            hdr, _ = asar_tool.read_asar_header(dst)
            self.assertTrue(hdr["files"]["node_modules"]["files"]["native"]["files"]["mod.node"]["unpacked"])

    def test_corrupt_asar_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            bad = Path(td) / "bad.asar"
            bad.write_bytes(b"not-an-asar")
            with self.assertRaises(ValueError):
                asar_tool.read_asar_header(bad)

    def test_dict_schema_and_regex_valid(self) -> None:
        required_files = ["zh-TW.json", "custom.example.json"]
        if (PROJECT_DIR / "dict" / "custom.json").exists():
            required_files.append("custom.json")
        for fname in required_files:
            dict_path = PROJECT_DIR / "dict" / fname
            self.assertTrue(dict_path.exists(), f"Missing {fname}")
            data = json.loads(dict_path.read_text(encoding="utf-8"))
            self.assertIsInstance(data.get("menu"), dict)
            self.assertIsInstance(data.get("exact"), dict)
            self.assertIsInstance(data.get("patterns"), list)
            if fname == "zh-TW.json":
                self.assertEqual(data["meta"]["version"], "2.2.0")
                self.assertGreater(len(data["exact"]), 2000)
            for k, v in data["exact"].items():
                self.assertTrue(k.strip(), "Empty exact key")
                self.assertTrue(v.strip(), f"Empty exact value for {k}")
            for pat in data["patterns"]:
                re.compile(pat["regex"])

        cfg_example = PROJECT_DIR / "dict" / "config.example.json"
        self.assertTrue(cfg_example.exists())
        cfg_data = json.loads(cfg_example.read_text(encoding="utf-8"))
        self.assertFalse(os.path.isabs(cfg_data["dictPath"]))
        self.assertFalse(os.path.isabs(cfg_data["customDictPath"]))

    def test_dict_tool_clean_and_merge_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            base_p = td_p / "zh-TW.json"
            custom_p = td_p / "custom.json"
            missing_p = td_p / "missing.json"
            todo_p = td_p / "todo.json"

            shutil.copy2(PROJECT_DIR / "dict" / "zh-TW.json", base_p)
            shutil.copy2(PROJECT_DIR / "dict" / "custom.example.json", custom_p)
            missing_p.write_text(
                json.dumps(
                    {
                        "items": {
                            "New Conversation": {"count": 5, "context": "BUTTON"},
                            "apply.bat": {"count": 4, "context": "DIV"},
                            "Ctrl+Enter": {"count": 3, "context": "BUTTON"},
                            "Translating Antigravity To Chinese": {"count": 3, "context": "A@aria-label"},
                            "antigravity-zh-tw/dict": {"count": 2, "context": "SPAN"},
                            "Loading older messages…": {"count": 2, "context": "SPAN"},
                            "Brand New Feature Panel": {"count": 7, "context": "SPAN"},
                            "Rare Button Label": {"count": 1, "context": "BUTTON"},
                        }
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )

            res_clean = dict_tool.clean_missing(base_p, custom_p, missing_p, todo_p)
            self.assertEqual(res_clean["removedCovered"], 2)  # New Conversation + Loading older messages…
            self.assertEqual(res_clean["removedNoise"], 4)  # apply.bat, Ctrl+Enter, A@aria-label, rel path
            self.assertEqual(res_clean["remaining"], 2)

            todo_obj = json.loads(todo_p.read_text(encoding="utf-8"))
            self.assertEqual(list(todo_obj["todo"].keys()), ["Brand New Feature Panel", "Rare Button Label"])

            # Fill one and merge into custom.json
            todo_obj["todo"]["Brand New Feature Panel"] = "全新功能面板"
            todo_p.write_text(json.dumps(todo_obj, ensure_ascii=False, indent=2), encoding="utf-8")
            res_merge = dict_tool.merge_todo(todo_p, base_p, custom_p, missing_p, into_custom=True)
            self.assertEqual(res_merge["mergedCount"], 1)
            self.assertEqual(res_merge["removedFromMissing"], 1)

            custom_after = json.loads(custom_p.read_text(encoding="utf-8"))
            self.assertEqual(custom_after["exact"]["Brand New Feature Panel"], "全新功能面板")
            missing_after = json.loads(missing_p.read_text(encoding="utf-8"))
            self.assertNotIn("Brand New Feature Panel", missing_after["items"])
            self.assertIn("Rare Button Label", missing_after["items"])

    def test_is_patch_up_to_date_detects_stale_version_and_runtime_hash(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "fake.asar"
            build_synthetic_asar(
                p,
                {
                    "package.json": b'{"version":"2.38.0"}',
                    "dist/i18n/zh-tw-marker.json": json.dumps(
                        {"tool": "antigravity-zh-tw", "version": "1.0.0", "runtimeSha256": "deadbeef"}
                    ).encode("utf-8"),
                },
            )
            self.assertTrue(patcher.is_patched(p))
            self.assertFalse(patcher.is_patch_up_to_date(p))

            # Same PATCH_VERSION but mismatched runtimeSha256 MUST still be treated as outdated
            build_synthetic_asar(
                p,
                {
                    "package.json": b'{"version":"2.38.0"}',
                    "dist/i18n/zh-tw-marker.json": json.dumps(
                        {"tool": "antigravity-zh-tw", "version": patcher.PATCH_VERSION, "runtimeSha256": "deadbeef"}
                    ).encode("utf-8"),
                },
            )
            self.assertFalse(patcher.is_patch_up_to_date(p))

    def test_asar_symlink_entry_does_not_crash_repack(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "sym.asar"
            dst = Path(td) / "sym_out.asar"
            build_synthetic_asar(src, {"dist/main.js": b'"use strict";\n'})
            hdr, base = asar_tool.read_asar_header(src)
            hdr["files"]["dist"]["files"]["link_entry"] = {"link": "main.js"}
            raw_json = json.dumps(hdr, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            pad = (4 - (len(raw_json) % 4)) % 4
            inner = 4 + len(raw_json) + pad
            import struct as _st
            src_payload = src.read_bytes()[base:]
            src.write_bytes(_st.pack("<IIII", 4, 4 + inner, inner, len(raw_json)) + raw_json + (b"\x00" * pad) + src_payload)

            asar_tool.patch_asar_files(src, dst, {"dist/main.js": b'"use strict";\nconsole.log(1);\n'})
            out_hdr, _ = asar_tool.read_asar_header(dst)
            self.assertEqual(out_hdr["files"]["dist"]["files"]["link_entry"]["link"], "main.js")

    def test_real_app_asar_copy_lifecycle(self) -> None:
        real_asar = patcher.DEFAULT_TARGET
        real_bak = Path(str(real_asar) + ".orig.bak")
        source_asar = real_bak if (real_bak.exists() and patcher.is_patched(real_asar)) else real_asar
        if not source_asar.exists():
            self.skipTest("Installed Antigravity app.asar not found")

        with tempfile.TemporaryDirectory(prefix="ag_asar_test_") as td:
            copy_asar = Path(td) / "app.asar"
            shutil.copy2(source_asar, copy_asar)
            orig_sha = asar_tool.sha256_file(copy_asar)

            # Apply #1
            res1 = patcher.apply_patch(copy_asar)
            self.assertEqual(res1["status"], "patched")
            self.assertTrue(patcher.is_patched(copy_asar))
            self.assertTrue((Path(str(copy_asar) + ".orig.bak")).exists())

            # Verify node --check on extracted files from patched ASAR
            node = shutil.which("node")
            self.assertIsNotNone(node)
            for rel in ("dist/main.js", "dist/i18n/mainI18n.js", "dist/preload.js"):
                content = asar_tool.read_asar_file(copy_asar, rel)
                js_tmp = Path(td) / Path(rel).name
                js_tmp.write_bytes(content)
                chk = subprocess.run([node, "--check", str(js_tmp)], capture_output=True, text=True)
                self.assertEqual(chk.returncode, 0, f"node --check failed on {rel}: {chk.stderr}")

            # Verify preload does NOT overwrite module.exports unconditionally or require('fs')
            preload_txt = asar_tool.read_asar_file(copy_asar, "dist/preload.js").decode("utf-8")
            self.assertEqual(preload_txt.count(patcher.PRELOAD_BEGIN), 1)
            self.assertNotIn('require("fs")', preload_txt)
            self.assertNotIn("require('fs')", preload_txt)

            # Apply #2 -> idempotent
            res2 = patcher.apply_patch(copy_asar)
            self.assertEqual(res2["status"], "already_patched")
            main_txt = asar_tool.read_asar_file(copy_asar, "dist/main.js").decode("utf-8")
            self.assertEqual(main_txt.count(patcher.MAIN_BEGIN), 1)

            # Restore -> byte-for-byte identical SHA-256
            res3 = patcher.restore_patch(copy_asar)
            self.assertEqual(res3["status"], "restored")
            self.assertEqual(asar_tool.sha256_file(copy_asar), orig_sha)
            self.assertFalse(patcher.is_patched(copy_asar))

    def test_shortcut_target_filter_ignores_ide(self) -> None:
        launcher = patcher.PROJECT_DIR / "launcher.pyw"
        self.assertTrue(patcher._is_target_antigravity_shortcut({"TargetPath": str(patcher.ANTIGRAVITY_EXE), "Arguments": ""}, launcher))
        self.assertTrue(patcher._is_target_antigravity_shortcut({"TargetPath": "pythonw.exe", "Arguments": f'"{launcher}"'}, launcher))
        self.assertFalse(patcher._is_target_antigravity_shortcut({"TargetPath": r"C:\Apps\Antigravity IDE\Antigravity IDE.exe", "Arguments": ""}, launcher))

    def test_zh_tw_dict_no_duplicates_and_term_guards(self) -> None:
        dict_path = PROJECT_DIR / "dict" / "zh-TW.json"
        raw_bytes = dict_path.read_bytes()
        self.assertFalse(raw_bytes.startswith(b"\xef\xbb\xbf"), "zh-TW.json must be UTF-8 without BOM")

        duplicates: list[str] = []

        def reject_dup_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
            out: dict[str, object] = {}
            for k, v in pairs:
                if k in out:
                    duplicates.append(k)
                out[k] = v
            return out

        data = json.loads(raw_bytes.decode("utf-8"), object_pairs_hook=reject_dup_pairs)
        self.assertEqual(duplicates, [], f"Duplicate JSON keys found: {duplicates}")

        exact = data["exact"]
        js_fragment_re = re.compile(r"(?:\)\)\s*return\b|;\s*return\b|^return\s+|createElement\(|\$\{|__EXTERNAL_LINK_SCHEME__|;\s*var\s+)")
        model_key_re = re.compile(r"^(?:Gemini\s+\d|Gemini\s+Flash\s+Next|Claude\s+(?:Opus|Sonnet|Haiku|\d)|GPT-\d)", re.I)
        for k in exact:
            self.assertIsNone(js_fragment_re.search(k), f"Code/placeholder fragment leaked into exact: {k}")
            self.assertIsNone(model_key_re.match(k), f"Model name leaked into exact: {k}")

        # Verify preserved engineering terms & newly added AGY 2.0 UI strings
        self.assertEqual(exact["MCP Tools"], "MCP 工具")
        self.assertEqual(exact["Open Diff"], "開啟 Diff")
        self.assertEqual(exact["Open URL"], "開啟 URL")
        self.assertEqual(exact["Open extracted DOM in editor"], "在編輯器中開啟擷取的 DOM")
        self.assertEqual(exact["Use enterprise SSO"], "使用企業 SSO")
        self.assertEqual(exact["WIF Config"], "WIF 設定")
        self.assertEqual(exact["Extension (VS Code)"], "擴充功能（VS Code）")
        self.assertEqual(exact["Google3 projects are being deprecated. Select a CitC workspace instead."], "Google3 專案即將淘汰，請改為選擇 CitC Workspace。")
        self.assertEqual(exact["You can close this tab and return to your IDE."], "您可以關閉此分頁並返回 IDE。")
        self.assertEqual(exact["Artifact Viewer"], "Artifact 檢視器")
        self.assertEqual(exact["Subagent Conversation"], "Subagent 對話")

        matcher = dict_tool.load_merged_matcher(dict_path)
        for sample in (
            "12m ago",
            "Load older messages, showing 50 of 95",
            "No more older messages, showing 15 of 15",
            "Branch, current: master",
            "Plugin: modern-web-guidance-plugin",
            "Zoom 100%, reset to fit",
        ):
            self.assertTrue(dict_tool.is_covered(sample, matcher), f"Pattern should cover {sample!r}")


if __name__ == "__main__":
    unittest.main()
