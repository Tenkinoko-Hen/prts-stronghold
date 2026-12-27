// 从原样式表里挑出指定类名的规则：node scripts/anime/pick-css.mjs <源.css[,源.css]> <输出.css> <正则> [首行注释] [--bones]
// --bones：只留排布（display、grid、尺寸、间距、定位），颜色、描边、字号、动效一律不要
import fs from 'node:fs';
const [, , src, out, re, note = ''] = process.argv;
const want = new RegExp(re);
const bones = process.argv.includes('--bones');
const PAINT = /^(--|background(?!-size|-position|-repeat)|color|border|box-shadow|text-shadow|filter|backdrop-filter|-webkit-(backdrop|tap|mask|scrollbar|font)|mask|outline|clip-path|font|letter-spacing|text-transform|animation|transition|transform|fill|stroke|opacity|cursor|caret|accent|scrollbar|will-change|content-visibility|contain|appearance|line-height)/;
const css = src.split(',').map(f => fs.readFileSync(f, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const splitSel = s => { const r = []; let d = 0, c = ''; for (const ch of s) { if ('(['.includes(ch)) d++; if (')]'.includes(ch)) d--; if (ch === ',' && !d) { r.push(c); c = ''; } else c += ch; } return [...r, c].map(x => x.trim()).filter(Boolean); };
const frames = new Map(), used = new Set();
function walk(text, ind) {
  let o = '', i = 0;
  while (i < text.length) {
    const b = text.indexOf('{', i);
    if (b < 0) break;
    let d = 1, e = b + 1;
    while (d && e < text.length) { if (text[e] === '{') d++; if (text[e] === '}') d--; e++; }
    const head = text.slice(i, b).split(';').pop().trim().replace(/\s+/g, ' '), body = text.slice(b + 1, e - 1);
    i = e;
    if (/^@keyframes/.test(head)) { frames.set(head.split(' ')[1], `${head}{${body.replace(/\s+/g, ' ')}}\n`); continue; }
    if (head.startsWith('@')) { const inner = walk(body, ind + '  '); if (inner) o += `${ind}${head} {\n${inner}${ind}}\n`; continue; }
    const sel = splitSel(head).filter(s => want.test(s) && !(bones && /::(before|after|-webkit)|:(hover|active|focus)/.test(s)));
    if (!sel.length) continue;
    const decl = body.split(/;(?![^(]*\))/).map(x => x.trim().replace(/\s+/g, ' ')).filter(x => x && !(bones && PAINT.test(x)));
    if (!decl.length) continue;
    for (const x of decl) if (/^animation/.test(x)) for (const w of x.split(/[\s:,]+/)) used.add(w);
    o += `${ind}${sel.join(', ')} { ${decl.join('; ')}; }\n`;
  }
  return o;
}
const rules = walk(css, '');
const kf = [...frames].filter(([n]) => used.has(n)).map(f => f[1]).join('');
fs.writeFileSync(out, `/* ${note} */\n${rules}${kf}`);
console.log(out, (rules.length / 1024).toFixed(1) + ' KB', '变量：' + [...new Set([...(rules + kf).matchAll(/var\((--[\w-]+)/g)].map(m => m[1]))].join(' '));
