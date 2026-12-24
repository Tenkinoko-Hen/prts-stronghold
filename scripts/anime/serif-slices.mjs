// 把思源宋体可变字体（SIL OFL 1.1）实例化到最重字重，再按 unicode-range 切成 WOFF2 子集。
// 用法：node scripts/anime/serif-slices.mjs [字体路径]
// 只用 Node 内置模块，无需 fonttools。切片范围沿用仓库里 MiSans 的 56 段划分，另加一段界面标题专用字。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = process.argv[2] || 'C:/Windows/Fonts/NotoSerifSC-VF.ttf';
const OUT = path.join(ROOT, 'public-anime/assets/fonts/serif');
const CSS = path.join(ROOT, 'src/anime/css/serif.css');
const CORE = fs.readFileSync(path.join(import.meta.dirname, 'heading-chars.txt'), 'utf8');

const b = fs.readFileSync(SRC);
const u16 = o => b.readUInt16BE(o), i16 = o => b.readInt16BE(o), u32 = o => b.readUInt32BE(o);
const T = {};
for (let i = 0; i < u16(4); i++) {
  const o = 12 + i * 16;
  T[b.toString('latin1', o, o + 4)] = { o: u32(o + 8), l: u32(o + 12) };
}
const upm = u16(T.head.o + 18), longLoca = i16(T.head.o + 50) === 1;
const numGlyphs = u16(T.maxp.o + 4), numH = u16(T.hhea.o + 34);
const loca = g => (longLoca ? u32(T.loca.o + g * 4) : u16(T.loca.o + g * 2) * 2);
const adv = g => u16(T.hmtx.o + Math.min(g, numH - 1) * 4);
const lsb = g => (g < numH ? i16(T.hmtx.o + g * 4 + 2) : i16(T.hmtx.o + numH * 4 + (g - numH) * 2));

// cmap format 12 / 4
const cmap = new Map();
{
  const base = T.cmap.o;
  let best = 0;
  for (let i = 0; i < u16(base + 2); i++) {
    const o = base + u32(base + 4 + i * 8 + 4);
    if (u16(o) === 12) best = o;
  }
  if (!best) throw new Error('字体缺少 format 12 cmap');
  for (let i = 0; i < u32(best + 12); i++) {
    const o = best + 16 + i * 12;
    for (let c = u32(o), g = u32(o + 8); c <= u32(o + 4); c++, g++) cmap.set(c, g);
  }
}

// ---- gvar：取轴最大值（归一化坐标 1）处的增量 ----
const G = T.gvar.o, axes = u16(G + 4), sharedN = u16(G + 6), sharedO = G + u32(G + 8);
if (axes !== 1) throw new Error('只支持单轴 wght 字体');
const gvLong = u16(G + 14) & 1, gvData = G + u32(G + 16);
const gvOff = g => (gvLong ? u32(G + 20 + g * 4) : u16(G + 20 + g * 2) * 2);
const f2 = o => i16(o) / 16384;

