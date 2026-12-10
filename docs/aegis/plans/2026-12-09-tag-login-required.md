# 标签「登录后可见」计划

日期：2026-12-09
状态：已实施（2026-12-09，待部署验证）

## 1. 目标与验收

标签目录的主标签新增一个布尔设置「需要登录后可见」（`login_required`）。子标签**自动继承**其主标签的设置，不能再单独配置。

语义（用户确认）：

1. 一个模组只要带有一个「登录后可见」标签（主标签或其任一子标签），它对**未登录**访客不可见。
2. 对**已登录**用户，这些标签**默认被排除**：默认目录结果里不出现，必须显式把该标签从「排除」切走才会出现。
3. 客户端（桌面 / Android）**完全不可见**：目录列表里没有这些模组，标签抽屉里没有这些标签（客户端不带登录态，服务端按匿名处理即天然成立）。
4. 客户端只能通过 Web 的「在客户端中打开」或复制分享链接自动识别才看得到这个模组：链接落地走 `GET /api/v1/mods/{id}`（未列出 = unlisted），不经过目录列表。

验收：

- 管理员在「系统设置 → 标签目录」里给某个主标签打开「登录后可见」，子标签行显示「继承自主标签」，且不能单独关闭。
- 未登录访问 `GET /api/v1/tags` 不返回该主标签；`GET /api/v1/mods` 不返回带该标签的模组。
- 已登录访问 `GET /api/v1/tags` 返回该主标签并带 `login_required: true`；`GET /api/v1/mods` 仍返回这些模组（供 Web 端做「默认排除」），Web 目录默认不显示，标签抽屉里该标签初始为「排除」态，点一次（排除 → 未选）才会出现。
- 客户端（匿名）目录与抽屉都没有这些内容；从 Web 复制的链接 / 「在客户端中打开」能让客户端打开该模组详情（详情按 id 拉取，不进目录列表）。
- 未登录访客直接用 `/mod/{id}` 打开也读得到详情（与客户端同理：只能靠链接）。

## 2. 基线

| 关注点 | 位置 | 现状 |
| --- | --- | --- |
| 目录模型 | `internal/httpapi/tags.go:28-42` | `TagGroup{Name,DisplayName,Description,Children}`，无可见性字段 |
| 目录读写 | `tags.go:256`、`settings.go:173`、`settings_transfer.go:259` | 归一化/克隆/比较三处需要带上新字段 |
| 公开目录 | `tags.go:401` | 匿名与登录同一份输出 |
| 目录列表 | `server.go:1668` | 只判 `Unpublished` 与已发布最新版本 |
| 模组详情 | `server.go:1764` | 按 id 直取，已是 unlisted 语义 |
| 共享 TS | `ui/tags-api.ts`、`ui/tag-filter.ts` | 目录形状与三态筛选 |
| Web 目录 | `web/src/components/CatalogView.tsx` | 拉全量目录后本地筛选 |
| 客户端 | `clients/desktop/src/App.tsx:858-930`、`src/modLink.ts` | 深链只在已加载目录里找模组 |
| 设置页 | `web/src/components/TagCatalogSettings.tsx` | 主/子标签编辑，无可见性开关 |

## 3. 设计决策

- **字段位置**：`LoginRequired bool` 只放在 `TagGroup` 上。子标签不存该字段，任何消费方都按「父标签为真 ⇒ 其全部子标签也为真」计算（`restrictedTagNames`）。
- **服务端是谁**：`GET /api/v1/tags` 与 `GET /api/v1/mods` 按请求者的登录态分流。这是唯一的所有者，Web/客户端不再各写一份隐藏规则。
  - 匿名：目录丢掉受限主标签，列表丢掉带受限标签的模组。
  - 登录：目录保留并标 `login_required`，列表照常返回（Web 的「默认排除」需要它们才能就地切换，不用重新拉目录）。
- **详情接口保持不变**（unlisted）：链接是唯一入口，未登录也读得到。这既是客户端的链接落地路径，也让「对客户端完全不可见」成立——不可见的是目录与标签，不是「知道 id 也打不开」。
- **Web 默认排除**用现有三态筛选表达：`defaultTagFilterStates(groups)` 为每个受限标签预置 `exclude`；「清除全部 / 清空筛选」回到这个基线而不是空表，避免一键就把默认排除清掉。
- **客户端深链**：目录里没有该 id 时按 id 拉 `GET /mods/{id}` + 最新版本，构造 `ModSummary` 直接打开详情，**不写回目录状态**，因此它不会出现在客户端的列表与搜索里。

## 4. TDD Route

