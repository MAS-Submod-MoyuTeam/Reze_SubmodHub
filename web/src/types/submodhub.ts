/**
 * RezeHub 前端功能与接口契约 TypeScript 类型定义
 * 依据: docs/aegis/specs/2026-09-25-submodhub-design.md
 */

export type UserRole = 'user' | 'author' | 'reviewer' | 'admin';

export interface User {
  id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  roles: UserRole[];
}

export type ModCategory = 'submod' | 'spritepack';

/**
 * 多语言文本：语言 → 文本。
 *
 * 模组的简介与描述按语言存放，缺译文时由 `useI18n().resolve()` 回退到中文。
 * 允许出现 `zh` / `en` 之外的键：服务端可能已经存了别的语种。
 */
export type LocalizedText = Record<string, string | undefined>;

export type ModSourceType = 'local' | 'github_releases';

export type Platform = 'windows' | 'android' | 'linux' | 'macos';

// Platforms a version can ship a separate archive for. Filters accept more, but
// only these three ever select a file.
export type AssetPlatform = 'windows' | 'android' | 'macos';

export const ASSET_PLATFORMS: AssetPlatform[] = ['windows', 'android', 'macos'];

export const ASSET_PLATFORM_LABELS: Record<AssetPlatform, string> = {
  windows: 'Windows',
  android: 'Android',
  macos: 'macOS',
};

// Same label for every reader (catalog, workbench, downloads) so a platform is
// never called "PC" in one place and "Windows" in another.
export function assetPlatformLabel(platform: string): string {
  return ASSET_PLATFORM_LABELS[platform as AssetPlatform] ?? platform;
}

// One platform's release-asset matcher on a GitHub-sourced mod.
export interface GitHubPlatformRule {
  platform: AssetPlatform;
  regex?: string;
  source_code?: boolean;
}

// One platform's file of a version, as the catalog publishes it.
export interface PlatformAsset {
  platform: AssetPlatform;
  asset_name?: string;
  size_bytes: number;
  sha256?: string;
}

export interface ModSummary {
  id: string; // e.g. "mod_extra_everything"
  /** 标题是唯一显示身份，不翻译；简介与描述按语言存放。 */
  title: string;
  summary: LocalizedText;
  description: LocalizedText;
  author: {
    id: string;
    display_name: string;
    avatar?: string;
  };
  author_display_name?: string;
  category: ModCategory;
  tags: string[];
  supported_platforms: Platform[];
  mas_version_range: string; // e.g. ">=0.12.14"
  latest_version_id: string;
  downloads_count: number;
  client_reported_downloads?: number;
  download_attempts?: number;
  updated_at: string;
  created_at: string;
  thumbnail?: string;
  detail_images?: string[];
  is_published: boolean;
  source_type?: ModSourceType;
  github_owner?: string;
  github_repo?: string;
  github_asset_regex?: string;
  github_source_code?: boolean;
  // Per-platform discovery rules. A non-empty list replaces github_asset_regex:
  // every listed platform is matched by its own regex on every release.
  github_platform_assets?: GitHubPlatformRule[];
  github_last_sync_at?: string;
  github_last_sync_error?: string;
  github_last_release_id?: number;
  github_backoff_until?: string;
  // Author workspace state derived from every version of the mod, so upload and
  // delete affordances never depend on the versions visible on the current page.
  // `has_published_version` and `has_archived_version` are independent facts: a
  // mod can serve one version while an older one is retired.
  has_published_version?: boolean;
  has_archived_version?: boolean;
  has_pending_review?: boolean;
  candidate_version_id?: string;
}

export type VersionState =
  | 'draft'
  | 'uploaded'
  | 'scanning'
  | 'ready_for_review'
  | 'approved'
  | 'published'
  | 'rejected'
  | 'unpublished';

export interface ModDependency {
  mod_id: string;
  mod_title?: string;
  linked_mod_id?: string;
  linked_mod_ids?: string[];
  version_range: string;
  required: boolean;
}

export interface ModVersion {
  id: string; // e.g. "ver_101"
  mod_id: string;
  version: string; // e.g. "1.2.0"
  state: VersionState;
  size_bytes: number;
  sha256: string; // 64 hex characters
  // Present when the version ships one archive per platform. In that case the
  // version-wide size_bytes/sha256 are empty and these entries are authoritative.
  platform_assets?: PlatformAsset[];
  release_notes: string;
  dependencies: ModDependency[];
  scan_report_id?: string;
  created_at: string;
  published_at?: string;
  unpublish_reason?: string;
  deprecated?: boolean;
  deprecation_reason?: string;
  is_immutable?: boolean;
}

export type ScanStatus = 'pending' | 'running' | 'ready' | 'failed';

export type FileKind =
  | 'script' // .rpy, .rpyc
  | 'sprite' // .png, .webp
  | 'audio' // .ogg, .mp3
  | 'font' // .ttf, .otf
  | 'text' // .txt, .json
  | 'binary' // .dll, .so, .exe
  | 'unknown';

export interface ScannedFile {
  source_path: string;
  target_path: string;
  size_bytes: number;
  sha256: string;
  kind: FileKind;
  warnings?: string[];
}

export interface SubmodRegistration {
  submod_id: string;
  source_path?: string;
  name: string;
  version: string;
  author: string;
  confidence: 'known' | 'unknown'; // Unknown static parsing results must NOT be shown as safe!
}

export interface SpriteIdentity {
  category: string;
  name: string;
  giftname: string;
  poses: string[];
  has_conflict?: boolean;
  conflict_with?: string;
}

export interface ScanReport {
  id: string;
  version_id: string;
  status: ScanStatus;
  files: ScannedFile[];
  unsupported_paths: string[];
  registrations: SubmodRegistration[];
  sprite_identities: SpriteIdentity[];
  sprite_sets?: Array<{ id: string; name: string; items: Array<{ display_name: string; preview_source?: string }> }>;
  derived_gifts: string[];
  blockers: string[];
  warnings: string[];
  resource_stats: {
    total_files: number;
    scripts_count: number;
    sprites_count: number;
    audio_count: number;
    total_size_bytes: number;
    binary_flag: boolean;
  };
  scanned_at: string;
}

export interface Submission {
  id: string;
  mod_id: string;
  version_id: string;
  scan_report_id?: string;
  mod_title: string;
  version_str: string;
  category: ModCategory;
  author_id: string;
  author_name: string;
  submitted_at: string;
  state: 'ready_for_review' | 'under_review' | 'approved' | 'rejected' | 'published';
  mark_latest?: boolean;
  reviewer_id?: string;
  reviewer_name?: string;
  decision_reason?: string;
  decided_at?: string;
  published_at?: string;
}

export interface DownloadDescriptor {
  url: string;
  expires_at: string;
  sha256: string;
  size_bytes: number;
  filename: string;
  // The platform this descriptor resolved to; absent for single-archive versions.
  platform?: AssetPlatform;
}
