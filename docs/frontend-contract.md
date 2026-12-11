# SubmodHub 前端功能与接口契约

状态：设计交接稿。本文定义应有能力和目标 API；是否已实现以代码及验证记录为准。
依据：`docs/aegis/specs/2026-09-25-submodhub-design.md`。具体 UI 视觉、布局、组件由设计稿决定。

## 1. 用户、平台与导航

| 平台 | 用户 | 必备视图/流程 |
| --- | --- | --- |
| Web | 访客 | 目录、搜索/筛选、详情、版本、下载信息 |
| Web | 作者 | 我的模组、创建/编辑草稿、ZIP 上传、扫描报告、提交记录 |
| Web | 审核员 | 待审队列、包文件树/警告、批准/驳回、审核历史 |
| Web | 管理员 | 用户角色、审核审计、服务配置状态 |
| Windows/Android 客户端 | 使用者 | Windows 目录选择 / Android 固定目录验证与授权、目录、详情、安装预览、已安装/未托管、优先级、更新/卸载/修复、操作历史与恢复 |

登录仅用于作者、审核员和管理员。访客可浏览与下载。登录只走 Flarum，使用服务端代验凭据；不提供 GitHub OAuth 登录入口。角色变化后界面必须重新获取会话并即时隐藏无权限操作；服务端仍独立校验权限。

当前实施决策：登录只接 Flarum，Web 端已移除 GitHub OAuth 登录与账号绑定入口；Flarum 是唯一身份来源，界面不再提供任何「绑定第三方账号」操作（`/identity-links` 契约与 `User.linked_accounts` 字段一并删除）。Flarum 登录请求体用 `{identification,password}`；仅 Flarum 组 ID `1`、`16`、`17`、`21` 自动映射 `admin`，其他组当前为 `user`，不自动授予作者或审核员。`admin` 按会话缓存的论坛组 ID 在每次请求时重算，调整白名单后已登录会话即时生效；作者与审核员由管理端角色授权另行叠加，两者互不覆盖。登录必须通过 HTTPS；远端 `100.72.137.92:18082` 的 HTTP 测试地址不能提交论坛密码。Android MAS 固定根目录是 `/storage/emulated/0/MAS/`，`game/` 是其子目录；Android 11+ 侧载 APK 使用系统“所有文件访问权限”，固定路径和清单声明都不代表已授权。

### 页面功能

- **目录**：关键词、分类（`submod`/`spritepack`）、平台、标签筛选（标签入口是刷新按钮旁的悬浮标签按钮，点开为右侧抽屉，见下「标签筛选」）；平台筛选只提供 Windows 与 Android（Linux / macOS 暂无发布计划，不展示）；滚动进入列表底部预取区即自动续页，常驻在页脚的「加载更多」按钮作为键盘可达与无 `IntersectionObserver` 环境的兜底；切换筛选或刷新目录后回到首页。全部条目在目录拉取时一次取齐，续页只是逐页渲染，因此页脚只报「已渲染 xx / 共 yy 个子模组」，并在仍有未渲染条目时提示「滚动查看更多」，不得声称「正在加载」；加载失败与筛选无命中由列表区各自说明，页脚不重复「共 0 个」。显示已发布的最新版本与兼容范围。「匹配当前 MAS」需按 `mas_version_range` 判定，该区间目前是自由文本、尚无版本比较规则，因此该开关禁用并标注「暂不可用」；在有规则之前不得假装过滤生效。
- **客户端目录**：与 Web 同语义（滚动续页、无页码翻页），差异是目录在 `overflow-y-auto` 的内部面板里滚动，续页观察根与「返回顶部」的目标都是该面板而不是窗口视口。平台筛选默认跟随运行平台：Web 默认「全部」，Windows 客户端默认 Windows，Android 客户端默认 Android；默认平台没有命中时，空状态必须说明是平台过滤导致的，并提供只把平台切回「全部」的入口，不得只给一个连搜索/分类/标签一起清掉的按钮。标签筛选的入口与 Web 一致：悬浮刷新按钮上方紧邻的标签按钮，点开同一套右侧抽屉。离开顶部 240px 后出现「返回顶部」控件，点击平滑滚回列表首行。功能模组（submod）与外观礼包（spritepack）统一计为「子模组」。「加载更多」只许追加一页，并且必须常驻可聚焦——放在哨兵位置的入口会随下一次续页被卸载，键盘焦点随之丢失。两端一致：目录请求在飞且手上没有目录数据时，列表区只能显示加载骨架（占位卡片数与页大小一致），不得先报「未找到」或「加载失败」；结论性文案只在请求落地后出现，首屏请求因此由「请求在飞」这一个标志承担，不另设「是否首屏加载过」的平行状态。
- **详情/版本**：作者、简介、兼容 MAS 范围、依赖、发行说明、扫描摘要、ZIP 大小和 SHA-256。下载按钮先取得下载描述符；客户端再进入计划预览。
- **简介的 Markdown 范围**：详细简介（`description`）按 Markdown 渲染；一句话简介（`summary`）不支持 Markdown，按纯文本显示。没有详细简介时详情页回退到一句话简介，这一路同样不得解析星号/井号等标记，作者写的是哪几个字就显示哪几个字。
- **外部链接**：客户端的界面切换靠 state，不存在站内 HTML 路由，所以 `<a href>` 只来自简介/发行说明的 Markdown。点击绝对 http(s) 链接必须先弹二次确认（整条地址可见，默认焦点在「取消」）；确认后交给**系统浏览器**打开，客户端不自己渲染外部网站（内嵌预览会撞上 `X-Frame-Options`/CSP `frame-ancestors`，GitHub 这类站点只会渲染出空白）。任何情况下都不许让 WebView 整页导航过去：那会替换整棵 React 树，自绘标题栏一起消失，应用内也没有可靠回头路。唤起系统浏览器失败时，提示里必须带出完整地址让人手动访问。
- **详情页的地址、分享与调起客户端**：详情是**可寻址**的——`/mod/<mod_id>` 就是「这个详情打开着」，直接访问该地址首屏即呈现详情（nginx 的 SPA 回落已覆盖，不需要服务器规则）。打开详情压一条带 `{modDetail: id}` 标记的历史，「后退」等于关闭；关闭我们自己压出来的那条用 `history.back()`（不在历史里多留一条同样的地址，否则后退会把刚关掉的详情重新打开），关闭用户直接用分享链接落地的那条用 `replaceState` 换成 `/`（历史里下面没有目录页，`back()` 会把用户带出站点）。地址里是详情、目录已加载完却查不到该 mod 时，弹窗必须说明「不在当前目录里（可能已下架）」并给出返回目录，不得留一片空白；目录仍在加载时不下这个结论。**「目录没加载出来」与「目录里没有它」必须分开说**：请求失败时讲「目录没能加载出来」加失败原因，不能把我们自己的加载故障栽给这个 mod。**「加载完成」以「成功拿到过一次目录」为准，不以「目录非空」为准**——空目录同样是结论，把它当成「还在加载」会让这条路径永远不给任何说法。分享按钮与「在客户端打开」**只在详情页出现，不进列表**。
- **站点图标**：`web/public/favicon.svg` 与 `favicon.ico` 都必须**自包含**——SVG 里的位图用 `data:` URI 内嵌，不能 `href` 指向外部 png：浏览器把 favicon 当独立文档渲染，外部资源不会被加载，图标会静默变成空白（`web/src/favicon.test.ts` 守着这条）。`index.html` 同时声明 SVG（标签页优先）与 ICO（Windows 快捷方式、旧内核、添加到主屏幕）。图标源图只有一张（`cmd/client/SubmodHub/build/appicon.png`），各尺寸从它派生，不手工维护多份。
- **站内链接契约**：站内链接只有两种形状——分享链接 `<站点>/mod/<mod_id>`（可直接粘到浏览器）与协议链接 `rezehub://mod/<mod_id>`（交给系统调起客户端）。mod_id 必须匹配 `^[A-Za-z0-9_-]{1,128}$`，允许结尾 `/`、查询串与 hash。**刻意不校验站点 origin**：客户端可指向自建/测试实例（`VITE_API_BASE_URL`、`SUBMODHUB_API_URL`），写死 origin 会让那些实例分享出去的链接在客户端里认不出来。分享与解析共用同一套规则（Web `ui/mod-link.ts`、Go `cmd/client/SubmodHub/share_link.go`），所以客户端分享的链接也能被自己识别。Web 的「分享」用当前站点 origin；「在客户端打开」在 Android 用带 `package` 的 `intent://`、其它平台用自定义 scheme。浏览器无法回答「客户端装了没有」，因此跳转后以「页面是否仍可见」兜底，无客户端时给下载入口。
- **顶栏标签的地址**：四个标签各有固定路径——目录 `/modlist`、作者 `/publish`、审核 `/review`、管理 `/setting`；`<a href>` 直接写这些路径，所以状态栏悬停与中键/右键新开标签都能得到正确地址，点击也在地址栏真的换成该标签的路径（不是只改界面）。路径与导航状态的唯一所有者是 `web/src/route.ts`（`NAV_PATHS`），不在组件里散写字符串。
- **客户端深链与剪贴板提示**：客户端接受三条深链来路——启动参数（Go inbox，`TakePendingModLink`）、运行中再次调起（Go 单实例转事件）、Android 原生层（`onPageFinished` 时同时发事件并写 `window.__submodhubDeepLink`，因为那一刻 React 可能还没挂载）。落地时 mod id 必须在当前目录里换成真实 `ModSummary` 再打开详情，不得伪造只含 id 的对象（它会长驱直入安装链路）；目录已加载但查不到就明说「已不在目录中（可能已下架）」，目录未加载则挂起等目录到齐。这里的「已加载」同样以「成功拿到过一次目录」为准，空目录也算——否则目录恰好为空时深链会永远挂着。**目录加载失败时不能静默挂着**：提示里要讲清是目录没拿到、并保留这条待落地的深链，刷新成功后自动打开；失败原因不得被表述成「这个 mod 已下架」。剪贴板检查只在**启动后**、**窗口重新获得焦点**与**应用回到前台**这三个时刻各一次（不轮询；Android 10+ 也只有前台应用能读剪贴板）：同一条链接不重复提示、当前正开着该详情不提示、上一个提示未处理不叠加。「回到前台」这一路不能省——Android WebView 被切到后台再切回来时，`focus` 与 `visibilitychange` 是否触发取决于 WebView 有没有被 pause、焦点有没有真的交出去，不同版本表现不一致，不能当可靠触发点；因此由 Android 原生层在 `onResume` 显式发 `submodhub:app_foreground`（契约名见 §4，与前端 `AppForegroundEventName` 一字不差）补这一次，不依赖 JS 侧推测。提示是非模态条（不夺焦点、不拦其它操作），给出「打开 / 忽略」。
- **写剪贴板**：三端（Web 站点、Wails 桌面端、Android WebView）统一走 `ui/clipboard.ts`。除「没有异步 Clipboard API」的两种情况外，还必须处理「API 在但调用被拒绝」（如 `Document is not focused`）——此时退回 textarea + `execCommand`；两条都失败时必须把待复制的内容直接显示出来让人手动复制，不得只报「复制失败」。
- **作者工作台**：新建草稿，编辑元数据与依赖，上传 ZIP，等待扫描，查看逐文件报告与阻断原因，提交审核；被驳回后复制/修订为新候选版本。显示所有版本各自的审核状态。
- **审核工作台**：静态分析区给结论而不是原始清单——脚本与原生二进制检测、sprite `giftname` 与注册冲突校验，检出冲突时以「阻断项」置顶；完整包文件树与校验和默认折叠，摘要仍给出目标映射文件数与原生二进制数，展开后才显示逐文件路径、类型、大小、SHA-256 与静态诊断。写入批准/驳回理由。批准时自动发布并按作者选择更新目录最新版本。公开版本只能下架，不能修改归档字节。管理员可以下载该提交的归档亲自核对（分平台版本按所选平台下载，保存前按服务端记录核对大小与 SHA-256）；服务端没有保留字节的提交（版本已删除、驳回后只剩快照）不提供下载入口。
- **客户端目录与授权**：Windows 显示自动探测的 MAS 安装，允许手选并管理多个实例；Android 显示固定 MAS 根目录和“所有文件访问权限”的实际状态，提供打开系统授权页的操作。用户从设置页返回、重启应用或撤销权限后刷新状态；未授权或未验证目录不得读取/写入托管文件。Android 不显示 SAF 目录选择器作为自动回退。
- **客户端安装预览**：列出依赖阻断、语义冲突、覆盖文件、外部文件备份、下载大小、剩余空间及最终生效层。用户确认后才能写入。
- **客户端已安装**：区分托管版本和未托管检测结果；未托管检测按账本逐文件排除已托管内容，由已托管脚本生成的编译产物（`.rpyc`/`.rpymc`、`__pycache__` 字节码）属于该文件的派生数据，不单独计入未托管——产物集合由账本里的源文件正向展开（与安装期的缓存清理共用同一套命名规则），归属看源文件而不是所在目录；源不在账本的产物仍要列出，产物自身的字节不做校验。落在已托管模组目录内、账本之外的剩余文件仍要发现，但卡片必须标明该目录属于哪个已托管模组（归属取自文件层，`paths` 只作回退：该目录在账本里没有任何文件层时才用路径列表，避免重装换主后仍显示旧归属），不能让用户以为这是一个全新的未托管子模组。账本无法解析时，已安装视图的两个读取入口（托管列表与未托管扫描）统一返回错误码表里的 `manifest_corrupt` 并保留上一次已知数据，不得把托管文件降级成未托管列出，也不得用默认优先级冒充账本字段。未托管内容只有查看/显式收养流程，不提供直接卸载。收养按同一套归属规则处理派生数据：源脚本存在即视为派生，编译产物不写进账本（只登记脚本，产物交给引擎下次启动重建），因此重编译不会被当成文件漂移，收养回执的文件数与大小也只算真正登记的内容；扫描与计划共用同一个查询，所以与源脚本是否被选中、是否已被别人托管无关。扫描结果用 `derived_from` 标出每个产物的源脚本，向导把它们单列为“不纳入账本”，不放进可勾选的收养清单，因为只勾产物会导致计划里没有任何可登记文件而整体被阻断（后端同样以 `nothing_to_adopt` 阻断）。源不存在的编译产物（仅有 `.rpyc` 的脚本）仍可正常收养，它可能是该脚本唯一的副本。优先级调整须先显示哪些文件会改变。
- **客户端操作与恢复**：展示事务阶段、逐文件进度与恢复材料；重启后按操作 ID 恢复显示。目标文件哈希与 Ledger 不一致时暂停写入并进入 `needs_manual_recovery`，仅在该状态下的事务详情中展示冲突路径、预期/实测哈希与错误详情，不自动覆盖；已提交安装的文件漂移走“已安装 → 修复”。诊断信息只在事务详情弹窗内展示并可整份复制，不提供日志导出或按备份 ID 还原的入口；后端未提供的字段（如逐字节进度）不在弹窗中占位展示。
 
