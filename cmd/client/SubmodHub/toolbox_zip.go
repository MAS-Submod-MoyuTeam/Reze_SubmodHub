package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	packagezip "github.com/reze/submodhub/internal/package"
)

// 「把任意 ZIP 尝试以子模组安装」：工具箱的第一个工具。
//
// 它没有商店身份（mod id、版本号、作者都来自商店目录），所以这里要自己造一套
// 稳定的本地身份，否则每装一次就多一条安装记录、老的那条永远只能靠卸载清理。
//
// 身份规则：
//   - 子模组名优先取脚本里 Submod(name=...) 的注册名，其次取 ZIP 文件名——这就是
//     用户认知里的“这个模组叫什么”。
//   - mod id 由名字派生（local_<slug>），所以同一个模组换了版本再装一次就是
//     更新（update），而不是并排的第二份。
//   - 名字无法放进 id（例如整名是中文）时退化为名字的短哈希 local_n<hash>：
//     依旧与名称一一对应，仍能识别成同一个模组的更新。
//
// 安装本身完全走商店同一条链路：PreviewArchive 生成计划 → ExecutePlan 执行事务，
// 因此备份、回滚、账本、冲突检测都与商店安装一致。

// ZipSubmodRequest 是工具箱 ZIP 安装的入参。Path 与 ArchiveBase64 二选一；
// 其余字段为空时由归档内容推断（见 resolveZipIdentity）。
type ZipSubmodRequest struct {
	Path          string `json:"path,omitempty"`
	ArchiveBase64 string `json:"archive_base64,omitempty"`
	OperationID   string `json:"operation_id,omitempty"`
	ModID         string `json:"mod_id,omitempty"`
	Title         string `json:"title,omitempty"`
	Author        string `json:"author,omitempty"`
	Version       string `json:"version,omitempty"`
	Priority      int    `json:"priority,omitempty"`
}

// ZipArchiveInfo 描述被选中的那个文件，界面上要能说清“装的是哪一份”。
type ZipArchiveInfo struct {
	Path     string `json:"path,omitempty"`
	FileName string `json:"file_name"`
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size_bytes"`
}

// ZipSubmodDetection 是扫描结论：ZIP 里到底声明了什么。
type ZipSubmodDetection struct {
	// Submods 是脚本里找到的 Submod(...) 注册，Unknown 表示解析不全。
	Submods []packagezip.Registration `json:"submods"`
	// Name / Author / Version 是选中的主注册（没有注册时为空）。
	Name    string `json:"name,omitempty"`
	Author  string `json:"author,omitempty"`
	Version string `json:"version,omitempty"`
	// NameFromArchive 为 false 表示 ZIP 里没有可用的注册名，界面应说明名字来自文件名。
	NameFromArchive bool `json:"name_from_archive"`
	// Files 是可安装文件数；Unsupported 是不会写入磁盘的条目。
	Files       int      `json:"files"`
	Unsupported []string `json:"unsupported,omitempty"`
	Warnings    []string `json:"warnings,omitempty"`
}

// ZipSubmodPreview 是工具箱预览的返回值：计划 + 身份 + 扫描结论都在里面，
// 前端据此生成与商店安装同形的 Plan（复用同一个预览弹窗与执行路径）。
type ZipSubmodPreview struct {
	Plan      PlanResult         `json:"plan"`
	Archive   ZipArchiveInfo     `json:"archive"`
	Detection ZipSubmodDetection `json:"detection"`
	ModID     string             `json:"mod_id"`
	VersionID string             `json:"version_id"`
	Title     string             `json:"title"`
	Version   string             `json:"version"`
	Author    string             `json:"author,omitempty"`
	Priority  int                `json:"priority"`
	// IsUpdate 为 true 表示账本里已经有同名的本地安装，这次是覆盖更新。
	IsUpdate bool `json:"is_update"`
}

// InspectZipAsSubmod 只扫描、不生成计划：给「先看清楚里面是什么」的场景用，
// 也是给后续工具预留的读取入口（预览会重复调用同一套扫描逻辑）。
func (s *DesktopService) InspectZipAsSubmod(request ZipSubmodRequest) (ZipSubmodDetection, error) {
	data, _, err := resolveZipArchiveBytes(request)
	if err != nil {
		return ZipSubmodDetection{}, err
	}
	report, err := packagezip.Scan(bytes.NewReader(data), int64(len(data)), packagezip.Limits{})
	if err != nil {
		return ZipSubmodDetection{}, err
	}
	return describeZipDetection(report), nil
}

