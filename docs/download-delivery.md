# 下载交付节点运维

主 API 保存发布状态、节点配置与镜像状态。Cloudreve 只交付已读回校验的镜像；独立 GitHub 节点仅转发票据声明的 GitHub 归档。精灵包始终本地。客户端应用自更新同样由节点交付，但以 GitHub 直链为回落（见「应用自更新资产」）。原始归档与归档镜像不自动删除；应用安装包是软件本体，节点上只保留当前发布版本。

## 主密钥与节点配置

配置 `SUBMODHUB_DELIVERY_MASTER_KEY` 为随机32字节的标准 Base64 编码。密钥只放部署环境，与数据库备份一起安全备份；源码和镜像不放真实秘密。空值禁止保存新密码，非空无效值阻止启动。更换密钥前必须停写、备份并显式重加密；直接换环境变量会使现有凭据无法解密。

离线轮换命令：停止API并备份后，设置旧 `SUBMODHUB_DELIVERY_MASTER_KEY`、新 `SUBMODHUB_DELIVERY_NEW_MASTER_KEY`、`SUBMODHUB_DATA_DIR`，PostgreSQL另设同一 `POSTGRES_DSN`，执行 `go run ./cmd/delivery-rekey -confirm-offline-backup`。全量解密及重加密成功才提交一次快照；任一损坏凭据或保存失败均回滚。成功后部署环境改为新主密钥，再启动API。不要在API运行期间另进程写快照。

管理员在设置页添加 Cloudreve 节点：网页登录凭据、`https://.../api/v3`、项目专用目录（如 `/SubmodHub`，连接测试和首次上传时发现目录不存在会自动创建）、实际上传/下载从机 HTTPS origin（含自定义端口）。WebDAV 凭据不能替代网页登录密码。密码留空保留旧值；删除节点只删配置/凭据，不删网盘对象。默认连接测试验证认证与目录元数据，允许创建缺失的配置目录，不创建测试归档；仅Cloudreve明确返回目录不存在时才创建，认证、权限、网络错误不会触发创建。创建后重新读取确认，并容忍并发请求已先创建成功。测试仍不证明大包上传或客户端可达。

镜像 worker 全局并发1，每15秒扫描发布目录，只补当前 GitHub latest 和已发布站内普通包，每个启用 Cloudreve 独立补齐。状态 pending/uploading/ready/failed 持久化，启动恢复 uploading，失败指数退避、最多8次。ready 前独立无Cookie读回验 SHA-256。支持 v3 local/remote 策略，其他策略返回不支持。源归档保留。设置页显示当前节点revision的镜像状态数量（模组归档 `mirror_states` 与应用资产 `app_asset_states` 分开），失败任务可点击“重试失败镜像”，仅重置failed任务，保留ready对象。客户端过期/暂态失败最多重取一次描述，通过 `?delivery=builtin` 明确请求内置回落，从零下载；哈希错误不重试安装。

镜像调度遇启动对账、claim或完成保存失败时记录脱敏日志，并按tick重试；完成保存失败会重新恢复uploading并对账。读回哈希失败后保留坏云端对象，持久化带随机后缀（`.exe`/`.apk` 保持在最后，仍会被回收）的新对象名，下次重传。镜像元数据仅保留现存节点的当前候选集合（GitHub当前latest、站内已发布普通包），下架、删除节点及不再为latest的GitHub记录会回收；云端归档文件不删除（应用安装包的回收见下节）。

Cloudreve描述解析单次最多3秒、全部节点共用4秒预算；按节点revision和fileID缓存有效签名（到期前30秒停止复用），失败退避30秒。同节点有未完成解析时新请求直接尝试后续路径，不在提供方互斥队列等待。签名缓存最多1024条。

## 应用自更新资产

主 API 是客户端自更新的检查权威：读取官方仓库最新稳定 Release，把 `.exe`/`.apk`（≤128 MiB，且 `SHA256SUMS.txt` 给出哈希）镜像到已启用 Cloudreve 节点，`GET /api/v1/app-update` 返回版本、说明与逐资产交付计划。没有权威哈希的资产一律不镜像，客户端继续用 GitHub。