### 窄屏与 Android 适配（Web 站点）

- **视口**：`viewport-fit=cover` + `env(safe-area-inset-*)` + `100dvh` 三件套。不写 `user-scalable=no`，也不设 `maximum-scale`（`web/src/viewport.test.ts` 守着这条）。顶栏让顶部安全区，正文底部留白与悬浮层让手势条。
- **整屏浮层**：详情、标签抽屉在窄屏用整屏而不是居中卡片——`max-sm:h-[100dvh]`、去圆角、让状态栏与手势条；宽屏仍是居中卡片（`sm:max-h-[calc(100dvh-2rem)]` + 圆角）。面板内部只有正文区滚动（`min-h-0 flex-1 overflow-y-auto overscroll-y-contain`），标题与底栏固定，否则滚到一半就看不见关闭键。
- **背景冻结**：任何模态浮层打开时都必须锁住文档滚动（`web/src/components/useBodyScrollLock.ts`）。Android 上手指在浮层内滚到底会把滚动链传给文档，关掉浮层后用户会站在目录的另一个位置。锁用**引用计数**，因为详情页可以再叠「下载客户端」弹窗，先关外层不能解锁内层。
- **触控目标**：窄屏上的可点元素按 36–40px 起步（`max-sm:min-h-9` / `max-sm:min-h-10`），主操作按钮整行铺满。目录卡片的主操作在右下角，因此窄屏悬浮组改为贴左下并只留「返回顶部」，避免常驻圆钮压住下一张卡片。
- **字体**：`index.html` 加载 Plus Jakarta Sans / JetBrains Mono，字体 token 由共享主题包 `theme/theme.css` 的 `@theme` 接到 `--font-sans` / `--font-mono`；兜底链显式列出 CJK 系统字面，避免不同 ROM 落到杂牌黑体。
- **滚动条**：`scrollbar-gutter: stable` + 固定 10px 宽，弹层锁滚动时不产生横向位移。

### 共享主题与主题功能（两端统一）

- **唯一样式来源**：Web（`web/`）与客户端（`clients/desktop/`）不再各写一份样式。两者的 `src/index.css` 都只 `@import "tailwindcss"` + `@import "<相对路径>/theme/theme.css"`，调色板/滚动条/字体/安全区全部来自仓库根的 `theme/` 共享包（与 `ui/` 同级的逻辑共享层）。
- **视觉口径**：统一为客户端一直以来的设计语言——近黑表面（`neutral-950/900/800`）+ emerald 主色 + 低对比中性文字。语义分配见 `theme/themes/reze-dark.css` 顶部注释（`neutral-950` 页面底、`neutral-900` 面板/卡片、`neutral-800` 浮起控件、`emerald-600` 主操作、`*-950/40` 语义提示条底色……）。两端组件用同一套颜色词汇，改色只需改主题文件。
- **主题框架（预留）**：`theme/themes.ts` 是主题注册表（id/展示名/明暗），`theme/ThemeProvider.tsx` 在运行期把 `<html data-theme="<id>">` 设好并持久化到 `localStorage["rezehub.theme"]`，`useTheme()` 暴露当前主题与 `setTheme`。新增主题只需加一个 `theme/themes/<id>.css`（`html[data-theme="<id>"]` 下调色板覆盖）+ 在 `theme.css` 里 `@import` + 在注册表加一条，组件无需改动。目前只注册 `reze-dark` 一个正式主题，两端的设置面板可遍历 `useTheme().themes` 渲染选项。
- **首屏骨架与强制更新窗口**：`web/index.html` 的 `#boot-splash` 与客户端 `index.html` 的强制更新守卫在 JS/CSS 打包产物到达前就要画出来，无法引用主题变量，因此硬编码为与 `reze-dark` 对齐的深色值；`<html data-theme="reze-dark">` 也在这两个入口静态声明，保证首帧不闪浅色。

## 2. 公共数据约定

- REST 基址：`/api/v1`，JSON 采用 `snake_case`，ID 为不透明字符串，时间为 UTC RFC 3339。
- 列表：`{ "items": [...], "next_cursor": "..." }`；`next_cursor: null` 表示结束。筛选变化后丢弃旧游标。
- 错误：`{ "code": "stable_code", "message": "fallback text", "details": {} }`。前端按 `code` 本地化，`message` 仅作后备。
- 上传、提交、审核、发布等重试敏感写操作带 `Idempotency-Key` 请求头。服务端相同 key 与请求内容返回相同结果；不同内容拒绝。
- Web 会话使用安全 Cookie；修改请求附带 CSRF token。客户端令牌放入平台安全存储，不进入网页本地存储。
- 公开 `version_id`、`sha256`、`size_bytes`、ZIP 字节在发布后不可变。删除列表项意味着下架，不意味着删除历史归档。

### 核心 DTO

```json
{
  "mod": {
    "id": "mod_123", "title": "Example", "summary": "...",
    "author": { "id": "user_1", "display_name": "Author" },
    "category": "submod", "tags": ["工具", "绘图"],
    "supported_platforms": ["windows", "android"],
    "mas_version_range": ">=0.12",
    "latest_version_id": "ver_456"
  },
  "version": {
    "id": "ver_456", "mod_id": "mod_123", "version": "1.0.0",
    "state": "published", "size_bytes": 123456,
    "sha256": "64 lowercase hexadecimal characters",
    "release_notes": "...", "dependencies": [
      { "mod_id": "mod_other", "version_range": ">=1.2", "required": true }
    ], "scan_report_id": "scan_789"
  }
}
```

扫描报告须包含 `status`（`pending|running|ready|failed`）、`files`（`source_path,target_path,size_bytes,sha256,kind,warnings`）、`unsupported_paths`、`registrations`（含 `confidence: known|unknown`）、`sprite_identities`、`derived_gifts`、`blockers`、`warnings` 和资源统计。未知静态解析结果不得显示成“安全”。

## 3. Web API 路由

