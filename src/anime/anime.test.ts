import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../../scripts/anime/worker.js';
import { CAST, castOf, leadOf } from './cast';
import { pactTag } from './comp';

const env = { ASSETS: { fetch: async (r: Request) => new Response(`page:${new URL(r.url).pathname}`, { headers: { 'Content-Type': 'text/html' } }) } };
const get = (path: string, method = 'GET') => worker.fetch(new Request(`https://example.com${path}`, { method }), env);

test('页面地址回到首页，由前端路由接手', async () => {
  for (const path of ['/plaza', '/comp/plaza-1', '/comp/a.b', '/docs/lite', '/wiki?tab=weapons']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), 'page:/', path);
  }
});

test('缺失的脚本和图片返回不缓存的 404，不拿首页顶替', async () => {
  for (const path of ['/assets/app/old-hash.js', '/assets/none.webp', '/art/none.webp', '/favicon.ico']) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('Cache-Control'), 'no-store', path);
  }
  assert.equal((await get('/plaza', 'POST')).status, 404);
});

test('十个核心盟约各有一位角色，阵容总能取到主角', () => {
  assert.equal(CAST.length, 10);
  assert.equal(new Set(CAST.map(m => m.slug)).size, 10);
  assert.equal(castOf('不存在的盟约'), undefined);
  assert.ok(leadOf({ id: 'x', covenants: [] }).slug);
  assert.equal(leadOf({ id: 'x', covenants: ['6炎', '2迅捷'] }).slug, castOf('炎')?.slug);
});

test('盟约标签拆出人数与名称', () => {
  const tag = pactTag('6卡西米尔');
  assert.equal(tag.count, '6');
  assert.equal(tag.name, '卡西米尔');
  assert.equal(tag.core, true);
});
