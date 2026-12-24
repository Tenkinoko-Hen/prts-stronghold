// 网页版「整个官网是一部动画」的独立构建。原站入口 plaza.html / vite.plaza.config.ts 不受影响。
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger, defineConfig, loadEnv, type Plugin } from 'vite';
import plazaConfig from './vite.plaza.config';

const ROOT = import.meta.dirname;
const OUT = path.join(ROOT, 'dist-anime');
const UI = path.join(ROOT, 'src/anime/ui').replace(/\\/g, '/');

// 复用原站插件里的数据瘦身（transform）与 PNG→WebP 路径改写（generateBundle），不要它的 HTML 与落盘步骤
const plaza = (plazaConfig as { plugins: unknown[]; define: Record<string, string> });
const pages = plaza.plugins.flat().find(p => (p as Plugin | null)?.name === 'prts-plaza-pages') as Plugin;

/** 编辑器、图鉴等沿用组件里的头像、徽记与弹窗，统一换成本站的画法。 */
function skin(): Plugin {
  const swap: Record<string, string> = {
    '/src/components/OperatorAvatar.tsx': `${UI}/OperatorAvatar.tsx`,
    '/src/components/StrongholdSvgIcons.tsx': `${UI}/Emblem.tsx`,
    '/src/components/ImageLightboxModal.tsx': `${UI}/Lightbox.tsx`,
    '/src/desktop/DesktopDialog.tsx': `${UI}/Dialog.tsx`,
  };
  // 组件自带的旧样式一律不要，由 src/anime/css 重写
  const dropCss = ['pactEncyclopedia.css', 'reference.css', 'manual.css', 'motion.css', 'feedbackTicket.css', 'plazaWidgets.css'];
  return {
    name: 'anime-skin',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !/^[.@]/.test(source)) return null;
      const from = importer.replace(/\\/g, '/');
      if (from.includes('/src/anime/') && dropCss.some(f => source.endsWith(`/${f}`))) return null;
      if (from.includes('/src/anime/ui/') || from.includes('/src/mobile/')) return null;
      if (dropCss.some(f => source.endsWith(`/${f}`))) return '\0anime-empty.css';
      const hit = await this.resolve(source, importer, { ...options, skipSelf: true });
      const id = hit?.id.replace(/\\/g, '/');
      const key = id && Object.keys(swap).find(k => id.endsWith(k));
      return key ? swap[key] : hit;
    },
    load(id) {
      return id === '\0anime-empty.css' ? '' : null;
    },
    // 沿用组件的文案里夹了表情符号，与本站画风不合，构建时去掉
    transform(code, id) {
      if (!/src\/plaza\/(PlazaBoardView|WebLineupEditor)\.tsx$/.test(id.replace(/\\/g, '/'))) return null;
      return { code: code.replace(/[\u{1F300}-\u{1FAFF}\u26A1\u2705]\uFE0F? ?/gu, ''), map: null };
    },
  };
}

// 不用 fs.cpSync：Windows 下遇到中文路径会让进程直接退出
function copyDir(from: string, to: string) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const [a, b] = [path.join(from, e.name), path.join(to, e.name)];
    if (e.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

// 与原广场共用、不在 public-anime 里重复存放的素材
const SHARED_ASSETS = ['bonds', 'battlefields', 'docs', 'fonts/misans'];

function output(): Plugin {
  return {
    name: 'anime-output',
    // 开发时：页面地址都进 anime.html，共用素材直接读 public/assets
    configureServer(server) {
      const base = path.join(ROOT, 'public/assets');
      const types: Record<string, string> = { '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
      server.middlewares.use((req, res, next) => {
        const pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
        const file = path.join(base, pathname.replace(/^\/assets\//, ''));
        if (SHARED_ASSETS.some(d => pathname.startsWith(`/assets/${d}/`)) && file.startsWith(base) && fs.existsSync(file)) {
          res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
          fs.createReadStream(file).pipe(res);
          return;
        }
        if (req.headers.accept?.includes('text/html') && !path.extname(pathname)) req.url = '/anime.html';
        next();
      });
    },
    writeBundle() {
      fs.renameSync(path.join(OUT, 'anime.html'), path.join(OUT, 'index.html'));
      for (const dir of SHARED_ASSETS) {
        copyDir(path.join(ROOT, 'public/assets', dir), path.join(OUT, 'assets', dir));
      }
      fs.writeFileSync(path.join(OUT, '_headers'), [
        '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin',
        '/assets/*\n  Cache-Control: public, max-age=31536000, immutable',
        '/art/*\n  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000',
        '',
      ].join('\n'), 'utf8');
    },
  };
}

// 字体走 /assets 绝对路径，由 output() 复制，构建期的「未解析」提示可以忽略
const quiet = createLogger();
const { warn, warnOnce } = quiet;
quiet.warn = (m, o) => { if (!m.includes("didn't resolve at build time")) warn(m, o); };
quiet.warnOnce = (m, o) => { if (!m.includes("didn't resolve at build time")) warnOnce(m, o); };

// 分享卡片需要绝对地址；部署到别的域名时在 .env.local 里写 ANIME_SITE_ORIGIN
const SITE_ORIGIN = (loadEnv('production', ROOT, 'ANIME_').ANIME_SITE_ORIGIN || 'https://plaza.prts325.top').replace(/\/+$/, '');

export default defineConfig({
  base: '/',
  publicDir: 'public-anime',
  plugins: [
    skin(),
    react(),
    { name: 'plaza-slim', enforce: 'pre', transform: pages.transform, generateBundle: pages.generateBundle } as Plugin,
    output(),
    { name: 'anime-origin', transformIndexHtml: { order: 'pre', handler: html => html.replaceAll('%SITE_ORIGIN%', SITE_ORIGIN) } } as Plugin,
  ],
  define: plaza.define,
  customLogger: quiet,
  build: {
    outDir: OUT,
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: path.join(ROOT, 'anime.html'),
      output: {
        entryFileNames: 'assets/app/[name]-[hash].js',
        chunkFileNames: 'assets/app/[name]-[hash].js',
        assetFileNames: 'assets/app/[name]-[hash][extname]',
        manualChunks(id) {
          const n = id.replace(/\\/g, '/');
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(n)) return 'react';
          if (n.includes('/node_modules/lucide-react/')) return 'icons';
          if (n.includes('/src/data/operatorReference.json')) return 'data-opref';
          if (n.includes('/src/data/pactEncyclopediaData.json') || n.includes('/src/data/officialBattlefields.json')) return 'data-encyclopedia';
          if (n.includes('/src/data/strongholdData.ts')) return 'data-comps';
          return undefined;
        },
      },
    },
  },
});