function readPoints(p, n) {
  let c = b[p++];
  if (c === 0) return [null, p];
  if (c & 0x80) c = ((c & 0x7f) << 8) | b[p++];
  const out = [];
  let v = 0;
  while (out.length < c) {
    const h = b[p++];
    for (let i = 0; i <= (h & 0x7f); i++) {
      if (h & 0x80) { v += u16(p); p += 2; } else v += b[p++];
      out.push(v);
    }
  }
  return [out, p];
}
function readDeltas(p, n) {
  const out = [];
  while (out.length < n) {
    const h = b[p++], c = (h & 0x3f) + 1;
    for (let i = 0; i < c; i++) {
      if (h & 0x80) out.push(0);
      else if (h & 0x40) { out.push(i16(p)); p += 2; } else out.push(b.readInt8(p++));
    }
  }
  return [out, p];
}
/** 未显式给出的点按轮廓内插（IUP）。 */
function iup(orig, d, has, ends) {
  let s = 0;
  for (const e of ends) {
    const idx = [];
    for (let i = s; i <= e; i++) if (has[i]) idx.push(i);
    if (idx.length && idx.length < e - s + 1) {
      for (let k = 0; k < idx.length; k++) {
        const a = idx[k], z = idx[(k + 1) % idx.length];
        for (let i = a === e ? s : a + 1; i !== z; i = i === e ? s : i + 1) {
          let [p1, p2, d1, d2] = [orig[a], orig[z], d[a], d[z]];
          if (p1 > p2) [p1, p2, d1, d2] = [p2, p1, d2, d1];
          const x = orig[i];
          d[i] = p1 === p2 ? (d1 === d2 ? d1 : 0) : x <= p1 ? d1 : x >= p2 ? d2 : d1 + ((x - p1) * (d2 - d1)) / (p2 - p1);
        }
      }
    }
    s = e + 1;
  }
}
function deltasFor(g, xs, ys, ends) {
  const n = xs.length, dx = new Float64Array(n), dy = new Float64Array(n);
  const o = gvData + gvOff(g);
  if (gvOff(g + 1) === gvOff(g)) return [dx, dy];
  const cnt = u16(o);
  let h = o + 4, p = o + u16(o + 2), shared = null;
  if (cnt & 0x8000) [shared, p] = readPoints(p, n);
  for (let t = 0; t < (cnt & 0xfff); t++) {
    const size = u16(h), ti = u16(h + 2);
    h += 4;
    let peak;
    if (ti & 0x8000) { peak = f2(h); h += 2; } else peak = f2(sharedO + (ti & 0xfff) * 2);
    let start = Math.min(0, peak), end = Math.max(0, peak);
    if (ti & 0x4000) { start = f2(h); end = f2(h + 2); h += 4; }
    const scalar = peak === 0 || peak === 1 ? 1 : 1 < start || 1 >= end ? 0 : (end - 1) / (end - peak);
    let q = p;
    p += size;
    if (!scalar) continue;
    let pts = shared, tx, ty;
    if (ti & 0x2000) [pts, q] = readPoints(q, n);
    const m = pts ? pts.length : n;
    [tx, q] = readDeltas(q, m);
    [ty, q] = readDeltas(q, m);
    if (!pts) {
      for (let i = 0; i < n; i++) { dx[i] += tx[i] * scalar; dy[i] += ty[i] * scalar; }
    } else {
      const ax = new Float64Array(n), ay = new Float64Array(n), has = new Uint8Array(n);
      pts.forEach((i, k) => { ax[i] = tx[k]; ay[i] = ty[k]; has[i] = 1; });
      if (ends) { iup(xs, ax, has, ends); iup(ys, ay, has, ends); }
      for (let i = 0; i < n; i++) { dx[i] += ax[i] * scalar; dy[i] += ay[i] * scalar; }
    }
  }
  return [dx, dy];
}

