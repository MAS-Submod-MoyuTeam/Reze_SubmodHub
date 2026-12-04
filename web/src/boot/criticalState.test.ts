/**
 * 首屏两条关键请求的契约。
 *
 * 闸门能不能挡住闪烁，全看这里：登录态与覆盖文档必须并行、必须各自有截止时间，
 * 而且「登录态没问到」不能悄悄退化成「游客」——那会让页面用错误身份继续渲染。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOOT_SESSION_CODE, BootStateError, bootErrorCode, loadCriticalState } from './criticalState';
import type { Session } from '../../../ui/auth-api';

const SESSION: Session = {
  user: { id: 'u1', username: 'monika', display_name: 'Monika' },
  roles: ['author'],
  csrf_token: 'csrf-1',
};

const OVERRIDES = { 'header.catalog': { en: 'Mods (override)' } };

type Handler = () => Response | Promise<Response>;

/** 只认首屏这两条请求：多出来的调用直接炸，避免测试悄悄放行第三次请求。 */
function bootFetch(handlers: { session?: Handler; i18n?: Handler } = {}, calls: string[] = []) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/session')) return handlers.session ? handlers.session() : Response.json(SESSION);
    if (url.endsWith('/i18n')) {
      return handlers.i18n
        ? handlers.i18n()
        : Response.json({ revision: 4, default_language: 'zh', locales: ['zh', 'en'], overrides: OVERRIDES });
    }
    throw new Error(`unexpected request: ${url}`);
  }) as unknown as typeof fetch;
}

const run = (handlers: Parameters<typeof bootFetch>[0] = {}, calls: string[] = []) =>
  loadCriticalState({ base: '/api/v1', fetcher: bootFetch(handlers, calls), timeoutMs: 1_000 });

test('登录态与覆盖文档一起返回，作为首帧的初始值', async () => {
  const calls: string[] = [];
  const state = await run({}, calls);

  assert.equal(state.session.user?.display_name, 'Monika');
  assert.equal(state.session.csrf_token, 'csrf-1');
  assert.equal(state.overrides['header.catalog']?.en, 'Mods (override)');
  assert.equal(state.overridesUnavailable, false);
  assert.deepEqual(calls.slice().sort(), ['/api/v1/i18n', '/api/v1/session']);
});

test('两条请求并行：一条慢不会让另一条排队', async () => {
  const order: string[] = [];
  const state = await run({
    session: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push('session');
      return Response.json(SESSION);
    },
    i18n: () => {
      order.push('i18n');
      return Response.json({ revision: 1, default_language: 'zh', locales: ['zh'], overrides: {} });
    },
  });

  // i18n 在 session 之前落地，说明两条是同时在飞的。
  assert.deepEqual(order, ['i18n', 'session']);
  assert.equal(state.session.user?.id, 'u1');
});

test('覆盖文档失败不挡页面：退回基线，登录态照常', async () => {
  const state = await run({ i18n: () => new Response('', { status: 503 }) });

  assert.equal(state.overridesUnavailable, true);
  assert.deepEqual(state.overrides, {});
  assert.equal(state.session.user?.id, 'u1');
});

test('登录态失败抛可重试的错误码，而不是猜成游客', async () => {
  await assert.rejects(
    () => run({ session: () => new Response('', { status: 503 }) }),
    (error: unknown) => {
      assert.ok(error instanceof BootStateError);
      assert.equal(error.code, BOOT_SESSION_CODE);
      assert.equal(bootErrorCode(error), BOOT_SESSION_CODE);
      return true;
    },
  );
});

test('登录态超时会变成失败，不会永远转圈', async () => {
  await assert.rejects(
    () =>
      loadCriticalState({
        base: '/api/v1',
        timeoutMs: 20,
        fetcher: bootFetch({ session: () => new Promise<Response>(() => {}) }),
      }),
    (error: unknown) => bootErrorCode(error) === BOOT_SESSION_CODE,
  );
});