对象名就是 GitHub Release 里的资产名（`submodhub-windows-amd64.exe`）。Cloudreve 的 `Content-Disposition` 取自对象名，且把这个名字签进直链——重写直链尾段的文件名会被判鉴权失败（403），查询参数不生效，HTML 的 `download` 属性对跨源链接也不生效——所以下载文件名只能由上传时的对象名决定，改不到下游。同名不冲突的前提是「每个节点只留当前版本」：新版本先按同一名字接管（旧的同名对象先按 ID 删掉再上传），因此不出现带版本号的兄弟文件；接管期间该资产暂时退回 GitHub 直链，直到新对象读回校验通过。应用资产与模组归档共用同一 worker（全局并发1），归档任务优先；启动后最多每10分钟刷新一次发布信息（失败2分钟后重试），刷新在后台进行，不阻塞归档交付。有人来检查更新时，主 API 会顺带读一次仓库根 `VERSION`（raw 主机，不占 REST 配额，缓存1分钟）：只有它比当前快照新、且该版本的 tag 已存在（同样走 raw 主机，零配额）才把刷新提前——发布流程先 bump `VERSION`、构建完成后才建 tag，少了 tag 这一道会让整个构建期每分钟打一次 REST；其余情况与失败都静默，刷新节奏不变；`VERSION` 本身不产出资产、哈希或说明。上传后同样无Cookie读回校验，`ready` 且哈希/大小与描述一致才对外宣告；命名规则变更后，仍指向旧名字对象的 `ready` 行会被对账改成 `pending` 重传，否则描述会一直按旧名字交付。

描述里的 `delivery_type` 只有 `cloudreve`（已校验签名直链，有效期取“到期减15秒”与“5分钟”较小值）与 `github`（回落直链）两种；应用资产不做服务端字节代理，也不进独立 GitHub 转发节点。预发布通道不镜像。

安装包只保留当前发布版本：当前版本在每个节点的全部可镜像资产都 `ready` 之后，worker 按目录清单回收该节点上其余以 `.exe`/`.apk` 结尾的对象（上一版命名规则留下的 `<tag>-<哈希>-<资产名>`、以及更早的读回失败残留 `<资产名>-<12位十六进制>` 也在这个范围里）——旧版本安装包与坏字节对象一并清掉，模组归档（`.zip`）不受影响。后缀就是唯一形状：对象名必须是资产名，不能再带版本标记，而节点目录是本项目专用目录，因此这里的 `.exe`/`.apk` 只可能是安装包；当前版本的安装包靠「保留集合按名字比对」存活，后缀判定只决定哪些残留可以回收。清单必须取全：目录按 `page`/`page_size` 逐页读取，停止条件是某一页不再带来新对象（不拿单页条数当结束条件，避免页大小假设与实际不符时悄悄截断），所以归档堆积把安装包挤到后面几页也不会漏删或误判「已删除」。删除只发清单里读到的对象 ID（不用名称重解析），删后重列确认；仍有残留则本轮记失败、下轮再试。每节点 revision 最多 10 分钟一轮，单轮删除预算 2 分钟（回收与上传共用唯一 worker，不能让卡住的节点拖住它），该失败不落持久状态，也不改变描述里的哈希与大小。先齐后删是硬约束：任一资产未就绪、或某个就绪行没记录对象名（保留集合不可用）时，旧版本继续保留，避免把仍能下载的副本提前删掉。

客户端先问 API 再决定是否更新：API 说无新版就不采信 GitHub 的更高版本；API 不可达或返回 `503 app_release_unavailable` 时才回落 GitHub 检查与下载。Cloudreve 直链失败或过期会重取一次描述再试一次，仍失败才用 GitHub 直链，两条路都必须通过发布哈希校验。

## 独立 GitHub 转发节点

无需数据库、主 API 文件卷或 Cloudreve 密码：

```bash
export DOWNLOAD_NODE_ID=relay-east
export DOWNLOAD_NODE_KEY='<at-least-32-random-bytes>'
docker compose -f deploy/download-node.compose.yaml up -d --build
```