| 方法与路径 | 权限 | 请求/结果 |
| --- | --- | --- |
| `GET /mods` | 公开 | `q,category,platform,tag,cursor,limit`；分页 `ModSummary`。匿名请求不返回带「登录后可见」标签的模组；登录后返回，由前端默认排除 |
| `GET /tags` | 公开 | `{groups:[{name,description,login_required,children:[{name,description}]}],revision}`；站点标签目录（读取失败时前端回退到模组聚合），不缓存。匿名请求里整组受限标签不出现 |
| `GET /mods/{mod_id}` | 公开 | `ModDetail`，含已发布版本摘要；按 id 可读（unlisted），不受标签可见性影响 |
| `GET /mods/{mod_id}/versions/{version_id}` | 公开 | `ModVersion` 与扫描摘要 |
| `GET /versions/{version_id}/download` | 公开 | `{url,expires_at,sha256,size_bytes,delivery_type,node_id,allowed_download_origins,completion_token,fallback_reason?}`；普通包可为外部HTTPS直链，精灵包本地；不缓存描述 |
| `POST /versions/{version_id}/download-complete` | 持一次尝试token | `{completion_token,sha256,size_bytes}`；一小时内当前进程幂等接受客户端完成报告，指标每15秒批量保存；重启使旧token失效；版本报告去重满时429，仅影响报告；直链交付（描述 `delivery_type` 非 `builtin`）的完成回执计入展示用的 `downloads_count`，内置交付的回执只计客户端报告、不重复计下载；不能冒充独立交付审计 |
| `GET /app-update` | 公开 | 应用自更新描述：`{tag_name,version,name,notes,prerelease,published_at,checksum_url,release_url,snapshot_age_seconds,assets:[{name,size_bytes,sha256,delivery_type,node_id,url,expires_at,allowed_download_origins,github_url}]}`；`release_url` 是 GitHub Release 页面（说明加全部资产），即使没有任何镜像资产也会返回，供下载入口兜底；`delivery_type` 只会是 `cloudreve` 或 `github`（无 builtin 字节代理）；仅返回已读回校验的镜像直链；`snapshot_age_seconds` 是服务端快照年龄，超过 30 分钟客户端会再问一次 GitHub；元数据未就绪 `503 app_release_unavailable`，客户端据此回落 GitHub；不缓存 |
| `GET /client-policy` | 公开 | `{server_version,min_client_version,enforced,release_url}`；客户端启动时判断是否强制更新，`min_client_version` 为空串表示未启用；判定在客户端做（见「客户端强制更新策略」）；不缓存 |
| `GET /admin/download-nodes` | 管理员 | 含固定builtin、脱敏节点、共享revision、主密钥配置状态及无外部节点回落提示；无密码/密文/内部对象 |
| `POST /admin/download-nodes` / `PUT /admin/download-nodes/{id}` | 管理员+CSRF+同源 | `{revision,node}`；类型约束能力；秘密仅写，空密码保留；共享设置revision冲突409 |
| `DELETE /admin/download-nodes/{id}` | 管理员+CSRF+同源 | `{revision}`；builtin不可删除，不删除网盘对象 |
| `POST /admin/download-nodes/{id}/test` | 管理员+CSRF+同源 | `{revision}`；认证和目录元数据；不创建临时文件，不证明写权限或大包验收 |
| `POST /admin/download-nodes/{id}/retry-mirrors` | 管理员+CSRF+同源 | `{revision}`；仅重置failed镜像，保留ready对象；节点GET以 `mirror_states`（模组归档）与 `app_asset_states`（应用自更新资产）分别返回当前revision状态数量 |
| `GET /i18n` | 公开 | `{revision,default_language,locales,overrides}`；界面文案覆盖，`ETag` + `no-cache`，`304` 即可用本地缓存 |
| `GET /admin/i18n` | 管理员 | 同上，另含 `coverage`（模组/标签的英文欠账）、`override_bytes`、`override_limit_bytes` |
| `PATCH /admin/i18n` | 管理员+CSRF+同源 | `{revision,edits:[{key,values}]}`；`values:{}` 删除覆盖；整批校验后一次落库，成功递增共享 revision |
| `GET /session` | 登录可选 | `{user,roles,csrf_token}`；未登录 `user:null` |
| `POST /auth/flarum/login` | 公开 | HTTPS；`{identification,password}`；建立会话，密码不回显 |
| `POST /auth/logout` | 登录 | 结束当前会话 |
| `GET /author/mods` / `POST /author/mods` | 作者 | 我的模组；创建草稿 |
| `PATCH /author/mods/{mod_id}` | 作者 | 编辑未发布元数据、依赖 |
| `POST /author/mods/{mod_id}/versions` | 作者 | 创建候选版本及发行说明 |
| `POST /author/versions/{version_id}/archive` | 作者 | `application/zip` 上传，返回扫描任务/报告 ID |
| `POST /author/versions/{version_id}/uploads` | 作者 | 开一个分片续传会话（同指纹复用，返回 `received_bytes` 续传点） |
| `PUT /author/versions/{version_id}/uploads/{upload_id}?offset=` | 作者 | 追加一片；offset 与服务端不符返回 409 `offset_mismatch` |
| `POST /author/versions/{version_id}/uploads/{upload_id}/complete` | 作者 | 扫描并落盘，返回与 `/archive` 相同结构的扫描结果 |
| `GET /author/versions/{version_id}/scan` | 作者 | 完整扫描报告与当前状态 |
| `POST /author/versions/{version_id}/submit` | 作者 | `ready_for_review`；返回 Submission |
| `GET /author/submissions` | 作者 | 提交历史及审核理由 |
| `GET /review/submissions` | 管理员 | `state,page,page_size`；轻量提交摘要及 `total,page,page_size,pending_count` |
| `GET /review/submissions/{id}` | 管理员 | 元数据、ZIP 文件树、扫描报告、历史、`archive_availability` |
| `GET /review/submissions/{id}/archive` | 管理员 | `platform`；返回本机保留的 ZIP（`X-Archive-SHA256`、服务端命名），不中转、不计下载数 |
| `POST /review/submissions/{id}/decision` | 审核员 | `{decision:"approve|reject",reason}`；批准即发布 |
| `POST /review/submissions/{id}/publish` | 审核员 | 仅兼容历史 `approved` 记录的补发 |
| `GET /review/audit` | 管理员 | `page,page_size`；`{items,total,page,page_size}` 审核/下架事件 |
| `POST /admin/users/{id}/roles` | 管理员 | `{roles:["author"|"reviewer"]}`；目标 ID 为 `flarum:<numeric_id>`；显式角色集，空数组撤销附加角色并记录审计；不能通过此接口授予 `admin` |
| `POST /admin/versions/{id}/unpublish` | 管理员 | `{reason}`；可恢复的下架 |
| `POST /author/github-imports` | 作者 | Release URL/asset 标识导入为草稿，并走相同扫描审核 |
| `GET /spritepacks/{mod_id}` | 公开 | 可选 `version_id`；返回 `{sets:[...], version_id}`；版本不匹配返回 409 `sprite_version_changed` |
| `GET /spritepacks/{mod_id}/preview` | 公开 | `set,item` 及可选 `version_id`；返回预览图片 PNG |
| `GET /spritepacks/{mod_id}/download` | 公开 | `sets`（逗号分隔集合 ID）及可选 `version_id`；响应头带 `X-Archive-SHA256`, `X-Version-ID` 与 `Content-Length` |

### 作者专属工作区分页（已实施）

“候选与发布版本”“提交历史”使用 `page,page_size`，默认 1/20、最多 100 条，响应含 `items,total,page,page_size`；空列表和越界回退规则与审核列表一致。工作区界面默认每页 10 条，可切换 20/50 条。“我的模组”改为键集游标窗口，见下条。

- `GET /author/mods` 仅返回当前作者的 `{mod,is_published,has_published_version,has_archived_version,has_pending_review,candidate_version_id}`，不内嵌版本和扫描报告。四个版本派生字段覆盖该模组的全部版本，因此“上传替换包/下架/删除草稿/提交中禁用”等判断不依赖当前窗口；`candidate_version_id` 是可复用的最新可编辑版本（draft/uploaded/rejected/scanning），避免上传时新建重复候选。`has_published_version`（存在已发布版本）与 `has_archived_version`（存在已下架版本）互相独立：一个模组可以同时有一版在线、一版已下架，任何一方为真都不允许“删除草稿模组”，只有两者都为假且未公开才是纯草稿。
- 排序使用模组自身的 `created_at` 严格创建序：新创建的在前，缺失 `created_at` 的历史记录置后，ID 倒序兜底；不再拿“最近版本时间”代理创建时间。创建模组时即写入 `created_at`；更早的数据由一次性脚本 `cmd/backfill-mod-created-at` 回填（取该模组最早的版本/提交时间，无子记录时取回填时刻），重复执行不改变结果。
- 分页为键集游标：请求 `page_size`（默认 20，范围 1–100）与可选 `cursor`，响应 `{items,total,page_size,start,cursor,next_cursor,prev_cursor}`。`cursor` 复现当前窗口（首个窗口为 null），`next_cursor` 末窗为 null，`prev_cursor` 只在首窗为 null——它为空字符串时表示上一窗就是首窗，因此“不在首窗就一定有上一窗”。`start` 只是首行下标、仅供显示，不参与定位。窗口按 `(created_at,ID)` 锚定，多人并发写入时后续窗口既不重复也不跳过数据；代价是前端只能逐窗前进/后退，不能按页码跳转（界面用 `WindowPager` 表达这种翻页，`Pagination` 只用于真页码列表）。
- `focus_mod_id` 定位本人目标模组所在窗口（非本人 ID 忽略），支持创建或从历史修订跳转；它优先于 `cursor`，同时给出时以焦点为准。响应回传该窗口自身的 `cursor`，前端采用后立即清除焦点，之后的刷新与翻页都停在同一个窗口。
- `GET /author/mods/{id}/versions` 仅返回本人模组的当前页版本，附 `scan_reports`（只包含当前页版本的报告）；版本按创建时间、ID 倒序，缺失时间置后；隐藏归档路径和内部 GitHub 下载源。
- `GET /author/submissions` 支持 `state` 筛选；返回本人当前页提交、显示名称、版本号、理由、脱敏快照和 `current_version`，用于历史扫描报告与驳回修订。审核队列与作者历史共用同一套标题/作者/版本号投影，避免两处漂移。

管理员也不能通过作者接口读取其他作者的工作区。前端只在对应标签打开时加载，切换模组重置版本页，旧请求取消并忽略；同一查询的重新加载保留当前窗口内容（`refreshing`）而不回退到加载态，查询本身变化才清空旧数据；操作后刷新当前窗口，每分钟刷新可见窗口。全局上下文不再于登录或定时器中加载整个作者工作区。扫描报告仍可随单页版本/历史返回，因此单个报告很大时仍有详情接口拆分空间。本次不改变内存目录存储。

### 审核列表分页（已实施）

`GET /review/submissions` 和 `GET /review/audit` 使用页码响应 `{items,total,page,page_size}`，不使用公共目录的游标结构。`page` 默认 1；`page_size` 默认 20，范围 1–100；非法、空或重复的分页参数返回 400 `validation_failed`。提交列表另返回跨筛选的 `pending_count`（所有 `ready_for_review` 提交数）。`state` 可省略或为 `all,ready_for_review,approved,rejected,published`，未知值返回 400。

两种列表按创建/事件时间倒序、ID 倒序打破同时间并列。提交摘要包含 `id,mod_id,version_id,author_id,state,created_at,mod_title,author_name,version_str,category`；不携带版本快照、扫描报告或文件树，选中后请求详情。不存在对应模组/版本时，摘要使用 ID 作为显示值；有提交版本快照时使用快照版本号。

越界页码回到当前末页，空列表返回 `items:[],total:0,page:1`。审核结果可能改变筛选数量，前端以服务端返回的有效页为准。分页请求相互独立，不提供跨请求的历史快照；并发新增可能改变页边界。切换页码/筛选时取消并忽略旧请求，加载失败保留重试入口，审核成功后重新查询当前页与计数（同一查询的重新加载保留当前内容、只标记为 `refreshing`），失败保留理由。审核数据只在打开工作台时加载，审计只在打开对应标签时加载。

当前存储以进程内目录为查询源；本次限制响应大小、摘要构造与前端渲染，不改变目录整体载入方式。筛选、总数和排序仍在内存执行，后续存储规模增长时应在存储层承接查询。

### 审核归档下载（已实施）

`GET /review/submissions/{submission_id}/archive` 仅限管理员，返回该提交当前版本存放在本机的 ZIP。分平台版本的 `platform=windows|android` 必填，缺省返回 400 `platform_required`，该版本不提供的平台返回 404 `platform_not_found`；单归档版本与公共下载一致，给出任意受支持平台都视为同一份字节。响应为 `application/zip`，带 `Content-Length`、`X-Archive-SHA256`（服务端记录的哈希）、`X-Version-ID`，分平台时另有 `X-Archive-Platform`，文件名由服务端在 `Content-Disposition` 中给出，并带 `Cache-Control: no-store`（未发布字节不留在共享缓存里）。

只提供本机保留的字节，不以 GitHub 中转替代：审核要核对的是扫描报告所描述的那份归档，而不是上游现在的内容。该下载不计入目录下载数（那是读者行为）。已驳回提交展示冻结快照、版本被删除时提交仍在，这两种情况都没有可证明属于页面所示版本的字节，返回 404 `archive_not_found`。

审核详情 `GET /review/submissions/{id}` 为此增加 `archive_availability: {shared, platforms}`：单归档版本看 `shared`，分平台版本从 `platforms` 里读实际存在的构建。工作台据此渲染下载按钮，不可用时置灰并说明原因，不给出注定失败的入口；浏览器端在保存前按 `X-Archive-SHA256` 与字节数复核，不一致即丢弃这次下载。

路径是目标契约，后端实现时若有调整，须同步 OpenAPI 与本文，再交给前端。

