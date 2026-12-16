/** 脚本里解析出的 `Submod(...)` 注册；字段与后端 `packagezip.Registration` 对应。 */
export interface ZipSubmodRegistration {
  source: string;
  author: string;
  name: string;
  version: string;
  unknown: boolean;
  dependencies?: Array<{ name: string; minimum: string; maximum: string }> | null;
  dependencies_unknown?: boolean;
}

/**
 * 工具箱的 DTO 与工具注册表。
 *
 * 工具箱是「不属于商店流程」的一次性操作的容器。为了让后续工具不用改导航、不用
 * 改 App，这里固定三样东西：
 *   1. 后端契约（`ToolboxInfo` / `ZipSubmodPreview` 等 DTO，与 Go 侧的 JSON 一一对应）；
 *   2. 工具注册表 `registerToolboxTool` —— 新工具只需要注册一份描述与一个渲染函数；
 *   3. 统一的调用入口（`wails.ts` 里的 `PickLocalArchive` / `PreviewZipAsSubmod`）。
 *
 * 界面按注册表渲染卡片，因此“预留”是真实存在的槽位，而不是一份 wishlist。
 */

/** 后端能力描述：界面据此决定按钮能不能按、上限是多少。 */
export interface ToolboxInfo {
  platform: string;
  can_pick_local_archive: boolean;
  max_archive_bytes: number;
  zip_as_submod: ToolAvailability;
}

export interface ToolAvailability {
  id: string;
  reserved: boolean;
  reason?: string;
}

/** ZIP 里扫描到的结论。 */
export interface ZipSubmodDetection {
  submods: ZipSubmodRegistration[] | null;
  name?: string;
  author?: string;
  version?: string;
  /** false 表示 ZIP 里没有可用注册名，安装名来自文件名。 */
  name_from_archive: boolean;
  files: number;
  unsupported?: string[] | null;
  warnings?: string[] | null;
}

export interface ZipArchiveInfo {
  path?: string;
  file_name: string;
  sha256: string;
  size_bytes: number;
}

/**
 * 计划预览的返回形态。
 *
 * 直接取 `PreviewArchive` 的绑定类型而不手写一份：计划结构由后端定型，手抄一份
 * 迟早会和生成的模型漂移（例如这里少一个必填字段，`mapPlanPreview` 就会拒收）。
 * 用内联 `import()` 只有类型、没有运行时依赖，可以避免 wails.ts ↔ registry 的循环。
 */
export type ZipPlanPreview = Awaited<ReturnType<typeof import('../wails').PreviewArchive>>;

export interface ZipSubmodPreview {
  plan: ZipPlanPreview;
  archive: ZipArchiveInfo;
  detection: ZipSubmodDetection;
  mod_id: string;
  version_id: string;
  title: string;
  version: string;
  author?: string;
  priority: number;
  /** true 表示账本里已有同名本地安装，这次是覆盖更新。 */
  is_update: boolean;
}

/** 工具在界面上的两种状态：可用，或接口已预留但实现未做。 */
export type ToolboxToolStatus = 'available' | 'reserved';

export interface ToolboxToolDefinition {
  id: string;
  status: ToolboxToolStatus;
  /** 文案键，取 i18n 的 `toolbox.<id>.title` / `.description`。 */
  titleKey: string;
  descriptionKey: string;
}

const tools: ToolboxToolDefinition[] = [];

/**
 * 注册一个工具箱工具。注册表是工具箱的扩展点：新增工具不需要动导航与 App。
 * 重复 id 直接报错，避免两个工具抢同一个入口却只有一个生效。
 */
export function registerToolboxTool(tool: ToolboxToolDefinition): void {
  if (tools.some((existing) => existing.id === tool.id)) {
    throw new Error(`toolbox_tool_duplicated:${tool.id}`);
  }
  tools.push(tool);
}

export function listToolboxTools(): ToolboxToolDefinition[] {
  return [...tools];
}

/** 只有测试会用到：把注册表还原成出厂状态。 */
export function resetToolboxTools(): void {
  tools.length = 0;
  for (const tool of builtinTools) tools.push(tool);
}

/** 出厂工具：第一个工具就是「把任意 ZIP 当子模组装」。 */
const builtinTools: ToolboxToolDefinition[] = [
  {
    id: 'zip_as_submod',
    status: 'available',
    titleKey: 'toolbox.zipAsSubmod.title',
    descriptionKey: 'toolbox.zipAsSubmod.description',
  },
];

for (const tool of builtinTools) tools.push(tool);

export const ZIP_AS_SUBMOD_TOOL_ID = 'zip_as_submod';