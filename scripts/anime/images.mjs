// 准备网页版静态图：把仓库 PNG 转成 WebP，并把原画抠像后导出多档尺寸。
// 用法：node scripts/anime/images.mjs [assets|art]   需要本机有 ffmpeg；产物提交进仓库，构建时不再依赖它。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'public-anime');
const ART = path.resolve(process.env.ANIME_ART_DIR || path.join(ROOT, 'work/anime-art')); // 高清原画体积大，不进仓库
const only = process.argv[2];

const ff = (args, input) => new Promise((ok, bad) => {
  const p = spawn('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [], err = [];
  p.stdout.on('data', d => out.push(d));
  p.stderr.on('data', d => err.push(d));
  p.on('error', bad);
  p.on('close', c => (c ? bad(new Error(Buffer.concat(err).toString().slice(0, 400))) : ok(Buffer.concat(out))));
  p.stdin.on('error', () => {});
  p.stdin.end(input);
});
async function pool(jobs, n = Math.min(6, os.cpus().length)) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) await jobs[i++](); }));
}
const webp = q => ['-c:v', 'libwebp', '-quality', String(q), '-compression_level', '6', '-preset', 'drawing'];

if (only !== 'art') {
  const dirs = { avatars: [144, 82], strategies: [160, 82], battlefields: [1280, 82], aistudio: [1280, 80] };
  const jobs = [];
  for (const [dir, [max, q]] of Object.entries(dirs)) {
    const src = path.join(ROOT, 'public/assets', dir);
    for (const f of fs.readdirSync(src, { recursive: true })) {
      if (!String(f).endsWith('.png')) continue;
      const to = path.join(OUT, 'assets', dir, String(f).replace(/\.png$/, '.webp'));
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      jobs.push(() => ff(['-i', path.join(src, String(f)), '-vf', `scale='if(gte(iw,ih),min(${max},iw),-1)':'if(gte(iw,ih),-1,min(${max},ih))':flags=lanczos`, ...webp(q), to]));
    }
  }
  await pool(jobs);
  console.log(`静态图 ${jobs.length} 张`);
}

if (only !== 'assets') {
  const KEY = { yan: 'g', siracusa: 'g', victoria: 'g', ursus: 'g', iberia: 'g', lethania: 'g', sargon: 'b', egir: 'm', kazimierz: 'm', kjerag: 'm' };
  const K = { g: [0, 255, 0], b: [0, 0, 255], m: [255, 0, 255] };
  const spillOf = { g: (r, g, b) => g - Math.max(r, b), b: (r, g, b) => b - Math.max(r, g), m: (r, g, b) => Math.min(r, b) - g };
  const jobs = [], made = [];
  const put = (kind, name) => { const d = path.join(OUT, 'art', kind); fs.mkdirSync(d, { recursive: true }); return path.join(d, name); };
  for (const [slug, key] of Object.entries(KEY)) {
    const cel = path.join(ART, 'cel', `${slug}.png`), line = path.join(ART, 'line', `${slug}.png`), kv = path.join(ART, 'kv', `${slug}.png`);
    if (fs.existsSync(cel)) jobs.push(async () => {
      const W = 1024, H = 1536;
      const px = await ff(['-i', cel, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
      const sp = spillOf[key], k = K[key], near = new Uint8Array(W * H), R = 3;
      for (let i = 0; i < W * H; i++) {
        if (sp(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]) < 70) continue; // 底色都选了人物身上没有的颜色，发丝缝里的混色也算
        const x = i % W, y = (i / W) | 0;
        for (let b = Math.max(0, y - R); b <= Math.min(H - 1, y + R); b++) for (let a = Math.max(0, x - R); a <= Math.min(W - 1, x + R); a++) near[b * W + a] = 1;
      }
      for (let i = 0; i < W * H; i++) {
        const o = i * 4;
        if (!near[i]) { px[o + 3] = 255; continue; } // 只处理贴着底色的边缘，不碰人物内部
        const s = Math.max(0, sp(px[o], px[o + 1], px[o + 2]));
        let a = 1 - s / 250;
        a = a < 0.1 ? 0 : a > 0.94 ? 1 : a;
        for (let c = 0; c < 3; c++) px[o + c] = a ? Math.max(0, Math.min(255, (px[o + c] - (1 - a) * k[c]) / a)) : 0;
        const left = sp(px[o], px[o + 1], px[o + 2]); // 残余溢色压回去
        if (a && left > 0) for (let c = 0; c < 3; c++) if (k[c]) px[o + c] -= left;
        px[o + 3] = Math.round(a * 255);
      }
      for (const w of [420, 720, 1024]) await ff(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', '-vf', `scale=${w}:-1:flags=lanczos`, ...webp(w > 900 ? 84 : 86), put('cel', `${slug}-${w}.webp`)], px);
      made.push('cel/' + slug);
    });
    if (fs.existsSync(line)) jobs.push(async () => { for (const w of [420, 720, 1024]) await ff(['-i', line, '-vf', `scale=${w}:-1:flags=lanczos`, ...webp(72), put('line', `${slug}-${w}.webp`)]); made.push('line/' + slug); });
    if (fs.existsSync(kv)) jobs.push(async () => { for (const w of [480, 960, 1536]) await ff(['-i', kv, '-vf', `scale=${w}:-1:flags=lanczos`, ...webp(w > 1000 ? 84 : 82), put('kv', `${slug}-${w}.webp`)]); made.push('kv/' + slug); });
  }
  await pool(jobs, 4);
  console.log(`原画 ${made.length}/30：${made.sort().join(' ')}`);
}