## 4. 客户端 Go 绑定契约

下列绑定面向 Wails v3，Windows 与 Android 使用相同业务 DTO。Windows 目录选择、Android 固定根目录校验与权限查询、平台文件读写由各自适配器完成。

深链与分享相关的三个绑定（均已实施）：

| 绑定调用 | 输入 | 输出 |
| --- | --- | --- |
| `TakePendingModLink` | 无 | `string`。领走「页面就绪前到达」的深链 mod id，取走即清空（一次点击只打开一次详情，刷新页面不再跳）。浏览器调试模式下恒为空串 |
| `ClipboardModLink` | 无 | `string`。剪贴板文本是一条站内 mod 链接时返回其 mod id，否则空串。前端只在启动后、窗口获得焦点与应用回到前台（`submodhub:app_foreground` 事件）时各调一次；读不到剪贴板不报错，返回空串 |
| `ModShareLink` | `mod_id` | `string`。可直接粘贴到浏览器的分享链接；id 形状不合法返回 `invalid_mod_id`。规则与 Web `modShareURL` 同源，客户端分享的链接也能被自己识别 |

另外两个非绑定的前端约定：深链实时投递用事件名 `submodhub:deep_link`（Go 侧 `DeepLinkEventName`，载荷 `{mod_id}`；Android 原生层载荷是原始链接 `{url}`，由前端用 `modIDFromLink` 解析）；Android 冷启动时原生层还会把链接写进 `window.__submodhubDeepLink`，前端通过 `TakeNativeDeepLinkURL()` 读走并清空。

Windows 侧 `rezehub` 协议由客户端启动时自写 `HKCU\Software\Classes\rezehub`（免管理员、幂等，程序移动后自动指向新位置）；因 CI 只产 exe 不跑 NSIS，这条自愈路径才是发布版本的实际生效路径，安装器里的同名声明只是将来启用 NSIS 时的对齐。

| 绑定调用 | 输入 | 输出 |
| --- | --- | --- |
| `ListInstallations` | 无 | `Installation[]`，含 `id,label,platform,path_hint,permission_state,mas_version`；`mas_version` 取自 `game/masrun`（MAS 在 splash 阶段写入的单行 `config.name|config.version`，每次启动重写，取最后一个竖线之后的版本段）。文件不存在（从未运行过 MAS）、不是普通文件、不可读或内容无法识别时返回空串，客户端一律显示「未检测」；版本随每次实例重扫更新，重扫时机为启动、切换实例、手动「重新检查」与窗口重新获得焦点 |
| `GetAndroidStorageAccess` | 无 | `{state:"granted|denied|unsupported",root:"/storage/emulated/0/MAS/",game_path:"/storage/emulated/0/MAS/game"}`；每次调用查询系统授权，不使用缓存判断 |
| `RequestAndroidStorageAccess` | 无 | 打开本应用“所有文件访问权限”系统设置页；返回 `{opened:true}` 只表示设置页已打开，不表示已授权 |
| `DiscoverInstallations` / `SelectInstallation` | 平台选择结果 | Windows 为验证后的选择结果；Android 只验证固定 MAS 根目录，未授权返回 `permission_lost`，无效目录返回 `invalid_mas_root` |
| `RefreshCatalog` / `GetMod` | 筛选/ID | 与 Web 公共 DTO 一致 |
| `DownloadVersion` | `version_id` | `operation_id`；校验下载大小与哈希 |
| `PreviewInstall` / `PreviewUpdate` / `PreviewUninstall` | 安装实例、版本 | `Plan`；无文件写入 |
| GetPriorityOverview | 安装实例 | PriorityOverview：只读权威模组列表、优先级、生效/覆盖/总文件数统计及全部多模组共享冲突路径与当前赢家 |
| PreviewPriority | 实例、mod_id -> priority | PlanResult：只读预览受影响的覆盖路径、赢家切换、同哈希归属说明与阻断项；不写盘 |
| ExecutePlan / ApplyPlan | plan_id | operation_id,status：事务应用优先级与文件写盘，原子同步更新 manifest 与 installed-archives |
| `ListInstalled` | 安装实例 | 托管版本、未托管检测结果、更新状态 |
| `ListInstalledModFiles` | `installation_id, mod_id` [, `cursor, limit`] | `InstalledFileList`：只读文件清单、哈希、生效状态、外部漂移标志与统计摘要；不读取文件内容，不修改状态 |
| `ListOperations` / `GetOperation` | 实例/操作 ID | 阶段、逐文件进度、阻断信息与恢复选项 |
| `LaunchMASInstance` | 实例 ID | 启动该实例根目录下的 `DDLC.exe`；实例存在非终态事务时返回 `transaction_in_progress` 且不启动进程 |
| `RecoverOperation` | 操作 ID | `operation_id,status` |

事务诊断的展示归属：`ListOperations` / `GetOperation` 返回的全部字段（阶段、进度、恢复材料、冲突路径、期望/实测哈希、错误代号与详情、时间戳）在客户端“事务详情”弹窗内展示并可整份复制；客户端不提供文件导出入口。

`Plan` 至少包含 `plan_id,kind,installation_id,mod_id,version_id,expires_at,dependency_blockers,semantic_blockers,changes,backups_required,bytes_required,warnings`。对于 `spritepack`，包含 `sprite_set_ids,sprite_selection_hash,selected_sprite_set_count` 以及变更上下文 `sprite_selection_context`。每条 `change` 含 `target_path,action,previous_owner,next_owner,previous_hash,next_hash,reason`。只在阻断项为空、权限有效且 MAS 未运行时允许确认。

**精灵包选择最终状态语义**：客户端的套装勾选表示“应用后最终安装的集合”，不是本次增量下载清单。若已安装 A，追加 B 须保持 A 勾选并勾选 B（提交 A+B）；若仅勾选 B，则应用后 A 将被卸载；若取消勾选全部套装，操作路由至“卸载此精灵包”。首次安装默认全选；已有可验证安装默认仅勾选已安装集合；未知旧记录默认零选且须确认替换风险。若存在移除已安装套装、版本缺失集合或未知旧记录替换，预览弹窗要求用户显式勾选“我确认应用后将卸载未保留的已安装套装”方可执行写入。下载 ZIP 行为独立于安装状态，不支持零集合下载。

journal 事务阶段为 `planned -> prepared -> applying -> committing -> committed`，客户端将其映射为 `planned | recoverable | committed | rolled_back | needs_manual_recovery`（`recoverable` 覆盖 prepared/applying/committing）。除此之外只保留一个客户端本地哨兵 `query_failed`：执行已结束但后端状态查询失败，结果未知，后端永远不会返回该值；客户端不得再自造其他“看起来像后端状态”的值（原先的 `downloading / scanning / backed_up / writing / blocked / rolling_back / unknown` 已退役）。前端必须能在重启后通过 `operation_id` 重连状态。进度事件可优化体验，但持久化的 `GetOperation` 是权威来源。

**事务进行时不得启动游戏**：任一事务未到达终态（journal 处于 `planned/prepared/applying/committing`）时，`LaunchMASInstance` 返回 `transaction_in_progress` 且不创建游戏进程，避免 Ren'Py 启动加载、锁定正在被原子替换或回滚的文件。客户端据此把启动入口置灰：`operations` 中存在 `planned`/`recoverable`，或正在执行安全回滚时禁用，并在标题栏与按钮 Tooltip 说明原因与解除条件。前端判断只用于即时反馈与可及性说明，后端按 journal 独立复核，不依赖前端状态是否及时刷新。`needs_manual_recovery` 属终态，不阻止启动（其剩余工作是一次显式回滚，把用户锁在游戏之外只会抬高恢复门槛）。

## 5. 状态机与错误展示

候选版本：`draft -> uploaded -> scanning -> ready_for_review -> published`。批准直接进入 `published`；历史 `approved` 记录仍可补发。扫描失败回到可修改草稿并附原因；审核驳回为 `rejected`，作者从该候选修订后重新提交。下架为独立公开可见性状态，不回写 ZIP。

| 错误码 | 前端动作 |
| --- | --- |
| `unauthenticated`, `forbidden` | 提示登录或权限不足，刷新角色 |
| `validation_failed`, `invalid_archive`, `unsupported_path`, `scan_limit_exceeded` | 定位表单字段或 ZIP 扫描报告 |
| `invalid_transition`, `idempotency_conflict` | 刷新提交状态，避免重复提交 |
| `dependency_missing`, `version_incompatible`, `semantic_conflict` | 阻断安装，展示受影响模组/文件 |
| `sprite_version_changed` | 精灵包已发布版本变更或下架，阻断旧集合选择并引导重新加载集合清单 |
| `invalid_selection` | 精灵包集合选择无效（空选择、重复或未知集合 ID），要求重新选择 |
| `archive_not_installable` | 归档里没有任何可安装的 MAS 路径：不是子模组包（常见于 GitHub 源码包 zipball 的 `mod/` 布局）。不得提示重试，应说明「这份归档不含可安装内容」，并让用户换版本或联系作者重新发版 |
| `permission_lost`, `invalid_mas_root` | Android 前者打开系统“所有文件访问权限”页并在返回后刷新，后者报告固定 MAS 根目录无效；Windows 可重新选择目录 |
| `not_found`, `manifest_corrupt` | 提示模组未安装或 manifest 损坏，不伪装成空文件；已安装视图的托管列表与未托管扫描共用该码，不得只让其中一半降级显示。`manifest_corrupt` 是**不可自愈**态：刷新与重新扫描都会再次失败，因此文案必须给出账本路径（`.submodhub/state/manifest.json`）并说明只能人工修复或重建账本，不得只写「请重新扫描」 |
| `game_running`, `insufficient_space` | 停止写入，说明可恢复条件 |
| `transaction_in_progress` | 启动游戏被进行中的事务阻止：启动入口保持置灰并说明「等待事务提交或回滚完成」，不按普通启动失败处理，也不引导重试 |
| `external_change` | 展示路径及预期/当前哈希，禁止自动覆盖 |
| `operation_recoverable`, `backup_missing` | 进入恢复流程或报告无法自动恢复的原因 |
| `offline` | 请求无法到达服务器：目录显示独立的“加载失败”状态并提供重新加载入口，不读取本地目录快照；下载同样不保存归档，安装仅限已验证的本地 ZIP |
| `archive_not_found`, `platform_required`, `platform_not_found` | 审核归档不可下载：前者说明服务端没有该版本的归档字节（版本已删除或只剩驳回快照），后两者要求先在页面上选择该版本提供的平台。不当作网络错误重试，也不退回公共归档接口猜地址 |
| `download_hash_mismatch`, `download_size_mismatch`, `download_expired`, `download_too_large`, `crypto_unavailable` | 下载失败时不保存归档；可重试获取新描述符，安装仅限已验证的本地 ZIP |

页面/客户端至少提供这些可设计状态：加载中、加载失败、空目录、无搜索结果、未登录、权限不足、上传中、扫描中、扫描警告、扫描阻断、审核中、驳回、下架、未授权目录、权限撤销、游戏运行中、外部文件冲突、依赖缺失、操作可恢复、回滚完成。错误状态的操作入口应对应上表，不使用模糊的“重试”覆盖所有情况。

## 6. 验收旅程与交付边界

1. 访客搜索模组，查看兼容性和版本，获取带 SHA-256 的下载描述符。
2. 作者登录、建草稿、上传旧式 ZIP、查看扫描报告、提交；审核员批准并发布；公开详情显示不可变版本。
3. Windows 用户选择 MAS 目录；Android 用户在系统设置授予“所有文件访问权限”并验证固定 MAS 根目录。双方预览覆盖和依赖、安装、调整优先级、更新、卸载，并在中断后恢复。Android 须用真实设备验证授权、拒绝、撤销与重启后的状态。
4. 手工修改已安装文件后再次操作，客户端以 `external_change` 暂停，不覆盖用户文件。

