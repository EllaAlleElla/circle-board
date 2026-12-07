// 一条内容的排版：把附件放到正文里指定的位置，并填充自定义 HTML 里的占位符
//   正文里单独一行 #配图1 / #附件1
//   自定义 HTML 里 {{标题}} {{正文}} {{配图1}}
import { esc, renderBody } from './render.js';
import { filesHtml, isImage } from './files.js';

const MARKER = /^\s*[#＃](配图|附件)\s*(\d+)\s*$/;
const HOLDER = /\{\{\s*(标题|正文|配图\s*(\d+))\s*\}\}/g;

// 隔离框里的图片：已上传的由外层填链接；发布框预览里还没上传的直接用本地地址
const frameImg = f => `<img ${f.url ? `src="${esc(f.url)}"` : `data-img="${esc(f.path)}"`} alt="${esc(f.name)}">`;

export function layoutPost(p, usernames = []) {
  const files = Array.isArray(p.files) ? p.files : [];
  const pool = { 配图: files.filter(isImage), 附件: files.filter(f => !isImage(f)) };
  const used = new Set();
  const custom = p.html || '';
  const titleInFrame = /\{\{\s*标题\s*\}\}/.test(custom);
  const bodyInFrame = /\{\{\s*正文\s*\}\}/.test(custom);

  const body = inFrame => {
    if (!p.body) return '';
    const out = [];
    let chunk = [];
    const flush = () => { if (chunk.length) out.push(renderBody(chunk.join('\n'), usernames)); chunk = []; };
    for (const line of p.body.split('\n')) {
      const m = line.match(MARKER), f = m && pool[m[1]][m[2] - 1];
      if (!f) { chunk.push(line); continue; }          // 编号对不上就当普通文字显示
      flush();
      if (!inFrame) { used.add(f); out.push(filesHtml([f])); }
      else if (isImage(f)) { used.add(f); out.push(frameImg(f)); }
      else out.push(`<div>📎 ${esc(f.name)}（在下方下载）</div>`);   // 隔离框里点不了下载按钮
    }
    flush();
    return out.join('');
  };

  const frameCode = custom.replace(HOLDER, (all, key, n) => {
    if (key === '标题') return esc(p.title || '');
    if (key === '正文') return `<div class="post-body">${body(true)}</div>`;
    const f = pool.配图[n - 1];
    if (!f) return '';
    used.add(f);
    return frameImg(f);
  });
  const bodyHtml = bodyInFrame ? '' : body(false);
  return { titleInFrame, bodyInFrame, bodyHtml, frameCode, rest: files.filter(f => !used.has(f)) };
}

// 删掉第 num 个配图/附件后，正文和代码里的编号跟着调整
export function renumber(body, html, kind, num) {
  const lines = body.split('\n').flatMap(line => {
    const m = line.match(MARKER);
    if (!m || m[1] !== kind || +m[2] < num) return [line];
    return +m[2] === num ? [] : [`#${kind}${+m[2] - 1}`];
  });
  if (kind === '配图') html = html.replace(/\{\{\s*配图\s*(\d+)\s*\}\}/g, (all, n) => +n < num ? all : +n === num ? '' : `{{配图${n - 1}}}`);
  return { body: lines.join('\n'), html };
}
