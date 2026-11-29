/**
 * 多语言守卫的已知例外。
 *
 * `wiring.test.ts` 的不变量是「字典里的每个键都有人用」。下面这些键**确实在用**，
 * 只是用在了静态扫描看不见的地方——键名由查表函数或后端返回值决定，源码里没有
 * `t('这个键')` 这样的字面量调用：
 *
 *   1. 错误码 → 键名映射表（`describeCatalogError`、`DownloadNodeSettings` 的
 *      `DOWNLOAD_NODE_ERRORS`）：表里只写键名字符串，真正的 `t()` 在别处。
 *   2. 平台 / 来源标签的 `labelKey` 字段（`catalogPlatforms`、`deliveryLabelKey`）。
 *   3. 「先存键名、稍后渲染」的状态（`setTagCatalogError('tagFilter.loadFailed')`）。
 *
 * 它们删掉就会在对应分支上显示成键名本身，所以必须留着。清单只应缩短：真正的
 * 孤儿键已经清空，以后新增的孤儿键会直接让守卫变红，不需要往这里登记。
 */
export const KNOWN_DYNAMIC_KEYS: readonly string[] = [
  // 目录错误码 → 文案（CatalogView 的 `describeCatalogError` 映射表）
  'catalog.errorInvalidResponse',
  'catalog.errorServer',
  // 平台筛选的 `labelKey`（components/catalogPlatforms.ts）
  'catalog.platformAll',
  // 下载来源标签（components/clientDownload.ts 的 `deliveryLabelKey`）
  'clientDownload.sourceCloudreve',
  'clientDownload.sourceGithub',
  // 下载节点错误码 → 文案（components/DownloadNodeSettings.tsx 的映射表）
  'downloadNode.errAuth',
  'downloadNode.errConflict',
  'downloadNode.errForbidden',
  'downloadNode.errGeneric',
  'downloadNode.errMasterKey',
  'downloadNode.errTimeout',
  // 标签目录读取失败时先存键名，抽屉渲染时再翻译（CatalogView → TagFilterDrawer）
  'tagFilter.loadFailed',
];

/**
 * 桌面端同类的动态键。
 *
 * 这些全部通过三元表达式或后端阶段码选中：`t(cond ? 'a' : 'b')`、`t(progress.stage)`。
 * 扫描器只认字面量参数，所以它们看起来没人用。**不要删除这些键**，删了对应分支
 * 的文案就变成键名。
 */
export const KNOWN_DYNAMIC_KEYS_DESKTOP: readonly string[] = [
  // `t(c.priority === 'single_registration' ? 'A' : 'B')` —— 三元选中，扫描看不见。
  // 曾经因为「扫描无引用」被误删，导致 AdoptModal 的候选说明变成键名。
  'adoptModal.candidateMulti',
  'adoptModal.candidateSingle',
  'modDetail.installed',
  'modDetail.installedUpdatable',
  'planPreview.actionCreate',
  'planPreview.actionMetadata',
  'planPreview.actionOverwrite',
  'planPreview.actionRemove',
  'planPreview.actionRestore',
  // 后端 `OperationProgress.Stage` 产出的稳定阶段码，前端用
  // `t(progress.stage, …)` 动态查表。键名由后端决定，所以静态扫描看不到。
  'progress.stage.applying',
  'progress.stage.committed',
  'progress.stage.committing',
  'progress.stage.initialized',
  'progress.stage.needsManualRecovery',
  'progress.stage.planned',
  'progress.stage.prepared',
  'progress.stage.rolledBack',
];

/**
 * 允许暂时保留中文残留的文件。
 *
 * 与上面的动态键不同，这些是**运行时会渲染**的中文，属于真实漏译，
 * 只是因为改动面大而留到后续。每修一个文件就从这里删掉对应条目。
 */
export const KNOWN_CJK_FILES: readonly { file: string; reason: string }[] = [
  { file: 'components/sourceConfig.ts', reason: '刷新窗口文案（已关闭自动刷新 / N 分钟），需传入 t 或改为返回结构化时长' },
  { file: 'components/reviewArchive.ts', reason: '归档下载错误文案，该模块是纯函数，需要改成错误码由组件翻译' },
  { file: 'test/appContextMock.ts', reason: '测试替身里的示例数据，不是界面文案' },
  { file: 'context/scanReport.ts', reason: '扫描报告字段名来自后端协议，不是界面文案' },
  { file: 'components/AdminPanel.tsx', reason: 'placeholder 是 GitHub token 格式示例（ghp_... 或 github_pat_...），不是自然语言' },
  { file: 'context/AppContext.tsx', reason: '前端模拟扫描报告的中文常量；该段本身是应当删除的假实现，不在此修' },
];