本文是前端设计输入，不是 UI 实现或已通过的发布验收。前端设计稿应覆盖 Web 与双平台客户端的全部视图和上述关键状态。

## 6. GitHub Releases 源模式契约扩展

### 模组源配置与同步状态字段
在模组元数据对象（`ModSummary`）中，扩展以下源管理字段：
- `source_type`: `local`（默认，站内创建候选版本）或 `github_releases`（由外部 Release 自动同步）。
- `github_owner`: GitHub 组织或用户坐标。
- `github_repo`: GitHub 仓库名称。
- `github_asset_regex`: RE2 正则表达式，匹配 Release 资产中的 `.zip` 文件名。分平台模式（`github_platform_assets` 非空）下不参与匹配。
- `github_source_code`: 布尔值，当 Release 未提供匹配的资产文件时，是否允许自动使用 Release 源码包 (`zipball_url`)。分平台模式下不生效。
- `github_last_sync_at`: 最近一次同步时间（仅作者工作台与管理端可见，公开目录自动脱敏）。
- `github_last_sync_error`: 最近一次同步非致命错误描述（仅作者工作台与管理端可见）。
- `github_last_release_id`: 最近处理的 GitHub Release ID（仅作者工作台与管理端可见）。
- `github_release_failures`: 已记录为“重试也没有意义”的 Release 资产数组 `[{ release_id, tag, asset_id, asset_name, asset_size, kind, limit_bytes?, reason, recorded_at }]`，`kind` 为 `too_large`（声明大小超过上限，未下载）或 `rejected`（字节无法存储或扫描）。命中记录的 Release 在同步时不再下载，仍以失败条目显示在同步结果中；强制同步会忽略该记录。同一模组攒到 2 条 `rejected` 后自动同步只对「更新的 Release」或「换过资产的 Release」再试，从未尝试过的历史版本跳过（`automatic sync paused` 条目），直到作者更新为止。公开目录自动脱敏。
- `github_platform_assets`: 可选的分平台资产规则数组 `[{ "platform": "windows" | "android", "regex": "...", "source_code": false }]`。**非空时分平台分发**：每个平台用自己的 RE2 正则匹配同一次 Release 里的资产，`github_asset_regex` 与 `github_source_code` 不再参与匹配。空数组/省略即回到「全平台共用同一个文件」的现行为，因此该字段可以显式传 `[]` 表示“关掉分平台”。非空时该模组的同步不复用 Release 列表 ETag（见下文「下载与描述符」末条）。

### 分平台资产（GitHub Releases）
两种分发方式二选一，不存在混用：

| 方式 | 配置 | 一次 Release 的匹配结果 |
| --- | --- | --- |
| 全平台共用（默认） | `github_asset_regex`（+ `github_source_code` 兜底） | 一个文件，所有平台下载同一份 |
| 分平台 | `github_platform_assets`（`windows`、`android` 至少一条） | 每个已配置平台各一份文件，未配置的平台没有文件 |

约束与前端必读项：
- **默认互通规则：没有 `platform_assets` 的版本视为全平台兼容。** 它只有一份归档，`windows`/`android`/桌面各平台安装的都是同一份字节，因此下载时不带平台、或带任意已知平台都等价；前端与客户端不得因「缺平台文件」把这种版本判为不可安装，也不要为它展示平台选择器或要求用户先选平台。只有 `platform_assets` 非空的版本才有「这份包属于哪个平台」的问题。
- 分平台至少要给出一条规则（`windows` 或 `android`），可以只支持其中一个平台：只配置一个平台就表示该模组只支持该平台，另一个平台不会产出下载。**服务端以 `github_platform_assets` 是否为空区分模式**：空数组/省略就是共用文件（与共用正则一起校验），不会报「缺少平台」；「至少一个平台」由作者工作台在提交前拦截（该项只有表单校验，API 客户端按空数组即共用模式处理）。
- **`supported_platforms` 由服务端按源配置派生，不照抄请求体**：有生效的分平台规则时就是规则里的平台；GitHub 共用文件或清单模式（一个归档服务所有平台）时固定为 `windows` + `android`，切回共用文件不会留下上一次收窄的值；本地源保存作者声明的集合，但会先按「分平台归档」一节校验并归一（非空、去重、固定顺序）。
- 每条规则要么有 `regex`，要么 `source_code: true`（该平台允许用 Release 源码包兜底）；两者都空返回 400。
- **整条 Release 原子生效**：任一**已配置**平台没匹配到资产时，这次 Release 整体跳过并记录同步错误（错误里列出缺失的资产名），不会只发布一半平台。前端必须把这一点写进代价文案。
- 源码包兜底的平台**与资产平台一样落盘**：它有真实的 `archive_path`/`size_bytes`/`sha256`，可以正常下载，只是 `asset_name` 记录的是 `<tag>-source.zip` 这一来源名。
- 单一版本内的形状互斥：一个版本要么是「一个文件覆盖全平台」（`sha256`/`size_bytes` 为版本级值），要么是「每个平台一个文件」（版本级 `sha256`/`size_bytes` 为空，真实值在 `platform_assets`）。上传时混用会返回 409 `archive_shape_conflict`。
- 只出一个平台的版本（`platform_assets` 恰好一条）不需要用户选择：那份归档就是该平台的包，前端可以直接按它请求，这不属于「替用户猜平台」。

### 接口定义
- `PATCH /api/v1/author/mods/{id}/source`：更新模组的源配置。鉴权要求作者或管理员。校验 owner/repo 格式及 asset regex 语法，保存后清空上次同步错误。接受 `github_platform_assets`（分平台，此时 `github_asset_regex` 可留空；传 `[]` 回到共用文件）。切换 owner/repo/分平台规则会清空 ETag。
- `POST /api/v1/author/mods/{id}/github-sync`：手动触发立即同步（强制回源，忽略 ETag 缓存）。返回 `{ mod_id, synced_at, created, skipped, failed, items: [...] }` 汇总。

### 分平台归档（本站上传源）
`POST /api/v1/author/versions/{id}/archive?platform=windows|android`：为该版本上传**一个平台**的归档。
- 作者工作台在版本**还没有任何归档**时先选这个版本的出包形状：`全平台共用一个包` 或 `按平台分别上传`；形状一旦落盘就不能换（混用返回 409 `archive_shape_conflict`），所以已上传的版本只保留「按已有形状重新上传」。分平台时上传按钮按模组声明的发布平台逐个出现。
- 本站上传模组的 `supported_platforms` 由作者在新建/编辑模组时确定，用的是与 GitHub 源同一个「发行平台」开关：**全平台兼容**（默认，固定为 Windows + Android）或**按平台适配**（展开 Windows / Android 勾选，至少一个；GitHub 源仍由分平台规则派生）。服务端对本地源校验并归一化这个集合：未知平台、重复项与显式空集合返回 400 `validation_failed`，大小写与别名归一成 `windows`/`android` 并按固定顺序保存；创建时**缺省**该字段按历史默认记为两个平台，编辑时缺省则保留原声明（只改元数据的编辑不会清空它）。目录展示与平台筛选都据此。
- `POST /api/v1/author/versions/{id}/submit` 除要求每个已上传平台都有归档与报告外，还要求**分平台版本覆盖模组声明的全部平台**：缺少时返回 409 `archive_required` 并列出缺失平台。否则目录会向没有归档的平台展示一个下载必然 404 的版本。审核通过（`decision=approve`）与批准后发布（`.../publish`）会**再次**执行同一条覆盖校验：声明可能在提交后才被放宽，提交闸门也不能追溯此前的提交，因此上线前必须重新确认，失败同样是 409 `archive_required` 且不改动提交状态。
- 不带 `platform` 时行为不变（单一归档覆盖全平台）。
- 目标版本已经是另一形状时返回 409 `archive_shape_conflict`；未知平台返回 400 `unsupported_platform`。
- 文件名里出现的平台标记必须与 `platform` 一致（`-`/`_`/`.`/空格/`/`/`\\` 视为分隔符，`.apk`/`.exe` 也参与推断），否则返回 400 `platform_mismatch`。
- 归档一个可安装文件都扫不出来时上传直接失败（400 `invalid_archive`，原因含 `no installable MAS path`），字节不落盘、不写报告；详见下文「归档可安装性」。前端应把这条当作「这份 ZIP 不是子模组包」处理，而不是提示重试。
- 响应额外返回 `platform` 与该版本当前完整的 `platform_assets`；扫描报告按平台区分（`scan_<version>-<platform>`，单一归档的版本仍是 `scan_<version>`）。服务端在每次上传后**只写本次上传平台自己的报告键**，版本摘要的 `scan_report_id` 因此固定指向「版本实际拥有的、按 `windows`→`android` 顺序排在最前的那个平台」，与最后一次上传的是哪个平台无关；重传 android 不会改动 windows 的报告。删除版本或退役版本会同时清掉该版本名下的**全部**平台报告键。
- `POST /api/v1/author/versions/{id}/submit` 要求每个已声明的平台都有归档**且都有各自的扫描报告**；归档缺失返回 409 `archive_required`，扫描报告缺失返回 409 `scan_required`，两者都在消息里列出缺失平台。
- 审核页按平台逐个展示报告：`GET /review/submissions/{id}` 额外返回 `scan_reports`（该版本名下的**全部**报告，键与上传时一致：`scan_<version>` 或 `scan_<version>-<platform>`），审核台据此为每个平台渲染一份，默认落在版本摘要平台；`scan_report` 仍保留为摘要平台那一份。缺少某平台报告时审核台显式提示「无法核对这个平台的文件变化」，而不是显示成 0 个文件。
- 「文件变化」是**与上一个版本的差异**，不是本次提交自己的文件清单：同一响应里返回 `file_diffs`（键与 `scan_reports` 一致：`scan_<version>` 或 `scan_<version>-<platform>`），每项为 `{platform, baseline_version_id, baseline_version, baseline_report_missing?, added[], removed[], modified[]}`，条目形如 `{source, target, class, size, previous_sha256?, previous_size?}`。基线取该模组**已发布**的上一版本：优先 `latest_version_id`，它为空、指向被审版本本身或不是已发布状态时退回按版本号数值序（`compareVersionLabels`）最高的已发布版本；顶层另有 `baseline_version` 返回该记录（首个版本时该字段缺省）。比对**只按安装目标 `target`**：`added` 是本次独有的目标，`removed` 是基线独有的目标，`modified` 是同一目标但 `sha256`/`size`/`class` 有变（重打包换目录不算变化，`source` 不参与判定）。三种空态必须区分：首版（无 `baseline_version_id`，不做变化判定）、基线报告已被退役清掉（`baseline_report_missing: true`，变化未知，不等于「没变化」）、以及真正无差异（三个数组皆空且有基线）。
- 逐文件的**具体内容变化**走独立接口 `GET /review/submissions/{id}/file-diff?target=<target>[&platform=windows|android]`（管理员）：服务端打开被审版本与其基线各自存储的 ZIP，按 `target` 找到两边条目，返回 `{target, class, change: added|removed|modified, status, added, removed, truncated?, whole_file?, hunks[]{header, old_start, old_lines, new_start, new_lines, rows[]{kind: context|added|removed, old_line?, new_line?, text}}}`，`header` 就是 `@@ -a,b +c,d @@` 的统一 diff 头部，行号与正文由服务端算好、前端不复算。`status` 必须被如实呈现，五种取值互不等价：`text`（有行可比）、`identical`（字节变了但行完全一致，例如只换了换行符/编码）、`binary`（二进制/媒体/`.pyc`，没有可读行）、`too_large`（单边超过 1 MiB，逐行比对不在页面上做）、`unavailable`（该侧 ZIP 已不在服务器或基线报告已退役——**变化未知，不等于「没变化」**）。`removed` 目标同样可查：被删掉的脚本正是最该读的变化。服务端最多返回 400 行并置 `truncated: true`，但 `added`/`removed` 仍是被裁掉之前的**全量行数**，所以折叠与截断只能省掉正文，不能改动计数。请求的 `target` 必须在被审版本或其基线里存在，否则 404；不带 `platform` 时按该版本摘要平台解析（分平台版本不会拿另一个平台的字节来比）。
- `GET /author/mods/{id}/versions` 的 `scan_reports` 同样包含当前页每个版本的**全部**平台报告。
- 残余限制：已发布版本被新的分平台版本替换时（spritepack 替换路径），旧版本连同它名下的全部报告一起删除，`scan_report_snapshot` 只保留摘要平台那一份，其余平台只剩 `version_snapshot.platform_assets` 里的哈希与大小。驳回不会删报告，被驳回版本的各平台报告仍可从 `scan_reports` 查阅。

