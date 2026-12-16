package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// toolboxZip 做一份最小可安装的发布包：脚本直接在 game/Submods/<folder>/ 下，
// 并带一条 Submod(...) 注册，用来验证身份推断。
func toolboxZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var archive bytes.Buffer
	writer := zip.NewWriter(&archive)
	for name, content := range entries {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return archive.Bytes()
}

func writeToolboxZip(t *testing.T, entries map[string]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "cool-mod.zip")
	if err := os.WriteFile(path, toolboxZip(t, entries), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// toolboxService 准备一个带 game/ 目录的空 MAS 实例；configPath 指到临时目录，
// 免得测试写到真实用户配置里。
func toolboxService(t *testing.T) *DesktopService {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "game"), 0o755); err != nil {
		t.Fatal(err)
	}
	service := NewDesktopService()
	service.configPath = filepath.Join(t.TempDir(), "instances.json")
	if _, err := service.SetMASRoot(root); err != nil {
		t.Fatalf("SetMASRoot: %v", err)
	}
	return service
}

func registeredSubmodEntries() map[string]string {
	return map[string]string{
		"game/Submods/CoolMod/main.rpy": "init python:\n" +
			"    Submod(name='Cool Mod', author='Cool Author', version='1.2.3')\n",
	}
}

// 工具箱的核心承诺：随便给一个 ZIP，能装就按子模组装进去，装完账本/回执/磁盘
// 三处都说得清。
func TestToolboxZipAsSubmodInstallsLocalArchive(t *testing.T) {
	service := toolboxService(t)
	zipPath := writeToolboxZip(t, registeredSubmodEntries())

	preview, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: zipPath, OperationID: "op_toolbox"})
	if err != nil {
		t.Fatalf("PreviewZipAsSubmod: %v", err)
	}
	if preview.IsUpdate {
		t.Fatal("first install of a local zip was reported as an update")
	}
	if preview.Plan.Kind != "install" {
		t.Fatalf("plan kind = %q, want install", preview.Plan.Kind)
	}
	if preview.Title != "Cool Mod" || preview.Version != "1.2.3" || preview.Author != "Cool Author" {
		t.Fatalf("identity = %+v, want the declared registration", preview)
	}
	if preview.ModID != "local_cool_mod" {
		t.Fatalf("mod id = %q, want the name-derived local id", preview.ModID)
	}
	if !preview.Detection.NameFromArchive || preview.Detection.Files != 1 {
		t.Fatalf("detection = %+v, want one detected file from the archive itself", preview.Detection)
	}
	if len(preview.Plan.Actions) == 0 {
		t.Fatal("preview produced no actions")
	}

	result, err := service.ExecutePlan(ExecutePlanRequest{PlanID: preview.Plan.PlanID, Confirmed: true})
	if err != nil {
		t.Fatalf("ExecutePlan: %v", err)
	}
	if result.State != "committed" {
		t.Fatalf("state = %q, want committed", result.State)
	}
	installed := filepath.Join(service.root, "game", "Submods", "CoolMod", "main.rpy")
	if _, err := os.Stat(installed); err != nil {
		t.Fatalf("installed script missing: %v", err)
	}

	receipts, err := service.ListInstalledArchives()
	if err != nil {
		t.Fatal(err)
	}
	if len(receipts) != 1 || receipts[0].ModID != "local_cool_mod" || receipts[0].Title != "Cool Mod" {
		t.Fatalf("receipts = %+v, want one local installation", receipts)
	}

	// 同一个名字的第二个版本必须落在同一条安装记录上：否则每装一次就多一份并列的
	// 模组，用户只能靠卸载清理。
	secondZip := writeToolboxZip(t, map[string]string{
		"game/Submods/CoolMod/main.rpy": "init python:\n" +
			"    Submod(name='Cool Mod', author='Cool Author', version='1.3.0')\n",
	})
	second, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: secondZip, OperationID: "op_toolbox_2"})
	if err != nil {
		t.Fatalf("PreviewZipAsSubmod (second): %v", err)
	}
	if !second.IsUpdate || second.Plan.Kind != "update" {
		t.Fatalf("second preview = %+v, want an update of the same local record", second)
	}
	if second.ModID != preview.ModID {
		t.Fatalf("second mod id = %q, want %q", second.ModID, preview.ModID)
	}
}