// ---- 单字形实例化 ----
const cache = new Map();
function glyph(g) {
  if (cache.has(g)) return cache.get(g);
  const s = T.glyf.o + loca(g), e = T.glyf.o + loca(g + 1);
  const A = adv(g);
  let res;
  if (s === e) {
    const [dx] = deltasFor(g, [0, A, 0, 0], [0, 0, 0, 0], []);
    res = { data: Buffer.alloc(0), adv: Math.round(A + dx[1] - dx[0]), lsb: 0, comps: [], pts: 0, ends: 0 };
  } else {
    const nc = i16(s), xMin = i16(s + 2);
    let p = s + 10;
    if (nc >= 0) {
      const ends = [];
      for (let i = 0; i < nc; i++, p += 2) ends.push(u16(p));
      const n = nc ? ends[nc - 1] + 1 : 0;
      p += 2 + u16(p);
      const fl = [];
      while (fl.length < n) {
        const f = b[p++];
        fl.push(f);
        if (f & 8) for (let r = b[p++]; r > 0; r--) fl.push(f);
      }
      const read = (sh, same) => {
        const out = [];
        let v = 0;
        for (const f of fl) {
          if (f & sh) v += f & same ? b[p++] : -b[p++];
          else if (!(f & same)) { v += i16(p); p += 2; }
          out.push(v);
        }
        return out;
      };
      const xs = read(2, 16), ys = read(4, 32), l = xMin - lsb(g);
      const [dx, dy] = deltasFor(g, [...xs, l, l + A, 0, 0], [...ys, 0, 0, 0, 0], ends);
      const left = Math.round(l + dx[n]), right = Math.round(l + A + dx[n + 1]);
      const X = xs.map((v, i) => Math.round(v + dx[i]) - left), Y = ys.map((v, i) => Math.round(v + dy[i]));
      const box = n ? [Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y)] : [0, 0, 0, 0];
      const head = Buffer.alloc(10 + nc * 2 + 2);
      [nc, ...box].forEach((v, i) => head.writeInt16BE(v, i * 2));
      ends.forEach((v, i) => head.writeUInt16BE(v, 10 + i * 2));
      const F = [], bx = [], by = [];
      let px = 0, py = 0;
      for (let i = 0; i < n; i++) {
        let f = (fl[i] & 1) | (i === 0 ? 0x40 : 0); // 0x40：轮廓有重叠，避免部分系统渲染出缝
        const ex = X[i] - px, ey = Y[i] - py;
        px = X[i]; py = Y[i];
        if (ex === 0) f |= 16; else if (Math.abs(ex) < 256) { f |= 2 | (ex > 0 ? 16 : 0); bx.push(Math.abs(ex)); } else bx.push((ex >> 8) & 255, ex & 255);
        if (ey === 0) f |= 32; else if (Math.abs(ey) < 256) { f |= 4 | (ey > 0 ? 32 : 0); by.push(Math.abs(ey)); } else by.push((ey >> 8) & 255, ey & 255);
        F.push(f);
      }
      const rl = [];
      for (let i = 0; i < n;) {
        let r = 0;
        while (r < 255 && i + r + 1 < n && F[i + r + 1] === F[i]) r++;
        if (r > 1) rl.push(F[i] | 8, r); else { r = 0; rl.push(F[i]); }
        i += r + 1;
      }
      res = { data: Buffer.concat([head, Buffer.from([...rl, ...bx, ...by])]), adv: right - left, lsb: box[0], comps: [], box, pts: n, ends: nc };
    } else {
      const start = p, comps = [];
      for (let more = true; more;) {
        const f = u16(p), at = p;
        p += 4 + (f & 1 ? 4 : 2) + (f & 8 ? 2 : f & 0x40 ? 4 : f & 0x80 ? 8 : 0);
        if (!(f & 2)) throw new Error('不支持按点对齐的复合字形');
        comps.push({ f, g: u16(at + 2), x: f & 1 ? i16(at + 4) : b.readInt8(at + 4), y: f & 1 ? i16(at + 6) : b.readInt8(at + 5), tail: b.subarray(at + 4 + (f & 1 ? 4 : 2), p) });
        more = Boolean(f & 0x20);
      }
      const l = xMin - lsb(g), n = comps.length;
      const [dx, dy] = deltasFor(g, [...comps.map(c => c.x), l, l + A, 0, 0], [...comps.map(c => c.y), 0, 0, 0, 0], null);
      const left = Math.round(l + dx[n]), right = Math.round(l + A + dx[n + 1]);
      const box = [1e9, 1e9, -1e9, -1e9], parts = [];
      comps.forEach((c, i) => {
        c.x = Math.round(c.x + dx[i]) - left;
        c.y = Math.round(c.y + dy[i]);
        const q = glyph(c.g).box;
        if (q) { box[0] = Math.min(box[0], q[0] + c.x); box[1] = Math.min(box[1], q[1] + c.y); box[2] = Math.max(box[2], q[2] + c.x); box[3] = Math.max(box[3], q[3] + c.y); }
        const h = Buffer.alloc(8);
        h.writeUInt16BE((c.f | 1) & ~0x100, 0); h.writeInt16BE(c.x, 4); h.writeInt16BE(c.y, 6);
        parts.push(h, Buffer.from(c.tail));
      });
      const head = Buffer.alloc(10);
      [-1, ...box].forEach((v, i) => head.writeInt16BE(v, i * 2));
      res = { data: Buffer.concat([head, ...parts]), adv: right - left, lsb: box[0], comps, box, pts: 0, ends: 0 };
    }
  }
  cache.set(g, res);
  return res;
}