### 分片续传上传（作者工作台）
`POST /author/versions/{id}/archive` 仍保留为一次性上传；工作台改走分片续传，让弹窗能报出真实进度，并在断线/刷新后接着传。
- `POST /api/v1/author/versions/{id}/uploads`：请求 `{filename, size_bytes, platform?}`，返回 `{upload_id, received_bytes, size_bytes, chunk_size, expires_at}`。**同一个指纹**（版本 + 平台 + 文件名 + 字节数）重复请求返回原会话与已收字节数（200），这就是刷新页面后能续传的依据；新建返回 201。已发布/审核中版本返回 409 `immutable_version`，形状冲突返回 409 `archive_shape_conflict`，非 `.zip` 或平台名不符返回 400 `invalid_archive`/`platform_mismatch`，与一次性上传同规则。
- `PUT .../uploads/{upload_id}?offset=N`：原始字节（`application/octet-stream`，每片自带 `Content-Length`，上限为服务端给的 `chunk_size`，当前 8 MiB）。`offset` 必须等于 `received_bytes`，否则返回 409 `offset_mismatch` 并在响应体带真实的 `received_bytes`/`size_bytes` —— 客户端据此重同步，而不是猜；重发的同一片不会被重复追加。越过 `size_bytes` 返回 400 `invalid_upload`。
- `GET .../uploads/{upload_id}`：查当前 `received_bytes`（断点位置）。`DELETE` 丢弃已传字节（对应界面上的「取消上传」，与断线不同：取消后再传要从头开始）。会话 24 小时无新字节过期，过期会话在下次开会话时清理。
- `POST .../uploads/{upload_id}/complete`：字节齐全才会扫描落盘，走与一次性上传**完全相同**的落盘与记录代码（哈希、报告键、形状、`archive_shape_conflict`、可安装性校验都不变）；字节不齐返回 409 `upload_incomplete`（带 `received_bytes`）。
- 界面契约：上传弹窗展示**累计**字节数、百分比、近期速率与剩余时间，进度条带 `role="progressbar"`/`aria-valuenow`；上传完成后切换到「正在扫描内容」的不可定进度态。累计进度 = 服务端已确认的 `received_bytes` + 当前这一片已发出的字节，因此进度在分片内部也是连续推进的，不是每 8 MiB 跳一格：分片请求走 `XMLHttpRequest` 的 `upload.onprogress`（`fetch()` 不暴露上传进度），百分比保留一位小数。重试或重同步只允许让进度前进，不回退。中途失败保留已传字节，弹窗给「继续上传」（同一文件自动从 `received_bytes` 续传）与「关闭」，不给会导致重头再传的模糊「重试」；「取消上传」明确丢弃已传字节。重试敏感写仍按第 52 行约定带 `Idempotency-Key`，分片追加本身以 offset 保证幂等。

### 归档可安装性（服务端与客户端共同的底线）
- 扫描出的**可安装文件数为 0** 的归档不是子模组包，而是源码树或下错的包（GitHub 源码包 `zipball` 的 `mod/`、`doc/` 布局就属于这一类）。这类归档在 `POST /author/versions/{id}/archive` 与 GitHub 同步导入时都会被拒绝：前者返回 400 `invalid_archive`，原因里带 `no installable MAS path` 与最多三条未识别条目；后者在同步结果里记为 `failed`，**不创建版本**（`AutoPublish` 也不放行，因为放行的结果是一个安装 0 个文件的已发布版本）。字节不会落盘。
- 判定只看「有没有可安装文件」，不看「有没有未识别条目」：带真实 `game/Submods/...` 文件、同时又夹带 `docs/` 之类多余目录的归档照常通过，多余条目只进 `unsupported`。
- 客户端对应底线：`PreviewArchive` 遇到可安装文件为 0 的归档直接返回 `archive_not_installable`，不产出 0 条 action 的空计划（空计划会「成功」提交且不写任何文件）；有可安装文件但存在被丢弃条目的，把未识别路径作为 `package_unsupported` 风险返回，计划确认前必须显式勾选知晓。
- 反向的一条同等重要的底线：扫描器只按**布局**判包，不按打包工具判包。Windows 打的 ZIP 会把分隔符写成 `\`（`game\Submods\x.rpy`），也会带 `game\Submods\` 这样的纯目录条目；这类包是完全合法的发布包（真实案例：mas-outfit 的 `outfit-selector-*.zip`），必须照常安装，目录条目不算「未识别文件」。实现上扫描期统一把分隔符归一成 `/` 再校验与映射（穿越、绝对路径、设备名仍然照旧被拒），而 `File.source` 保留归档里的原始拼写，因为客户端要按原始条目名开流。曾被判成 `invalid ZIP path "game\\Submods\\"` 而整包拒收的版本，修好后需要重跑一次同步才会重新导入。
- 另有两种**必须照常接受**的合法形状，判包逻辑不得把它们当畸形包：（a）整个 ZIP 只包一层文件夹、脚本直接在文件夹顶层（`AI_submod/monikai_actions.rpy`），相当于「把该文件夹丢进 `game/Submods/`」，映射成 `Submods/AI_submod/…`；GitHub 源码包的包装目录（`repo-bfbe30c/`、`repo-master/`）不算这一类。（b）归档里同时带 `game/Submods/...` 与非 MAS 杂项（`docs/`、`.gitignore`），照常安装、杂项只进 `unsupported`。

### 下载与描述符
`GET /api/v1/versions/{id}/download` 与 `GET /api/v1/archives/{id}` 都接受 `?platform=windows|android`。同一个查询参数在两种版本形状下语义不同，客户端必须按此实现：

| 版本形状 | 不带 `platform` | `platform=windows` / `android` | `platform=<其他名字>` |
| --- | --- | --- | --- |
| 无 `platform_assets`（默认，**全平台兼容**） | 正常下发该共用文件 | **等价于不带**：共用文件服务所有平台，描述符不带 `platform`、URL 不追加参数 | 404 `platform_not_found` |
| 分平台，只出一个平台 | 400 `platform_required` | 只有声明的那一个平台可下载，另一个返回 404 | 404 `platform_not_found` |
| 分平台，出多个平台 | 400 `platform_required` | 下发该平台的文件，描述符带 `platform` | 404 `platform_not_found` |

- 第一行的规则就是**「没分平台即全平台兼容」**：Android 与 Windows 桌面客户端**无条件**按自身平台请求，若把「共用文件 + 指定平台」判为错误，所有历史单文件版本都会在客户端失联；同理，前端不要为这类版本渲染平台选择器，也不要要求用户先选平台。
- 分平台版本没有默认包，因此省略 `platform` 一律 400；只出一个平台的版本由界面直接按那一个平台请求（见上文「只出一个平台的版本」），而不是让用户二选一。
- 描述符的 `platform` 字段表示「本次解析到某个平台文件」，**只在分平台版本上出现**；单文件版本的响应里没有该字段，客户端据此不要做平台比对（`desc.platform != "" && desc.platform != 本机平台` 才拒绝）。
- `sha256`/`size_bytes` 始终是**本次下发字节**的真实值：单文件版本为版本级值，分平台版本为选中平台的值。
- 「不是平台的名字」（如 `linux`）在任何形状下都返回 404 `platform_not_found`：契约只描述 `windows`/`android`，不猜测别名（`Windows`、`安卓` 由服务端归一化后仍属已知平台）。
- `GET /api/v1/archives/{id}` 对**无 `platform_assets` 的版本**忽略 `platform`（直接回传共用字节），因为它只负责把已解析的字节送出；平台解析的唯一决策点是描述符。分平台版本在该端点上仍必须给平台。
- 客户端必须校验响应里的 `platform` 与本机一致，不一致时拒绝安装（桌面/Android 客户端已按 `downloadPlatform()` 实现）。
- 目前只有 Windows 桌面与 Android 两个平台有专用包，因此只有这两种构建会带 `platform` 请求；若将来出现 macOS/Linux 桌面构建，它没有专用包，只能下载全平台兼容版本，遇到分平台版本会得到 400 `platform_required` —— 这是如实拒绝，不是缺陷。
- 公开目录里的 `platform_assets` 只含 `platform`/`size_bytes`/`sha256`/`asset_name`，**永不暴露 `archive_path`**。
- 服务端镜像（Cloudreve）不为分平台版本建立镜像记录；`github_relay` 仍可按平台工作。下载回执绑定的是解析后的平台字节，因此平台文件变化后旧回执自动失效。
- `github_platform_assets` 非空的模组不复用 Release 列表 ETag：切换分平台规则时必须重新读取资产列表，否则旧缓存会让按新规则尚未导入的 Release 永久不可见。

### 版本发现方式（前端必读）
`GET /api/v1/mods/{id}` 与作者工作台列表加载会在胶水层按 `GITHUB_SYNC_MAX_AGE`（默认 60 分钟）异步触发一次回源（每页最多 3 个模组、同一模组单飞），页面响应不被阻塞；后台巡检每分钟把过期模组补一遍。

作者在“新建模组 / 编辑模组”的 GitHub 分段中必须能选择两种发现方式，默认选中**发版通知**，并**如实展示代价**：
- **站内按需抓取**：无需任何额外文件；更新最多延迟约 `GITHUB_SYNC_MAX_AGE`，有人打开该模组时立即补抓，无人访问时由后台巡检兜底。它始终在后台运行，取消选中「发版通知」只是不再生成 Action 文件，不是关掉它。
- **发版通知（推荐，默认）**：作者把生成好的 `.github/workflows/rezehub-notify.yml` 放进仓库，Release 发布后几秒内即触发检查。这只是仓库侧的 Action，**不是站内设置**，没有对应字段需要提交；正则随生成的文件一起走。源码包分配模式（无文件名正则、只开 `source_code` 兜底）同样必须能生成并复制这份文件：规则里带 `shared_source_code` / `windows_source_code` / `android_source_code` 标记，正文换成源码包说明。

另有每 6 小时一次的版本自查：读取仓库已发布 Release 中版本最高的 tag，只有高于站内版本才触发同步，因此不装 Action 也不会漏更新。

相关接口：
- `GET /api/v1/author/mods/{id}/github-workflow`：返回该模组的发布通知工作流（作者或管理员）。响应 `{ mod_id, path, owner, repo, rules, content, notify_url }`；`rules` 为 `{ shared, windows, android, shared_source_code, windows_source_code, android_source_code }`，正则与源码包标记都按模组当前配置派生。
- `GET /api/v1/author/workflow-template?shared=&windows=&android=&shared_source_code=&windows_source_code=&android_source_code=`：草稿表单用，尚未创建模组时按传入规则生成同一份文件，响应 `{ path, rules, content, notify_url }`。正则留空时可用 `*_source_code=1` 表达源码包兜底。需登录。
- `POST /api/v1/github-release-notify`：仓库 Action 调用，**无需鉴权**。载荷 `{ owner, repo, version, rules? }`，`rules` 可以是只含 `*_source_code` 标记、没有正则的对象（源码包模式的正常形状），也可以是 `{}`。未绑定返回 404（与写错仓库名一致，不能用来探测）；正则不合法返回 400 `invalid_rules`；成功返回 202 `{ matched_mods, status: "stale" }`。它只把模组标记为过期，不下载任何文件。

### 源策略（公开）
`GET /api/v1/source-policy` 返回当前生效的刷新窗口，供作者端文案引用**实际值**而不是硬编码默认值：

```json
{ "github_sync_max_age": "1h0m0s", "github_sync_max_age_seconds": 3600, "github_sync_max_age_configured": true }
```

无需鉴权（窗口本身可从外部观测，且不含任何凭据）。`configured=false` 表示自动刷新已关闭，前端必须渲染为「已关闭自动刷新」而不是「0 分钟」。

### 客户端强制更新策略（公开）
`GET /api/v1/client-policy` 是客户端启动时（React 之前）读的那一份声明，无需鉴权、`no-store`：

```json
{
  "server_version": "0.10.20",
  "min_client_version": "0.10.20",
  "enforced": true,
  "release_url": "https://github.com/MAS-Submod-MoyuTeam/Reze_SubmodHub/releases/latest",
  "suggest_client_version": "",
  "suggest_lag_major": 1,
  "suggest_lag_minor": 1,
  "suggest_lag_patch": 10
}
```

- `min_client_version` 是**最低可用版本**（规范化成 `x.y.z`），空串表示未启用强制更新；`enforced` 只是它的布尔投影，客户端不能只信其中一个。
- `suggest_client_version` / `suggest_lag_*` 是**建议更新**（不拦人）的口径：前者是绝对版本下限，非空时后者不参与判断；后者相对 `server_version` 按整段落后量计算，`0` 表示该维度不判断。客户端命中后启动时自动打开**正常状态**的自更新窗口（无横幅、无特殊文案），关掉即记住该目标版本。
- `release_url` 指向 Release 页面而不是单个资产：窗口出现时客户端可能已经无法驱动新接口，页面永远存在，资产不一定。
- 判定在客户端完成。服务端只声明阈值，因为「怎么在旧客户端里画出提示」只有旧客户端自己知道。
- 客户端比较失败（版本号读不到、格式不认识、接口不通、超时）一律**放行**：兜底窗口拦的是已知不兼容的版本，不能把自己读不到的情况也当成拦人理由。

### 目录标签筛选（Web + 客户端）

- 入口：目录页右下角悬浮按钮组，标签按钮紧挨刷新按钮（刷新在最下，标签在它上方，返回顶部再叠一层）；头部只留一个同样的入口，不再平铺标签行。角标只报「正在生效的标签数」，不区分包含与排除。
- 窄屏（<640px，含 Android 竖屏）：悬浮组只保留「返回顶部」，并改为贴左下角——卡片的主操作（详情 / 下载）都在右下角，三枚常驻圆钮贴右边会长期压住下一张卡的操作；标签与刷新在筛选条与计数行里已有同入口，不重复。宽屏行为不变。
- 形态：右侧抽屉浮层（`role="dialog"` + `aria-modal`），点遮罩、点关闭、按 Esc 都能收起；打开时焦点落在关闭按钮上。两端共用同一套三态语义（`ui/tag-filter.ts`），只有配色随端切换。
- 状态：标签默认不选；点一次为**包含此标签**，再点一次为**排除此标签**，第三次回到未选。每个标签的可访问名带当前状态与描述（`工具（包含）：自动修复类模组`），不能只靠颜色区分。
- 层级：抽屉里主标签一行（名称 + 描述），子标签默认折叠；收起时若该组内有生效筛选，用一个小数字角标提示，展开后这个角标让位给真正的高亮状态。
- 组合：多个包含标签是 **AND**（必须同时带齐每一个）；任一排除标签命中就不显示。因此多选只会收窄结果。
- 空结果：标签筛选生效且无命中时，空状态必须说明是哪些标签（`包含 #A #B · 排除 #C`），并给出只清标签的入口，不得只留一个连搜索/分类/平台一起清掉的按钮。
- 目录来源：抽屉顺序与主/子层级取自 `GET /tags`；目录读取失败时退回按已发布模组聚合出的标签，并在抽屉里如实说明，不因此让筛选不可用。目录里已删除但存量模组仍在用的标签追加在目录之后，用虚线边框标出，仍可选。
- 登录后可见：受限标签在抽屉里带锁标记（`data-tag-login-required="true"`），未选时不显示对应模组；切成「包含」才出现，清空筛选回到隐藏。可访问名在标签名/状态/描述之后再念一句「默认不显示」。