- mode `auto` → **strict**：命中公共契约（`/tags`、`/mods` 输出形状）、权限（匿名/登录分流）、持久化（设置文档）。
- 后端先写失败测试（`internal/httpapi/tag_login_required_test.go`），再实现。
- 前端 light：`ui/tags-api.test.ts`、`ui/tag-filter.test.ts`、`TagCatalogSettings.test.tsx`、`CatalogView` 相关测试先红后绿。

## 5. 任务

### Task 1 — 后端字段与可见性

文件：`internal/httpapi/tags.go`、`internal/httpapi/server.go`、新建 `internal/httpapi/tag_login_required_test.go`

- `TagGroup` 增 `LoginRequired bool json:"login_required,omitempty"`；`cloneTagCatalog`、`tagCatalogEqual` 带上它。
- 新增 `tagCatalogRestrictedNames(catalog) map[string]bool`（主标签 + 其子标签）与 `modHiddenFromAnonymous(mod, restricted)`。
- `publicTagCatalog`：`readSession` 判登录；匿名过滤受限主标签；`publicTagWire` 增 `LoginRequired`。
- `listMods`：匿名跳过带受限标签的模组。
- 测试：同一份目录下匿名/登录两种视角；受限子标签连带父标签；详情按 id 仍可取。

### Task 2 — 共享 TS 契约

文件：`ui/tags-api.ts`、`ui/tag-filter.ts`、`ui/catalog-api.ts` + 测试

- `TagGroup.loginRequired?: boolean`；解析 `login_required`。
- `restrictedTagNames(groups)` / `isRestrictedTag(name, groups)`。
- `defaultTagFilterStates(groups)`：受限标签 → `exclude`。
- `fetchPublishedMod(modID, base)`：按 id 取模组 + 最新版本，供客户端深链。

### Task 3 — Web

文件：`web/src/components/TagCatalogSettings.tsx`、`web/src/components/CatalogView.tsx`、`web/src/components/TagFilterDrawer.tsx`、`web/src/i18n/messages/{zh,en}.ts`

- 设置页每个主标签一行加「登录后可见」开关；子标签行显示「继承主标签」说明。
- 目录：筛选状态以 `defaultTagFilterStates` 为基线；清除回到基线；受限标签在抽屉里带锁标记，空状态说明「默认排除」。
- 文案中英齐全。

### Task 4 — 客户端

文件：`clients/desktop/src/App.tsx`、`clients/desktop/src/modLink.ts`、i18n

- 深链在目录里找不到时按 id 拉详情；失败才提示「已不在目录中」。
- 该模组不写回 `catalogMods`。

### Task 5 — 文档与验证

- `docs/frontend-contract.md` 的标签与 `/tags` 契约补 `login_required` 与三端行为。
- `go test ./...`、`npm --prefix web test`、`npm --prefix clients/desktop test`、`npm --prefix web run lint`。

## 6. 兼容与退役

- 存量设置文档没有 `login_required` → 零值 `false`，无需迁移脚本。
- 旧客户端不知道该字段：它拿到的是匿名目录，本来就看不到受限内容，无兼容分支。
- 不保留旧的「匿名与登录同视图」路径：`publicTagCatalog` 之后的输出只由 `viewer` 决定。

## 7. 实施记录（2026-12-09）

- 后端：`TagGroup.login_required`（只读回填，不需要迁移）；`publicTagCatalog` 按登录态过滤整组；`listMods` 对匿名请求过滤受限模组；详情按 id 保持 unlisted。测试见 `internal/httpapi/tag_login_required_test.go`。
- 共享契约：`restrictedTagOwners`（子标签继承）、`passesLoginGate`（三态筛选之后的闸门）、`fetchPublishedMod`（按 id 取模组）。
- Web：设置页每个主标签一个开关，受限组标注「子标签继承」；目录默认排除，且**不给任何提示或计数**（不引导用户去把受限内容翻出来）；抽屉里受限标签带锁标记；登录/退出后重拉目录与标签目录（否则会停在上一份身份的数据上）。
- 客户端：目录里找不到链接目标时按 id 取详情再打开，取回的模组不写回 `catalogMods`；两端 View 都保留了闸门作为服务端策略之外的兜底。
- 刻意保留的边界：`POST /registrations/match` 仍可能返回受限模组的 id 与标题。它是本地已安装文件的认领入口（调用方必须先有那份文件），而受限模组本身就是「可被链接打开」的 unlisted 内容，因此不在这一层做过滤。
- 部署（2026-12-10，用户要求「更新至测试服务器」）：
  - 本地 `GOOS=linux GOARCH=amd64` 交叉编译，二进制 sha256 `6f25b865…`，上传后远端同值；`web/dist` 换名为 `assets/index-DqNvUu7E.js`。
  - 备份：`deploy/build/submodhub-linux-amd64.pre-0.10.17-tag-login-required`、`web/dist.pre-0.10.17-tag-login-required-20261210`。
  - `up -d --build api` 重建镜像（`sha256:3ddde671…`，3 分钟前构建），容器 `2026-12-10T09:50:15Z` 重启，`docker restart submodhub-web-1`。
  - 验收：`/healthz` 200 且日志 `SubmodHub API 0.10.17 listening on :8080`；`/api/v1/tags`、`/api/v1/mods` 200；测试用户登录 200 后带 cookie 访问 `/tags`、`/mods` 均 200（说明新的登录态分支在真实数据库会话下可用）；`http://100.72.137.92:18083/` 资源哈希与本地一致，页面无 console 错误，匿名标签抽屉里没有受限标签（当前目录无人开启该设置）。
  - 未验证：管理员开关的端到端效果（需要 Flarum 管理员登录）；客户端深链兜底（需要 CI 用 `main` 重新构建客户端后才会生效）。
