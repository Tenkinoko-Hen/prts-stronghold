// 静态文件由平台直接返回，只有找不到文件的请求才会进到这里。
// 缺失的脚本、图片必须是不缓存的 404：若拿首页顶替，发布过程中的用户会把 HTML 当脚本缓存下来，页面再也打不开。
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isFile = /^\/(assets|art)\//.test(url.pathname) || (!url.pathname.startsWith('/comp/') && /\.[a-z0-9]{2,5}$/i.test(url.pathname));
    if (isFile || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return env.ASSETS.fetch(new Request(new URL('/', url), request));
  },
};