### 标签目录（公开 + 作者端）
标签只能从站点目录里多选，作者不能创建新标签，且**每个模组至少一个标签**。

- `GET /api/v1/tags` 返回 `{ "groups": [{ "name": "工具", "description": "自动修复与诊断类模组", "children": [{ "name": "绘图", "description": "生成与编辑图片" }] }, { "name": "音乐" }], "revision": 3 }`；无需鉴权。
- 每个标签（主标签与子标签都是）可带一条 `description`：管理员在标签设置里写，作者选择器与目录筛选读到的是同一句，用于解释这个标签收什么模组。描述可留空（字段省略），单行、最多 60 个字符、不接受控制字符；`null`/空白按未填处理，超长返回 400 `invalid_tag_catalog`。
- 子标签是 `{name,description}` 对象，不是裸字符串：这是持久化形状，不只是传输形状。存量快照（`"children": ["绘图"]`）新版后端无法解码，会拒绝启动并在错误里指明 `cmd/migrate-tag-children`；迁移步骤见 `docs/operations.md`「标签子项形状迁移」。旧的裸字符串请求体同样不再被接受，管理页与后端需一起更新。
- 目录最多两层：主标签 + 子标签；名称在整份目录内**全局唯一**，因为模组只存扁平名称。
- 主标签可单独选中；选子标签时服务端自动补上其主标签。因此 `GET /mods?tag=<主标签>` 会命中所有带该主标签子标签的模组，`tag=<子标签>` 精确匹配。
- 顺序即展示顺序：作者选择器与目录筛选都按目录顺序渲染，主标签在其子标签之前。
- 三处标签选择都按层级列表渲染，每一项是「第一行 `#标签名`，第二行小号灰色描述」；子标签默认折叠，点主标签左侧的折叠按钮才展开，**没有子标签的主标签不出现折叠按钮**。折叠按钮只改可见性，不得顺带改变已选/筛选状态。
- 约束：每个模组最多 8 个名称（含自动补入的主标签）；目录 1..20 个主标签、每个主标签 0..6 个子标签、单个名称 1..24 字符且不含 `,` `#` 与控制字符；描述 ≤60 字符。
- 错误码：`400 tags_required`（一个都没选）、`400 invalid_tags`（目录外名称）、`400 too_many_tags`（超过 8 个）、`400 invalid_tag_catalog`（管理员目录不合法）。
- 管理员删掉某个标签并保存目录时，服务端在同一事务里把该标签从模组上移除（审计事件带 `tags_changed` 与 `pruned_mod_tags`）。因此存量模组可能暂时没有标签，作者/管理员下次保存该模组时必须补选。

### 登录后可见标签

主标签可以带 `login_required: true`；子标签没有自己的开关，**自动继承**主标签的设置。设置入口在「系统设置 → 标签目录」每个主标签行上的开关，打开后该行标注「子标签继承」。

- 带受限标签（主标签或其任一子标签）的模组，也就是「登录后可见模组」。判据是模组的 `tags` 与 `{受限主标签及其全部子标签}` 有交集。
- 未登录：`GET /tags` 里整组受限标签**不出现**（不是带标记下发），`GET /mods` 不返回受限模组。客户端不带登录态，因此目录与标签抽屉里完全看不到它们。
- 已登录：`GET /tags` 正常返回并带 `login_required: true`，`GET /mods` 也返回受限模组，由前端**默认排除**：筛选状态里没有该标签时一概不显示，用户把该标签（或其主标签）切成「包含」才出现。清空筛选回到默认，重新隐藏。
- Web 目录在默认排除生效时**不显示任何提示、计数或入口**：受限内容就是默认不出现，页面不引导用户去标签筛选里把它翻出来；抽屉里受限标签带锁标记，可访问名一并念出这条规则。
- 详情保留 unlisted 语义：`GET /mods/{id}`、`/versions`、`/images` 按 id 仍可读，不因标签可见性返回 404。这是 Web「在客户端中打开」与分享链接唯一的入口：客户端目录里没有该模组时按 id 拉一次详情并直接打开，**不写回目录**（写回等于把它重新公开进列表与搜索）。
- 设置文档里没有这个字段就是不受限，无需迁移脚本；`login_required` 只影响目录与列表的可见性，不影响下载、安装与审核链路。

### 管理端 GitHub API 令牌
`GET /api/v1/admin/settings` 返回 `github_proxy_template`、`github_token_configured`、`github_token_encrypted`、`github_token_hint`（末四位）、`github_sync_max_age`（当前生效的检查更新窗口）、`min_client_version`（客户端强制更新阈值，空串表示关闭）、`suggest_client_version` / `suggest_lag_major` / `suggest_lag_minor` / `suggest_lag_patch`（建议更新口径，见 `GET /client-policy`）、`tag_catalog`（当前生效的标签目录）、`master_key_configured`、`revision`，**永不回显令牌本身**。`PATCH` 可带 `github_sync_max_age`（Go duration；空串恢复默认 60 分钟，`0` 关闭自动刷新）。

装了令牌时响应额外带 `github_token_usage`（没有令牌时整个字段缺失，因为匿名请求花的是共享 IP 配额，不属于任何一把令牌）：

- `requests_last_hour`：本服务近 60 分钟发给 GitHub API 的请求数，滚动窗口，含 GitHub 不收费的 304 条件请求；进程重启或更换令牌后从 0 重新开始。
- `rate_limit`：GitHub 在最近一次响应里回报的官方配额（`limit`、`used`、可选 `reset_at`、`observed_at`）。它包含其他共用同一把令牌的服务，但只在回源之后才更新；代理摘掉 `X-Ratelimit-*` 响应头、或令牌刚换上还没发过请求时，该字段缺失，此时前端应显示「等待下一次回源」而不是 0。

`PATCH /api/v1/admin/settings` 接受 `{ github_proxy_template?, github_token?, github_sync_max_age?, min_client_version?, suggest_client_version?, suggest_lag_major?, suggest_lag_minor?, suggest_lag_patch?, tag_catalog?, revision }`：
- `tag_catalog` 整份替换标签目录，格式同 `GET /api/v1/tags` 的 `groups`（子标签是 `{name,description}` 对象，不是裸字符串；主标签可带 `login_required: true`，子标签不带这个字段）；服务端 trim、去重并按规则校验（空目录、超长、跨层级重名、`,#`、控制字符、描述超长均返回 400 `invalid_tag_catalog`），保存后同步清理模组上已不存在的标签。只改描述或只改 `login_required` 也算一次目录变更（审计 `tags_changed`）。