- 回滚：把 `deploy/build/submodhub-linux-amd64.pre-0.10.17-tag-login-required` 与 `web/dist.pre-0.10.17-tag-login-required-20261210` 换回，再执行同一条 `up -d --build api` 与 `docker restart submodhub-web-1`。

## 8. 部署后缺陷修复（2026-12-10）

现象：管理员在设置页保存标签目录，前端报 `保存标签目录失败：validation_failed: revision required`。

根因（两层）：

1. `ui/settings-api.ts` 把 `/admin/settings` 的 `tag_catalog` 原样透传，而该接口的组条目是 snake_case（`display_name` / `login_required`），共享 `TagGroup` 是 camelCase。管理页因此读不到 `display_name`、也不知道 `login_required`；保存时把 `loginRequired` 按 camelCase 回传。
2. 服务端 `DisallowUnknownFields` 把整个 PATCH 判成解码失败，而失败与「缺 revision」共用同一句 `revision required`，把排查引向了不存在的问题。

修复：

- `ui/tags-api.ts` 导出 `normalizeTagGroups`（读取归一化）与 `toTagGroupWire`（写回序列化），`ui/settings-api.ts` 在 `fetchSettings` / `updateSettings` / `importSettings` 三处都走它。
- `internal/httpapi/settings.go` 把解码失败与缺 revision 拆开：解码失败返回 `400 invalid_settings_payload` 并带上真实原因，缺 revision 仍是 `validation_failed: revision required`。
- 回归测试：`ui/settings-api.test.ts` 锁定「读 snake_case → camelCase」「写 camelCase → snake_case（含 login_required）」「响应再归一化」；`internal/httpapi/tag_login_required_test.go::TestAdminSettingsDecodeErrorNamesItself` 锁定两个错误码。
- 附带影响：旧代码在 `display_name` 存在时保存会把显示名清空（读了 `display_name` 却按 undefined 回写）；本次一并修好。

重新部署（2026-12-10）：二进制 sha256 `67eedef8…`（容器内同值，含 `invalid_settings_payload`），前端 `assets/index-oEcthaEm.js`；备份 `submodhub-linux-amd64.pre-0.10.17-tag-login-required-v2` 与 `dist.pre-0.10.17-tag-login-required-v2-20261210`。验收：`/healthz` 200、`/api/v1/{tags,mods}` 200、`submodhub-api-1 (healthy)`。

## 9. 客户端产物重建（2026-12-10）

现象：客户端点开「登录后可见」模组的链接，仍提示「已不在当前目录中」。

原因：深链兜底只存在于工作区源码里，已发布的桌面 / Android 客户端（Dec 7 之前构建）还是「只在目录里找 mod」的老逻辑；服务端不向匿名客户端下发受限模组，所以老客户端必然判定成「不在目录中」。服务端已按 id 开放详情，客户端更新后即可打开。

产物（都用工作区当前源码构建，版本 0.10.17）：

- Windows：`cmd/client/SubmodHub/bin/submodhub.exe`（`wails3 build`，前端 `assets/index-DjgtYuYo.js`，二进制内含 `invalid_mod_response`）。
- Android arm64：`cmd/client/SubmodHub/bin/submodhub-android-arm64-0.10.17-login-tag.apk`（远端 `100.72.137.92` 上 `task android:build ARCH=arm64` + `assemble:apk`，`libwails.so` 内含同一标记）。

踩坑记录：远端交叉编译走「上传源码 tar」。`git archive HEAD` 只含**已提交**内容，会把工作区里的客户端改动漏掉，构建出来的 APK 仍是旧逻辑（`invalid_mod_response` 不存在，很容易被「构建成功」蒙混过去）。必须用 `git archive $(git stash create)` 再追加未跟踪文件（`build-android.bat` 就是这么做的），并以「产物里能查到新增标记」作为构建是否真的换了代码的判据。