// PreviewZipAsSubmod 把本地 ZIP 当成商店安装来规划：识别身份 → 生成安装计划。
// 计划与商店安装共用 core.PlanInstall，所以确认弹窗里的覆盖/跳过/风险提示一致。
func (s *DesktopService) PreviewZipAsSubmod(request ZipSubmodRequest) (ZipSubmodPreview, error) {
	data, path, err := resolveZipArchiveBytes(request)
	if err != nil {
		return ZipSubmodPreview{}, err
	}
	report, err := packagezip.Scan(bytes.NewReader(data), int64(len(data)), packagezip.Limits{})
	if err != nil {
		return ZipSubmodPreview{}, err
	}
	detection := describeZipDetection(report)
	if detection.Files == 0 {
		// 与 PreviewArchive 的判定保持同一句话：这里先拦，省掉一次无意义的计划。
		return ZipSubmodPreview{}, fmt.Errorf(
			"archive_not_installable: %d unsupported entries", len(detection.Unsupported))
	}

	hash := sha256.Sum256(data)
	digest := hex.EncodeToString(hash[:])
	identity := resolveZipIdentity(request, path, detection)

	// 一路复用商店安装的入参形态：ArchivePath 让后端自己读文件，避免把上百 MB 的
	// 归档塞进 base64 桥（上限 22 MB）。
	archiveRequest := ArchiveInstallRequest{
		OperationID: request.OperationID,
		ArchivePath: path,
		ExpectedSHA: digest,
		ModID:       identity.modID,
		VersionID:   "ver_local_" + digest[:12],
		Version:     identity.version,
		Title:       identity.title,
		Author:      identity.author,
		Category:    "submod",
		Priority:    request.Priority,
	}
	if path == "" {
		archiveRequest.ArchiveBase64 = base64.StdEncoding.EncodeToString(data)
	}

	plan, err := s.PreviewArchive(archiveRequest)
	if err != nil {
		return ZipSubmodPreview{}, err
	}

	return ZipSubmodPreview{
		Plan:      plan,
		Archive:   ZipArchiveInfo{Path: path, FileName: filepath.Base(firstNonEmptyString(path, identity.fileName)), SHA256: digest, Size: int64(len(data))},
		Detection: detection,
		ModID:     identity.modID,
		VersionID: archiveRequest.VersionID,
		Title:     identity.title,
		Version:   identity.version,
		Author:    identity.author,
		Priority:  request.Priority,
		IsUpdate:  plan.Kind == "update",
	}, nil
}

// resolveZipArchiveBytes 统一「路径」与「base64」两种来源，并给出可回传给
// PreviewArchive 的路径（base64 来源时为空）。
func resolveZipArchiveBytes(request ZipSubmodRequest) ([]byte, string, error) {
	if strings.TrimSpace(request.Path) != "" {
		data, err := readLocalArchive(request.Path)
		if err != nil {
			return nil, "", err
		}
		return data, strings.TrimSpace(request.Path), nil
	}
	if request.ArchiveBase64 != "" {
		const maxBridgeBase64Len = 22 * 1024 * 1024
		if len(request.ArchiveBase64) > maxBridgeBase64Len {
			return nil, "", errors.New("archive_too_large_for_bridge")
		}
		decoded, err := base64.StdEncoding.DecodeString(request.ArchiveBase64)
		if err != nil {
			return nil, "", errors.New("invalid_archive_base64")
		}
		return decoded, "", nil
	}
	return nil, "", errors.New("archive_source_required")
}

// describeZipDetection 把扫描报告压成界面要用的那几行结论。
func describeZipDetection(report packagezip.Report) ZipSubmodDetection {
	detection := ZipSubmodDetection{
		Submods:     report.Submods,
		Files:       len(report.Files),
		Unsupported: report.Unsupported,
		Warnings:    report.Warnings,
	}
	for _, registration := range report.Submods {
		if strings.TrimSpace(registration.Name) == "" {
			continue
		}
		detection.Name = registration.Name
		detection.Author = registration.Author
		detection.Version = registration.Version
		detection.NameFromArchive = true
		break
	}
	return detection
}

type zipSubmodIdentity struct {
	modID    string
	title    string
	version string
	author   string
	fileName string
}

// resolveZipIdentity 决定这次安装叫什么、属于哪个安装记录。
// 显式传入的字段优先，其次用归档里的注册名，最后退到文件名。
func resolveZipIdentity(request ZipSubmodRequest, path string, detection ZipSubmodDetection) zipSubmodIdentity {
	fileName := ""
	if path != "" {
		fileName = filepath.Base(path)
	}
	fallbackName := strings.TrimSuffix(firstNonEmptyString(fileName, "本地 ZIP"), filepath.Ext(fileName))

	title := firstNonEmptyString(strings.TrimSpace(request.Title), detection.Name, fallbackName)
	version := firstNonEmptyString(strings.TrimSpace(request.Version), detection.Version, "0.0.0-local")
	author := firstNonEmptyString(strings.TrimSpace(request.Author), detection.Author)

	return zipSubmodIdentity{
		modID:    firstNonEmptyString(strings.TrimSpace(request.ModID), localModIDForTitle(title)),
		title:    title,
		version:  version,
		author:   author,
		fileName: fileName,
	}
}

// localModIDForTitle 把展示名折成一个稳定的安装记录 id。
// 纯 ASCII 名字直接 slug 化，人可读；否则用名字的短哈希，保证同一模组两次安装
// （乃至两个版本）落在同一条记录上，从而识别成更新而不是并列两份。
func localModIDForTitle(title string) string {
	if slug := asciiSlug(title); len(slug) >= 3 {
		return "local_" + slug
	}
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(title))))
	return "local_n" + hex.EncodeToString(sum[:])[:10]
}

// asciiSlug 只保留 [a-z0-9]，其余字符收成分隔下划线；中文名会得到空串。
func asciiSlug(value string) string {
	var builder strings.Builder
	lastSeparator := true
	for _, char := range strings.ToLower(value) {
		switch {
		case char >= 'a' && char <= 'z', char >= '0' && char <= '9':
			builder.WriteRune(char)
			lastSeparator = false
		case !lastSeparator:
			builder.WriteByte('_')
			lastSeparator = true
		}
	}
	slug := strings.Trim(builder.String(), "_")
	if len(slug) > 40 {
		slug = strings.Trim(slug[:40], "_")
	}
	return slug
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
