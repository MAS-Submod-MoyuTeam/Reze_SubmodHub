import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG_PATH,
  NAV_PATHS,
  modDetailFrom,
  modDetailHistoryState,
  modIDFromLocation,
  navPath,
  parseRoute,
  pathForMod,
  routeActionFor,
  tabFromLocation,
} from './route.js';
import { isModLink, modIDFromLink, modShareURL } from '../../ui/mod-link.js';

const MOD = 'mod_abc123';

// 顶栏每个标签都必须有地址：地址是它能被收藏、被新窗口打开、被后退键驱动的
// 唯一依据。这组用例锁的是「标签 ↔ 路径」的映射，以及切换/关闭时的历史动作。

test('四个标签各有规范地址，目录是 /modlist', () => {
  assert.deepEqual(NAV_PATHS, {
    catalog: '/modlist',
    author: '/publish',
    reviewer: '/review',
    admin: '/setting',
  });
  assert.equal(CATALOG_PATH, '/modlist');
  assert.equal(navPath('admin'), '/setting');
});

test('地址解析回标签，结尾斜杠与别名都认', () => {
  assert.equal(tabFromLocation({ pathname: '/modlist' }), 'catalog');
  assert.equal(tabFromLocation({ pathname: '/modlist/' }), 'catalog');
  assert.equal(tabFromLocation({ pathname: '/publish' }), 'author');
  assert.equal(tabFromLocation({ pathname: '/review' }), 'reviewer');
  assert.equal(tabFromLocation({ pathname: '/setting' }), 'admin');
  // `/` 与空路径是目录的别名：老书签不能掉进空白页。
  assert.equal(tabFromLocation({ pathname: '/' }), 'catalog');
  assert.equal(tabFromLocation({ pathname: '' }), 'catalog');
  assert.equal(tabFromLocation(null), 'catalog');
  // 认不出的地址落到目录，而不是留一个没有高亮的顶栏。
  assert.equal(tabFromLocation({ pathname: '/nope' }), 'catalog');
});

test('详情地址能取出 mod id，其余地址一律 null', () => {
  assert.equal(modIDFromLocation({ pathname: `/mod/${MOD}` }), MOD);
  assert.equal(modIDFromLocation({ pathname: `/mod/${MOD}/` }), MOD);
  assert.equal(modIDFromLocation({ pathname: '/modlist' }), null);
  assert.equal(modIDFromLocation({ pathname: '/mods/' + MOD }), null);
  assert.equal(modIDFromLocation({ pathname: '/mod/' }), null);
  assert.equal(modIDFromLocation({ pathname: `/mod/${MOD}/files` }), null);
  assert.equal(modIDFromLocation({ pathname: '/mod/bad id' }), null);
  assert.equal(modIDFromLocation(null), null);
});

test('parseRoute 把地址落成「标签 + 详情」，详情只在目录上打开', () => {
  assert.deepEqual(parseRoute({ pathname: '/modlist' }), { tab: 'catalog', modID: null });
  assert.deepEqual(parseRoute({ pathname: '/setting' }), { tab: 'admin', modID: null });
  assert.deepEqual(parseRoute({ pathname: `/mod/${MOD}` }), { tab: 'catalog', modID: MOD });
});

test('切标签压一条历史，后退等于回上一个标签', () => {
  assert.deepEqual(routeActionFor({ tab: 'admin', modID: null }, { pathname: '/modlist' }), {
    kind: 'push',
    path: '/setting',
    state: null,
  });
  assert.deepEqual(routeActionFor({ tab: 'author', modID: null }, { pathname: '/modlist' }), {
    kind: 'push',
    path: '/publish',
    state: null,
  });
});

test('已经在目标标签上时不重复压历史', () => {
  assert.deepEqual(routeActionFor({ tab: 'admin', modID: null }, { pathname: '/setting' }), { kind: 'none' });
  assert.deepEqual(routeActionFor({ tab: 'admin', modID: null }, { pathname: '/setting/' }), { kind: 'none' });
});

test('/ 只是别名：换成规范地址，不多留一条记录', () => {
  assert.deepEqual(routeActionFor({ tab: 'catalog', modID: null }, { pathname: '/' }), {
    kind: 'replace',
    path: '/modlist',
  });
});

test('打开详情压一条带来源标签标记的历史', () => {
  assert.equal(pathForMod(MOD), `/mod/${MOD}`);
  assert.deepEqual(routeActionFor({ tab: 'catalog', modID: MOD }, { pathname: '/modlist' }), {
    kind: 'push',
    path: `/mod/${MOD}`,
    state: { modDetail: MOD, from: '/modlist' },
  });
});

test('已经在同一个详情地址时不重复压历史', () => {
  assert.deepEqual(routeActionFor({ tab: 'catalog', modID: MOD }, { pathname: `/mod/${MOD}` }), { kind: 'none' });
  assert.deepEqual(routeActionFor({ tab: 'catalog', modID: MOD }, { pathname: `/mod/${MOD}/` }), { kind: 'none' });
});

test('关闭自己压出来的详情、且还停在同一标签时用 back', () => {
  assert.deepEqual(
    routeActionFor(
      { tab: 'catalog', modID: null },
      { pathname: `/mod/${MOD}`, state: modDetailHistoryState(MOD, '/modlist') },
    ),
    { kind: 'back' },
  );
});

test('关闭详情时用户已换过标签：直接 replace 到目标，不闪回旧标签', () => {
  assert.deepEqual(
    routeActionFor(
      { tab: 'admin', modID: null },
      { pathname: `/mod/${MOD}`, state: modDetailHistoryState(MOD, '/modlist') },
    ),
    { kind: 'replace', path: '/setting' },
  );
});

test('关闭用户直接用链接落地的那条详情用 replace，避免把他带出站点', () => {
  assert.deepEqual(routeActionFor({ tab: 'catalog', modID: null }, { pathname: `/mod/${MOD}`, state: null }), {
    kind: 'replace',
    path: '/modlist',
  });
});

test('只认带 modDetail 标记的记录，别把别的写法当成自己的', () => {
  assert.equal(modDetailFrom(modDetailHistoryState(MOD, '/setting')), '/setting');
  assert.equal(modDetailFrom({ modDetail: MOD }), null);
  assert.equal(modDetailFrom(null), null);
  assert.equal(modDetailFrom({ other: MOD }), null);
});

test('分享出去的详情链接能被同一套规则认回来', () => {
  const url = modShareURL(MOD, 'https://example.test');
  assert.equal(url, `https://example.test/mod/${MOD}`);
  assert.equal(modIDFromLink(url), MOD);
  assert.equal(isModLink(url), true);
  assert.equal(modIDFromLocation({ pathname: `/mod/${modIDFromLink(url)}` }), MOD);
});