// ---- 组装 sfnt 表并封成 WOFF2 ----
const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx'];
const pad4 = x => Buffer.concat([x, Buffer.alloc((4 - (x.length % 4)) % 4)]);
const base128 = v => { const o = [v & 127]; while ((v >>>= 7)) o.unshift((v & 127) | 128); return Buffer.from(o); };
function nameTable() {
  const o = T.name.o, st = o + u16(o + 4), keep = [];
  for (let i = 0; i < u16(o + 2); i++) {
    const r = o + 6 + i * 12, id = u16(r + 6);
    if (u16(r) === 3 && u16(r + 4) === 0x409 && [0, 13, 14].includes(id)) keep.push([id, b.subarray(st + u16(r + 10), st + u16(r + 10) + u16(r + 8))]);
  }
  for (const [id, t] of [[1, 'WS Serif'], [2, 'Regular'], [4, 'WS Serif'], [6, 'WSSerif-Black']]) keep.push([id, Buffer.from(t, 'utf16le').swap16()]);
  keep.sort((x, y) => x[0] - y[0]);
  const h = Buffer.alloc(6 + keep.length * 12);
  h.writeUInt16BE(keep.length, 2); h.writeUInt16BE(h.length, 4);
  let off = 0;
  keep.forEach(([id, d], i) => { [3, 1, 0x409, id, d.length, off].forEach((v, k) => h.writeUInt16BE(v, 6 + i * 12 + k * 2)); off += d.length; });
  return Buffer.concat([h, ...keep.map(k => k[1])]);
}
const NAME = nameTable();
function build(chars) {
  // 英文直引号实例化后与原字体不一致，留给界面字体
  const cps = [...new Set(chars)].filter(c => c !== 0x22 && c !== 0x27 && cmap.has(c)).sort((x, y) => x - y);
  if (!cps.length) return null;
  const ids = [0], map = new Map([[0, 0]]);
  const add = g => { if (map.has(g)) return; map.set(g, ids.length); ids.push(g); glyph(g).comps.forEach(c => add(c.g)); };
  cps.forEach(c => add(cmap.get(c)));
  const gl = [], lo = [0], hm = Buffer.alloc(ids.length * 4);
  let len = 0, mp = 0, mc = 0;
  ids.forEach((g, i) => {
    const r = glyph(g);
    let d = Buffer.from(r.data);
    let q = 10;
    for (const c of r.comps) { d.writeUInt16BE(map.get(c.g), q + 2); q += 8 + c.tail.length; }
    d = pad4(d);
    gl.push(d); len += d.length; lo.push(len);
    hm.writeUInt16BE(r.adv, i * 4); hm.writeInt16BE(r.lsb, i * 4 + 2);
    mp = Math.max(mp, r.pts); mc = Math.max(mc, r.ends);
  });
  // 竖排度量：每字高一个 em，字身顶边在基线上方 0.88em
  const vmtx = Buffer.alloc(2 + ids.length * 2);
  vmtx.writeUInt16BE(upm, 0);
  ids.forEach((g, i) => { const box = glyph(g).box; vmtx.writeInt16BE(box ? Math.round(upm * 0.88) - box[3] : 0, 2 + i * 2); });
  const vhea = Buffer.alloc(36);
  vhea.writeUInt32BE(0x00011000, 0); vhea.writeInt16BE(upm / 2, 4); vhea.writeInt16BE(-upm / 2, 6); vhea.writeUInt16BE(upm, 10); vhea.writeInt16BE(1, 20); vhea.writeUInt16BE(1, 34);
  const locaT = Buffer.alloc(lo.length * 4); lo.forEach((v, i) => locaT.writeUInt32BE(v, i * 4));
  const take = t => Buffer.from(b.subarray(T[t].o, T[t].o + T[t].l));
  const head = take('head'); head.writeUInt32BE(0, 8); head.writeInt16BE(1, 50); head.writeUInt16BE(head.readUInt16BE(16) | 0x0800, 16);
  const hhea = take('hhea'); hhea.writeUInt16BE(ids.length, 34);
  const maxp = Buffer.alloc(32); maxp.writeUInt32BE(0x10000, 0);
  [ids.length, mp, mc, 4096, 64, 1, 0, 0, 0, 0, 0, 0, 16, 4].forEach((v, i) => maxp.writeUInt16BE(v, 4 + i * 2));
  const os2 = take('OS/2'); os2.writeUInt16BE(900, 4); os2.writeUInt16BE(Math.min(cps[0], 65535), 64); os2.writeUInt16BE(Math.min(cps.at(-1), 65535), 66);
  const post = Buffer.alloc(32); post.writeUInt32BE(0x30000, 0); post.writeInt16BE(-100, 8); post.writeInt16BE(50, 10);
  const groups = [];
  for (const c of cps) { const g = map.get(cmap.get(c)), l = groups.at(-1); if (l && c === l[1] + 1 && g === l[2] + c - l[0]) l[1] = c; else groups.push([c, c, g]); }
  const cm = Buffer.alloc(12 + 16 + groups.length * 12);
  [0, 1, 3, 10].forEach((v, i) => cm.writeUInt16BE(v, i * 2)); cm.writeUInt32BE(12, 8);
  cm.writeUInt16BE(12, 12); cm.writeUInt32BE(16 + groups.length * 12, 16); cm.writeUInt32BE(groups.length, 24);
  groups.forEach((r, i) => r.forEach((v, k) => cm.writeUInt32BE(v, 28 + i * 12 + k * 4)));
  const tables = { cmap: cm, head, hhea, hmtx: hm, maxp, name: NAME, 'OS/2': os2, post, glyf: Buffer.concat(gl), loca: locaT, vhea, vmtx };
  const tags = Object.keys(tables), dir = [];
  let sfnt = 12 + tags.length * 16;
  for (const t of tags) {
    const v3 = t === 'glyf' || t === 'loca' ? 0xc0 : 0; // glyf/loca 的「不变换」标记是 3
    dir.push(Buffer.from([KNOWN.indexOf(t) | v3]), base128(tables[t].length));
    sfnt += Math.ceil(tables[t].length / 4) * 4;
  }
  const raw = Buffer.concat(tags.map(t => tables[t]));
  const comp = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_FONT, [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 22 } });
  const D = Buffer.concat(dir), h = Buffer.alloc(48);
  h.writeUInt32BE(0x774f4632, 0); h.writeUInt32BE(0x10000, 4); h.writeUInt16BE(tags.length, 12); h.writeUInt32BE(sfnt, 16); h.writeUInt32BE(comp.length, 20); h.writeUInt16BE(1, 24);
  const file = pad4(Buffer.concat([h, D, comp]));
  file.writeUInt32BE(file.length, 8);
  return { file, cps };
}
const ranges = cps => { const r = []; for (const c of cps) { const l = r.at(-1); if (l && c === l[1] + 1) l[1] = c; else r.push([c, c]); } return r.map(([x, y]) => 'U+' + x.toString(16) + (y > x ? '-' + y.toString(16) : '')).join(','); };

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const slices = [...fs.readFileSync(path.join(ROOT, 'src/shared/misansFont.css'), 'utf8').matchAll(/unicode-range:\s*([^;]+);/g)].map(m => m[1].split(',').flatMap(r => {
  const [x, y] = r.trim().replace(/^U\+/i, '').split('-').map(v => parseInt(v, 16));
  return Array.from({ length: (y ?? x) - x + 1 }, (_, i) => x + i);
}));
let css = '/* 由 scripts/anime/serif-slices.mjs 生成：思源宋体（SIL OFL 1.1）最重字重子集 */\n', total = 0;
const face = (n, r) => `@font-face{font-family:"WS Serif";font-weight:900;font-display:swap;src:url("/assets/fonts/serif/${n}") format("woff2");unicode-range:${r}}\n`;
slices.forEach((s, i) => { const r = build(s); if (!r) return; fs.writeFileSync(path.join(OUT, `${i}.woff2`), r.file); total += r.file.length; css += face(`${i}.woff2`, ranges(r.cps)); });
const core = build([...CORE.replace(/\s/g, '') + ' '].map(c => c.codePointAt(0)));
fs.writeFileSync(path.join(OUT, 'core.woff2'), core.file);
css += face('core.woff2', ranges(core.cps)); // 放最后：重叠范围内后声明者优先
fs.writeFileSync(CSS, css);
console.log(`upm ${upm}，字形 ${numGlyphs}，切片 ${slices.length}，合计 ${(total / 1048576).toFixed(2)} MB，标题专用 ${core.cps.length} 字 ${(core.file.length / 1024).toFixed(0)} KB`);