- 标签目录在管理设置里**上下行都是 snake_case**（`login_required`、`display_name`），与管理页使用的 camelCase 只在前端转换，唯一入口是 `ui/tags-api.ts` 的 `normalizeTagGroups` / `toTagGroupWire`（`ui/settings-api.ts` 在读写两侧调用）。把 camelCase 回传给服务端会被 `DisallowUnknownFields` 整份拒绝，错误码是 `400 invalid_settings_payload`；真正的缺 `revision` 仍然报 `400 validation_failed: revision required`。
- `github_sync_max_age` 为 Go duration；空串恢复默认 60 分钟，`0` 关闭自动刷新。
- `min_client_version` 为客户端强制更新阈值：允许 `x.y` / `x.y.z`（可带前导 `v`），服务端一律规范化成三段数字后存储，格式不合法返回 400 `invalid_min_client_version`；空串关闭强制更新。写错成高于已发布版本的值会让所有旧客户端被挡下且无法自行解除，管理页必须给出这条警告。
- `suggest_client_version` 与 `suggest_lag_*` 为建议更新口径（只提示、不拦人）：版本字段用同一套规范化，非法返回 400 `invalid_suggest_client_version`；三个阈值各接受 `0..999`，越界返回 400 `invalid_suggest_lag`。`0` 表示该维度不判断，三个都为 0 且版本为空即「关闭」。指定版本非空时，客户端只按它判断。
- 若部署设置了非空 `GITHUB_SYNC_MAX_AGE`，响应额外包含 `github_sync_max_age_locked: true`；管理页应禁用窗口编辑。直接 PATCH 该字段返回 409 `github_sync_max_age_env_override`，其他设置仍可修改。
- 字段可省略，但至少要提供一个，否则 400；省略的字段保持原值。
- `github_token: ""`（或纯空白）表示清除已存令牌；非空则必须是可打印 ASCII、无空格换行、≤255 字符，否则 400 `invalid_github_token`。
- 保存成功后 `revision` 递增；只有修改代理或令牌时才清空全局与各模组的限流退避（配额桶已换）。
- 前端必须区分展示「已加密存储」与「明文存储」，后者要提示配置 `SUBMODHUB_DELIVERY_MASTER_KEY`。

### 设置导入导出（JSON）
管理端可以把自己这一份可配置项整体导出成 JSON、再原样导入回去（迁移、备份、复制部署）。

- `GET /api/v1/admin/settings/export`（仅管理员，只读因此不需要 CSRF）返回：

```json
{
  "format": "submodhub-settings", "version": 1, "exported_at": "2026-11-12T02:15:32Z",
  "settings": {
    "github_proxy_template": "https://proxy.example/{url}",
    "github_sync_max_age": "4h30m0s",
    "tag_catalog": [{"name": "工具", "description": {"zh": "自动修复类"}, "children": [{"name": "绘图"}]}]
  },
  "download_nodes": [{
    "id": "cloud-one", "name": "Cloud", "type": "cloudreve", "enabled": true, "weight": 1,
    "api_base_url": "https://disk.example/api/v3", "username": "admin", "directory": "/SubmodHub",
    "allowed_download_origins": ["https://cdn.example"], "capabilities": ["cloudreve"],
    "credential_configured": true
  }]
}
```

- `format` 固定为 `submodhub-settings`，`version` 当前为 `1`；不匹配返回 400 `unsupported_settings_document`（不猜、不迁移别的形状）。
- **导出永不含凭据**：没有 `github_token`，节点也没有 `password`，只有 `credential_configured` 表明该节点在来源部署里配了密码。这与 `GET /admin/settings`、`GET /admin/download-nodes` 的口径一致。响应带 `Cache-Control: no-store` 与下载文件名。
- `github_sync_max_age` 导出的是**存储值**而不是生效值：空串表示「用内置默认」，导出 `60m0s` 会把默认值固化成显式设置。
- `POST /api/v1/admin/settings/import`（管理员 + CSRF + 同源）接受同一份文档，**整份替换**配置：
  - 省略 `download_nodes`（或为 `null`）表示节点列表原样不动；给空数组表示删掉所有节点。
  - 节点按 `id` 对应已有节点：`password` 为空时沿用本部署已存的密文（所以导出的文件能直接导回，无需带密钥）；给了新密码才重新加密，此时缺 master key 返回 503 `delivery_master_key_unavailable`。新节点没有密码返回 400 `credential_required`。
  - 节点 `type` 不允许改动（400 `node_type_immutable`），`id` 重复返回 400 `duplicate_download_node`，形状不合法返回 400 `invalid_download_node`。
  - 配置未变且没给新密码的节点保留原有 `revision`、`status` 与 `last_checked_at`：镜像按节点 revision 绑定，原样导回不能让已就绪的镜像被判成过期。
  - `settings.github_token` 是**仅导入字段**：省略表示保留现有令牌，`""` 表示清除，非空则校验后重新加密保存。
  - 代理模板、刷新窗口、标签目录的校验与 `PATCH` 完全一致（`invalid_github_proxy` / `invalid_github_sync_max_age` / `invalid_tag_catalog`）；若部署用 `GITHUB_SYNC_MAX_AGE` 钉死了窗口，导入返回 409 `github_sync_max_age_env_override`，不会静默丢弃文档里的值。
  - 文档是整份配置，不是补丁：`tag_catalog` 必须给出且非空（空目录沿用 `invalid_tag_catalog`），省略 `github_sync_max_age` 等于恢复默认 60 分钟窗口，省略 `github_proxy_template` 等于清空代理模板。
  - 导入成功后 `revision` 加一，写一条设置审计事件（`token_changed` / `tags_changed` / `pruned_mod_tags` 如实反映本次导入）；标签目录变窄会在同一次保存里清理模组上的失效标签。保存失败整份回滚（设置、节点、被清理的标签与审计都不留痕）。
  - 成功响应是 `GET /admin/settings` 的那份 `site_settings` 结构，管理页可直接用它刷新，不需要再拉一次。
- 管理页的「备份与迁移」卡片：
  - 导出直接用响应的 `Content-Disposition` 文件名保存；文件不含凭据，可以提醒管理员它适合拷到别的部署。
  - 导入必须先弹确认条再发请求：文档是整份替换（标签目录变窄会连带清理模组标签、节点按 `id` 对应），管理员要在动手前看到将替换成什么。确认条里的项数来自文档本身，不能等服务端返回才知道。
  - 文件在发请求前先本地挡一遍：超过 256 KiB、不是 JSON、缺 `format`/`version` 或版本不认识时只提示，不发请求。字段级规则不在前端复刻，交给服务端返回错误码。
  - 导入成功后用响应刷新页面缓存（revision、代理、令牌标记、窗口、标签目录）并重新拉节点列表与公开目录；否则下一张卡片的保存会带着过期 revision 提交，自己制造一次冲突。
  - `409`（`settings_conflict` / `github_sync_max_age_env_override`）走「重新加载」提示，不要显示成普通失败；其余错误码（`credential_required`、`node_type_immutable`、`unsupported_settings_document` 等）原样展示。

两种模式的扫描、审核、自动发布流程完全一致，前端其余交互不变。

### 多语言覆盖（界面文案）

界面文案的基线留在前端字典（`web/src/i18n/messages/*.ts`），服务端只保存「被改过的那几条」，运行时盖在基线上。因此发版新增的键会自动出现在管理页，删掉一条覆盖就退回代码原文——不需要把整份字典搬进数据库，也不会出现「数据库里的旧词典吃掉新文案」。

- `GET /api/v1/i18n`（公开）返回 `{revision, default_language, locales, overrides}`，`overrides` 形如 `{key: {zh, en, all}}` 且只含非空值。响应带 `ETag`（`"<revision>-<条目数>"`）与 `Cache-Control: no-cache`，前端每次加载拉一次、`304` 时沿用本地缓存；这个接口是公开的，所以不能带任何目录不可见内容。
- `GET /api/v1/admin/i18n`（仅管理员）多给三块信息：
  - `coverage.mods_total` / `coverage.mods_missing_english_summary`：目录可见的模组数（已发布且最新版本已发布）与其中缺英文简介的条数。
  - `coverage.tags_total` / `coverage.tags_missing_english_name`：标签数，以及没有**显式**英文显示名的条数——中文回退不算有英文。
  - `coverage.override_keys` / `override_bytes` / `override_limit_bytes`：覆盖条目数、序列化字节数与上限（256 KiB）。
- `PATCH /api/v1/admin/i18n`（管理员 + CSRF + 同源）接受 `{revision, edits:[{key, values}]}`：
  - `values` 是 `{zh?, en?, all?}`。`all` 是伪语言，具体语言没写时由它补位，所以它必须同时满足各语言基线里的占位符。
  - `values: {}`（或全是空白）表示删除这条覆盖，退回字典原文；批量里的空值不会留下空条目。
  - 键名必须是 `命名空间.语义` 的点分形式，否则 400 `invalid_i18n_key`；值里允许换行，其他控制字符与大小写变体（`ZH`）返回 400 `invalid_i18n_values`；整份超限返回 400 `i18n_overrides_too_large`。
  - **整批先校验再落库**：任何一条不合法的编辑都不会写入半份。成功后共享 `revision` 加一，响应就是 `GET /admin/i18n` 的完整结构，管理页直接用它刷新。
  - 与站点设置共用同一个修订号：保存译文后管理页必须采用响应里的 `revision`，否则下一张卡片会拿过期号提交、自己制造一次 `409 settings_conflict`。
- 占位符只在浏览器侧校验：基线模板在前端 bundle 里，服务端没有可比对的文本，只校验形状与上限。因此管理页保存前必须挡住占位符与基线不一致的行——缺了 `{count}` 句子照样能渲染，只是少一段信息，评审很难发现。
- 管理页据此拆成「站点设置 / 多语言」两栏，默认仍落在站点设置；多语言栏支持按键名、任一语言原文搜索，按命名空间与「已覆盖 / 占位符问题」筛选，逐行给出基线占位。
- 多语言栏还能导出/导入一份**只含译文覆盖**的 JSON（`web/src/i18n/override-file.ts`；不新增接口，写入仍走上面的 `PATCH`）：
  - 导出内容 = 已保存的覆盖 + 基线原文，形如 `{format:"submodhub-i18n-overrides", version:1, exported_at, locales:["zh","en"], entries:[{key, baseline:{zh,en}, values:{…}}]}`。`baseline` 是给人看的上下文，导入时忽略；未保存的草稿不进文件。
  - 导入语义只有一条：**文件里出现的键按文件写（空值 = 删掉该键的覆盖、退回基线），文件里没出现的键保持原样**。既能整份搬运，也能只导入一个子集；整表导出→原样导入是幂等的。
  - 导入前先解析并与当前覆盖比对，把「新增 / 改写 / 删除 / 一致 / 跳过」的条数摆出来，点确认才写库。`format`、`version`、键名形状、语言名、值类型任一不对就整份拒绝；字典里不存在的键只跳过并计数（键随版本变化，语言名是我们自己的契约）。文件体积上限 2 MiB。

### 权限与防护规则
- 当模组配置为 `github_releases` 时：
  - 调用 `POST /api/v1/author/mods/{id}/versions` 会被服务端拦截并拒绝，返回 HTTP 409 `github_source_managed`。前端界面相应隐藏“+ 创建候选版本”按钮，改为主显示“立即同步 Releases”及同步状态。
  - 调用 `PATCH /api/v1/author/versions/{id}/edit` 时，禁止修改版本 tag (`Version`)，尝试修改返回 HTTP 409 `github_source_managed`；但依然允许修订说明与依赖。
  - 对 `local` 模组调用 `POST /api/v1/author/mods/{id}/github-sync` 返回 HTTP 400 `not_github_source`。
