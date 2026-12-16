package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// 工具箱（Toolbox）是「不属于商店流程」的一次性操作集合的容器：把本地 ZIP 当子模组
// 装、以后要加的诊断类工具都放在这里。
//
// 这里只放两件东西：
//   - 能力描述（GetToolboxInfo）：界面据此决定按钮能不能按、文件上限是多少。平台
//     差异（浏览器调试模式没有系统对话框、Android 走 SAF 选择器）由后端说一次，
//     界面不要再各猜一遍。
//   - 本地文件选择（PickLocalArchive）：桌面是系统文件对话框，Android 是 SAF
//     选择器并把选中的文档复制进应用缓存再回调真实路径，两侧调用方拿到的都是可读路径。
//
// 具体工具的实现各自一个文件（当前是 toolbox_zip.go），新增工具不用动这里。

// maxLocalArchiveBytes 是工具箱接受的单次归档上限。整个归档会被读进内存再扫描，
// 所以上限与客户端暂存能力（128 MiB）取同一量级：真正的发布包远小于它，而更大的
// ZIP 已经足够让扫描和计划都变慢。
const maxLocalArchiveBytes = 128 * 1024 * 1024

// ToolboxInfo 是前端渲染工具箱所需的、只有后端知道的事实。
type ToolboxInfo struct {
	// Platform 是运行平台（windows / android / linux / darwin）。
	Platform string `json:"platform"`
	// CanPickLocalArchive 为 false 时界面不给「选择文件」按钮留可点位置。
	CanPickLocalArchive bool `json:"can_pick_local_archive"`
	// MaxArchiveBytes 是单次归档的上限，0 表示不设限。
	MaxArchiveBytes int64 `json:"max_archive_bytes"`
	// ZipAsSubmod 说明「把 ZIP 装成子模组」这个工具的可用性。
	ZipAsSubmod ToolAvailability `json:"zip_as_submod"`
}

// ToolAvailability 是单个工具的可用性。Reserved 为 true 的条目是「接口已预留、
// 实现还没做」，界面应把它们显示成占位而不是可点的工具。
type ToolAvailability struct {
	ID       string `json:"id"`
	Reserved bool   `json:"reserved"`
	// Reason 只在不可用时说明原因（例如缺少本地文件选择能力）。
	Reason string `json:"reason,omitempty"`
}

func (s *DesktopService) GetToolboxInfo() (ToolboxInfo, error) {
	info := ToolboxInfo{
		Platform:            runtime.GOOS,
		CanPickLocalArchive: toolboxCanPickLocalArchive,
		MaxArchiveBytes:     maxLocalArchiveBytes,
		ZipAsSubmod:         ToolAvailability{ID: "zip_as_submod"},
	}
	if !info.CanPickLocalArchive {
		info.ZipAsSubmod.Reason = "browser_mode_no_file_picker"
	}
	return info, nil
}

// PickLocalArchive 让用户选一个 ZIP，返回可读的本地路径；用户取消时返回空串。
//
// 两个平台都走 Wails 的 OpenFile：Android 侧由 MainActivity.launchFilePicker 用
// SAF 选文档、把内容复制进 cache 后回调真实路径，因此调用方拿到的永远是可读文件。
func (s *DesktopService) PickLocalArchive() (string, error) {
	path, err := pickLocalArchivePath()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(path), nil
}

// readLocalArchive 读入用户选中的归档，并对路径形态和尺寸做一次一致的校验。
// ZIP 解析本身在 packagezip.Scan 里还有一层（条目数、压缩比、路径穿越）约束，
// 这里挡的是「选错文件」「选了个目录」「选了个超大文件」这类输入错误。
func readLocalArchive(path string) ([]byte, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, errors.New("archive_path_required")
	}
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("archive_file_not_found: %s", filepath.Base(path))
		}
		return nil, fmt.Errorf("archive_file_unreadable: %w", err)
	}
	if info.IsDir() {
		return nil, errors.New("archive_path_is_directory")
	}
	if info.Size() == 0 {
		return nil, errors.New("archive_empty")
	}
	if info.Size() > maxLocalArchiveBytes {
		return nil, fmt.Errorf("archive_too_large: %d bytes exceeds %d", info.Size(), int64(maxLocalArchiveBytes))
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("archive_file_unreadable: %w", err)
	}
	return data, nil
}
