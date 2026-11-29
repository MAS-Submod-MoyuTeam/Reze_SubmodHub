/**
 * 例外清单自检：保证 `wiring-baseline.ts` 里的动态键不会腐化成摆设。
 *
 * 两条规则互为保险：
 *
 * 1. 清单里的每一条都必须**仍然真的在字典里**。键被删掉了、文件被重命名了，
 *    清单里留着幽灵条目，将来同一位置的守卫就形同不存在。
 * 2. 清单里的每一条都必须**仍然只有动态引用**。如果哪天有人把它接成了
 *    字面量 `t('…')`，那它就该从清单里毕业，而不是继续被豁免——完整的豁免清单
 *    会慢慢把守卫淹没。
 *
 * 换句话说：这个测试失败时，通常不是「基线错了」，而是「你该收债了」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_CJK_FILES, KNOWN_DYNAMIC_KEYS, KNOWN_DYNAMIC_KEYS_DESKTOP } from './wiring-baseline';
import { auditUi } from './wiring-audit';

// web/src/i18n/x.test.ts 相对仓库根是三层上跳：i18n -> src -> web -> 仓库根。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const webAudit = () =>
  auditUi([join(repoRoot, 'web/src'), join(repoRoot, 'ui')], join(repoRoot, 'web/src/i18n/messages'));
const desktopAudit = () =>
  auditUi(join(repoRoot, 'clients/desktop/src'), join(repoRoot, 'clients/desktop/src/i18n/messages'));

const dictionaryText = () =>
  ['web/src/i18n/messages/zh.ts', 'web/src/i18n/messages/zh-author.ts', 'web/src/i18n/messages/zh-workbench.ts']
    .map((file) => readFileSync(join(repoRoot, file), 'utf-8'))
    .join('\n');
const desktopDictionaryText = () =>
  readFileSync(join(repoRoot, 'clients/desktop/src/i18n/messages/zh.ts'), 'utf-8');

test('web 动态键都还在字典里（幽灵条目会让豁免失去意义）', () => {
  const all = dictionaryText();
  const ghosts = KNOWN_DYNAMIC_KEYS.filter((key) => !all.includes(`'${key}':`));
  assert.deepEqual(ghosts, [], `这些键已从字典消失，请从 wiring-baseline.ts 删除：${ghosts.join(', ')}`);
});

test('web 动态键确实仍然只有动态引用', () => {
  const live = new Set(webAudit().unused);
  const promoted = KNOWN_DYNAMIC_KEYS.filter((key) => !live.has(key));
  assert.deepEqual(
    promoted,
    [],
    `这些键现在已被字面量引用，请从 wiring-baseline.ts 删除：${promoted.join(', ')}`,
  );
});

test('桌面端动态键都还在字典里', () => {
  const all = desktopDictionaryText();
  const ghosts = KNOWN_DYNAMIC_KEYS_DESKTOP.filter((key) => !all.includes(`'${key}':`));
  assert.deepEqual(ghosts, [], `这些键已从字典消失，请从 wiring-baseline.ts 删除：${ghosts.join(', ')}`);
});

test('桌面端动态键确实仍然只有动态引用', () => {
  const live = new Set(desktopAudit().unused);
  const promoted = KNOWN_DYNAMIC_KEYS_DESKTOP.filter((key) => !live.has(key));
  assert.deepEqual(
    promoted,
    [],
    `这些键现在已被字面量引用，请从 wiring-baseline.ts 删除：${promoted.join(', ')}`,
  );
});

test('中文残留基线只应缩短：每个文件都必须仍然真的含中文', () => {
  const live = new Set(webAudit().cjk);
  const stale = KNOWN_CJK_FILES.filter((entry) => ![...live].some((hit) => hit.includes(entry.file))).map(
    (entry) => entry.file,
  );
  assert.deepEqual(stale, [], `这些文件已经没有硬编码中文了。请从 wiring-baseline.ts 删除：${stale.join(', ')}`);
});