// 用户选错文件时的三种输入错误都要挡在生成计划之前。
func TestToolboxZipAsSubmodRejectsBadInput(t *testing.T) {
	service := toolboxService(t)

	missing := filepath.Join(t.TempDir(), "nope.zip")
	if _, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: missing, OperationID: "op_missing"}); err == nil ||
		!strings.Contains(err.Error(), "archive_file_not_found") {
		t.Fatalf("missing file error = %v, want archive_file_not_found", err)
	}

	if _, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: t.TempDir(), OperationID: "op_dir"}); err == nil ||
		!strings.Contains(err.Error(), "archive_path_is_directory") {
		t.Fatalf("directory error = %v, want archive_path_is_directory", err)
	}

	empty := filepath.Join(t.TempDir(), "empty.zip")
	if err := os.WriteFile(empty, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: empty, OperationID: "op_empty"}); err == nil ||
		!strings.Contains(err.Error(), "archive_empty") {
		t.Fatalf("empty file error = %v, want archive_empty", err)
	}

	if _, err := service.PreviewZipAsSubmod(ZipSubmodRequest{OperationID: "op_none"}); err == nil ||
		!strings.Contains(err.Error(), "archive_source_required") {
		t.Fatalf("no source error = %v, want archive_source_required", err)
	}
}

// 源码树状的 zip 装不上：不能给用户一条“安装成功但磁盘上没有东西”的路。
func TestToolboxZipAsSubmodRejectsUnmappableArchive(t *testing.T) {
	service := toolboxService(t)
	zipPath := writeToolboxZip(t, map[string]string{
		"repo-main-bfbe30c/mod/handler.rpy": "init python:\n    pass\n",
		"repo-main-bfbe30c/README.md":       "# log screen",
	})

	if _, err := service.PreviewZipAsSubmod(ZipSubmodRequest{Path: zipPath, OperationID: "op_src"}); err == nil ||
		!strings.Contains(err.Error(), "archive_not_installable") {
		t.Fatalf("error = %v, want archive_not_installable", err)
	}
	if service.activePlan != nil {
		t.Fatal("a refused preview left an active plan behind")
	}
}

// InspectZipAsSubmod 是给「先看清楚」和后续工具预留的读取入口：只读，不产生计划。
func TestInspectZipAsSubmodReadsArchiveWithoutPlanning(t *testing.T) {
	service := toolboxService(t)
	zipPath := writeToolboxZip(t, map[string]string{
		"game/Submods/CoolMod/main.rpy": "init python:\n" +
			"    Submod(name='Cool Mod', author='Cool Author', version='1.2.3')\n",
		"game/Submods/CoolMod/notes.txt": "hello",
	})

	detection, err := service.InspectZipAsSubmod(ZipSubmodRequest{Path: zipPath})
	if err != nil {
		t.Fatalf("InspectZipAsSubmod: %v", err)
	}
	if detection.Name != "Cool Mod" || detection.Version != "1.2.3" {
		t.Fatalf("detection = %+v", detection)
	}
	if detection.Files != 2 {
		t.Fatalf("files = %d, want 2", detection.Files)
	}
	if service.activePlan != nil {
		t.Fatal("inspecting must not leave an active plan")
	}
}

// 中文名（无法 slug 化）也要有稳定、互不相同的本地 id，否则中文模组每装一次都会
// 变成一条新记录。
func TestLocalModIDForTitle(t *testing.T) {
	if got := localModIDForTitle("Cool Mod"); got != "local_cool_mod" {
		t.Fatalf("ascii title id = %q", got)
	}
	if got := localModIDForTitle("  多 余  空格  "); !strings.HasPrefix(got, "local_n") {
		t.Fatalf("non-ascii title id = %q, want the hash fallback", got)
	}
	if localModIDForTitle("莫妮卡的新房间") == localModIDForTitle("莫妮卡的旧房间") {
		t.Fatal("two different non-ascii titles collapsed onto one installation id")
	}
	if localModIDForTitle("莫妮卡的新房间") != localModIDForTitle("莫妮卡的新房间") {
		t.Fatal("the same title produced two ids, so re-installing would never be an update")
	}
	if got := localModIDForTitle("!!!"); !strings.HasPrefix(got, "local_n") {
		t.Fatalf("symbol-only title id = %q, want the hash fallback", got)
	}
}

func TestGetToolboxInfoReportsClientCapabilities(t *testing.T) {
	service := NewDesktopService()
	info, err := service.GetToolboxInfo()
	if err != nil {
		t.Fatal(err)
	}
	if info.Platform != runtime.GOOS {
		t.Fatalf("platform = %q, want %q", info.Platform, runtime.GOOS)
	}
	if info.MaxArchiveBytes != maxLocalArchiveBytes {
		t.Fatalf("max_archive_bytes = %d", info.MaxArchiveBytes)
	}
	if info.ZipAsSubmod.ID != "zip_as_submod" || info.ZipAsSubmod.Reserved {
		t.Fatalf("zip tool availability = %+v", info.ZipAsSubmod)
	}
	// 非 browser 构建有系统文件选择器；Android 侧由 SAF 提供。
	if !info.CanPickLocalArchive {
		t.Fatal("desktop/mobile build should be able to pick a local archive")
	}
}