授权密钥须与 Web 中该节点一致。`DOWNLOAD_NODE_CONCURRENCY` 默认8、范围1..32；`DOWNLOAD_NODE_GITHUB_PROXY` 可单独配置出站代理。节点仅绑定本机端口，按 `deploy/download-node.nginx.conf` 配置真实 HTTPS 域名及证书后在 Web 启用。不自动部署或申请证书。

票据2分钟有效，禁止访问日志记录查询串或错误日志记录完整请求行。节点64KiB应用缓冲、不落盘、不解压、不扫描。客户端验发布哈希，服务端不在转发前缓存整包。关闭反向代理缓冲。

## 新进程独立 Cloudreve 探针

设置进程环境 `CLOUDREVE_API_URL`、`CLOUDREVE_USERNAME`、`CLOUDREVE_PASSWORD`、`CLOUDREVE_DIRECTORY` 和空格分隔的 `CLOUDREVE_DOWNLOAD_ORIGINS`。勿将真实值放仓库、报告或共享终端记录。

```bash
# 默认认证和目录元数据，不创建文件。
go run ./cmd/cloudreve-probe
# 显式创建唯一临时ZIP、无Cookie读回验SHA-256、删除且确认消失。
go run ./cmd/cloudreve-probe -create-temporary-file -payload-bytes 35
go run ./cmd/cloudreve-probe -create-temporary-file -payload-bytes 134086656
```

完整探针会消耗空间及上下行带宽，只清理自己创建的对象；遇验证码/MFA由管理员处理，不绕过。输出不含密码、Cookie、对象ID或完整签名URL。未知/无期限/临近过期签名不进入直链调度。v3 `sign` 格式依据 Cloudreve 3.8.3 `pkg/auth/{auth,hmac}.go`，解析提供方Unix到期秒数并减安全裕量；它不等于客户端持有提供方私钥。

浏览器直链需要提供方允许CORS。浏览器无法可靠逐跳审查跨域302，因此拒绝外部重定向；Windows/Android依配置origin逐跳验证。外部请求不带API凭据。同源例外只对API基址的主机名+实际端口成立（无端口的 http 基址按 :80，https 按 :443），其余目标一律做私网地址检查。Range不作为续传承诺，下载从零写入新临时文件。

## 备份与验收

JSON / PostgreSQL `catalog_snapshot` 增加字段，无新表迁移。备份元数据、归档目录、主密钥。新增节点不搬全部GitHub历史，镜像失败不撤销发布。

指标分别为 `download_attempts`（描述签发尝试）、`client_reported_downloads`（校验后幂等客户端报告完成）、`downloads_count`（前端展示的「下载量」）。`downloads_count` 一次交付记一次：内置传输由归档响应或精灵包选择集 ZIP 送出字节时直接记（精灵包按选中的集数打包，选一部分集与选全部集各记一次，校验不通过、集 ID 非法等未送出的请求不记）；Cloudreve 与转发节点这类直链交付服务端看不到字节，由带 `delivery_type` 的完成回执补记，内置回执不重复计。三个指标仍不可相加当人数或独立交付审计，完成回执仍是客户端报告。

描述GET不写快照、不分配持久尝试记录或全局名额；使用进程级随机HMAC密钥签发一小时token。尝试和完成增量在内存按mod聚合，每15秒批量保存一次，保存失败保留增量重试。进程异常退出可丢失尚未flush的指标；重启使旧回执失效，但不影响归档下载。已接受token的去重信息仅存内存、按版本最多2048个未过期token；达到上限只拒绝该版本新的完成报告，不影响描述和其他版本。指标为尽力统计，不是财务级计量。

节点连接测试对管理员配置的精确HTTPS origin使用环境 `HTTPS_PROXY`/`NO_PROXY` 策略，允许显式节点解析到私网，保留标准TLS校验且禁止跳转。GitHub专用URL重写代理仅用于GitHub源，不套用到节点health请求。

自动测试和构建未覆盖真实上线验收：仍需网页登录凭据下大包/重登/清理、Windows/Android外部下载/取消/安装、PostgreSQL恢复、多节点启动、主API网络无归档字节转发，以及1/4/8并发、32/128MiB的CPU/RSS/吞吐。64KiB缓冲不能推断真实RSS。此次未连接或更新远程服务器。
