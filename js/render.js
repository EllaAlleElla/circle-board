// 文本渲染、外链预览、头像
import { parseMarkup } from './markup.js';
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const TAGS = { '**': ['<b>', '</b>'], '*': ['<i>', '</i>'], '__': ['<u>', '</u>'], '~~': ['<s>', '</s>'] };
const SPOILER = ['<span class="spoiler" tabindex="0" title="点击显示/遮挡"><span>', '</span></span>'];

function runsToHtml(runs, { mre, editor }) {
  let out = '', stack = [];
  const tag = d => d === '||' ? (editor ? ['<mark>', '</mark>'] : SPOILER) : TAGS[d];
  for (const r of runs) {
    const want = ['||', '__', '~~', '**', '*'].filter(d => r.m.includes(d));
    let k = 0; while (k < stack.length && stack[k] === want[k]) k++;
    out += stack.slice(k).reverse().map(d => tag(d)[1]).join('') + want.slice(k).map(d => tag(d)[0]).join('');
    stack = want;
    let h = esc(r.t);
    if (r.href) h = editor ? `<a data-href="${esc(r.href)}">${h}</a>` : r.href.startsWith('#')
      ? `<a class="floor-ref" tabindex="0" data-act="floor" data-floor="${esc(r.href.slice(1).replace(/楼$/, ''))}">${h}</a>`
      : `<a href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">${h}</a>`;
    else if (r.m.includes('`')) h = `<code>${h}</code>`;
    else if (r.url && !editor) h = `<a href="${h}" target="_blank" rel="noopener noreferrer">${h}</a>`;
    else {
      if (mre) h = h.replace(mre, m => `<span class="mention">${m}</span>`);
      // 正文里直接写 #3楼 / #首楼 也能点
      if (!editor) h = h.replace(/[#＃](\d{1,5}|首)楼/g, (m, n) => `<a class="floor-ref" tabindex="0" data-act="floor" data-floor="${n}">${m}</a>`);
    }
    out += h;
  }
  return out + stack.reverse().map(d => tag(d)[1]).join('');
}

export function linesToHtml(lines, opts = {}) {
  let out = '', open = '';
  const WRAP = { q: 'blockquote', ul: 'ul', ol: 'ol' };
  for (const l of lines) {
    const wrap = WRAP[l.type] || '';
    if (wrap !== open) {
      if (open) out += `</${open}>`;
      if (wrap) out += wrap === 'ol' ? `<ol start="${l.num || 1}">` : `<${wrap}>`;
      open = wrap;
    }
    const inner = runsToHtml(l.runs, opts) || '<br>';
    out += l.type === 'h' ? `<h4>${inner}</h4>` : (l.type === 'ul' || l.type === 'ol') ? `<li>${inner}</li>` : `<div>${inner}</div>`;
  }
  return out + (open ? `</${open}>` : '');
}

const mentionRe = names => names.length
  ? new RegExp('@(?:' + [...names].sort((a, b) => b.length - a.length).map(n => reEsc(esc(n))).join('|') + ')', 'gi') : null;

// 正文：支持格式、遮挡、链接、@用户名高亮
export function renderBody(text, usernames = []) {
  return linesToHtml(parseMarkup(text), { mre: mentionRe(usernames) });
}
// 单行场合（个性签名）
export function renderInline(text) {
  return parseMarkup(String(text ?? '').replace(/\n/g, ' '))[0].runs.length
    ? runsToHtml(parseMarkup(String(text).replace(/\n/g, ' '))[0].runs, {}) : '';
}

// ---------- 自定义 HTML / CSS ----------
// 安全要点：放进隔离框（iframe），sandbox 里绝对不能加 allow-scripts。
// 否则任何人发的帖子都能读走看帖人的登录凭证（和 allow-same-origin 同时开等于没隔离）。
// allow-same-origin 只是为了让外层能量出内容高度；脚本被禁用，所以里面什么也执行不了。
const FRAME_HEAD = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data:; form-action 'none'">
<base target="_blank">
<style>html{overflow-wrap:anywhere}body{margin:0;display:flow-root;line-height:1.6}img,video,table{max-width:100%}
.post-body{white-space:pre-wrap}.post-body h4{margin:.4em 0 .2em;font-size:1.15em}.post-body blockquote{margin:.3em 0;padding:2px 10px;border-left:3px solid currentColor}
.post-body ul,.post-body ol{margin:.2em 0;padding-left:1.6em}.mention{font-weight:600}
.spoiler{background:#000;cursor:pointer;padding:0 2px}.spoiler>span{opacity:0}.spoiler:focus{background:rgba(127,127,127,.25)}.spoiler:focus>span{opacity:1}</style>`;

export function htmlFrame(code, { full = false } = {}) {
  return `<iframe class="custom-html" data-max="${full ? 20000 : 520}" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="自定义内容" srcdoc="${esc(FRAME_HEAD + code)}"></iframe>`;
}

// 让隔离框沿用当前主题的字体颜色，并按内容调整高度
export function fitFrame(frame) {
  const doc = frame.contentDocument; if (!doc?.body) return;
  const outer = getComputedStyle(frame);
  Object.assign(doc.documentElement.style, { color: outer.color, fontFamily: outer.fontFamily, fontSize: outer.fontSize, colorScheme: outer.colorScheme });
  const fit = () => {
    const h = Math.ceil(doc.body.getBoundingClientRect().height), max = +frame.dataset.max;
    frame.style.height = Math.min(h, max) + 'px';
    const more = frame.nextElementSibling;
    if (more?.classList.contains('html-more')) more.classList.toggle('hide', h <= max);
  };
  fit();
  // 隔离框里不能运行脚本，展开 <details> 之类的变化收不到通知，所以定时量一下；框被移除后自动停止
  const timer = setInterval(() => frame.isConnected && frame.contentDocument === doc ? fit() : clearInterval(timer), 400);
}

// 链接预览用：遮挡起来的链接不生成预览，免得剧透
export function extractUrls(text) {
  const urls = parseMarkup(text).flatMap(l => l.runs.filter(r => r.url && !r.m.includes('||')).map(r => r.t));
  return [...new Set(urls)].slice(0, 4);
}

const SITE_LABELS = {
  'steamcommunity.com': 'Steam 社区', 'store.steampowered.com': 'Steam 商店',
  'bilibili.com': '哔哩哔哩', 'm.bilibili.com': '哔哩哔哩', 'space.bilibili.com': 'B站 · 个人空间',
  'b23.tv': '哔哩哔哩（短链）', 'weibo.com': '微博', 'github.com': 'GitHub',
  'zhihu.com': '知乎', 'douban.com': '豆瓣', 'xiaohongshu.com': '小红书',
  'twitter.com': 'Twitter', 'x.com': 'X', 'pixiv.net': 'Pixiv', 'archiveofourown.org': 'AO3',
  'youtube.com': 'YouTube', 'music.163.com': '网易云音乐', 'lofter.com': 'LOFTER',
};

// 外链预览：能内嵌的内嵌（B站 / Steam / YouTube / 网易云 / 图片），其余显示链接卡片
export function previewHtml(url) {
  let u; try { u = new URL(url); } catch { return ''; }
  const host = u.hostname.replace(/^www\./, '');
  const link = `<a class="pv-src" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(host + (u.pathname.length > 1 ? u.pathname : ''))}</a>`;
  let m;

  if (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(u.pathname))
    return `<a class="pv pv-img" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(url)}" alt=""></a>`;

  if (/(^|\.)bilibili\.com$/.test(host) && (m = u.pathname.match(/\/video\/(BV\w+|av\d+)/i))) {
    const id = m[1], q = /^av/i.test(id) ? 'aid=' + id.slice(2) : 'bvid=' + id;
    const p = parseInt(u.searchParams.get('p')) || 1;
    return `<div class="pv"><div class="pv-frame"><iframe loading="lazy" allowfullscreen scrolling="no" src="https://player.bilibili.com/player.html?${q}&page=${p}&autoplay=0&high_quality=1"></iframe></div><div class="pv-cap">📺 哔哩哔哩 ${link}</div></div>`;
  }

  if (host === 'store.steampowered.com' && (m = u.pathname.match(/\/app\/(\d+)/)))
    return `<div class="pv"><iframe class="pv-steam" loading="lazy" src="https://store.steampowered.com/widget/${m[1]}/" frameborder="0"></iframe><div class="pv-cap">🎮 Steam ${link}</div></div>`;

  let yt = null;
  if (host === 'youtu.be') yt = u.pathname.slice(1);
  else if (host.endsWith('youtube.com')) yt = u.searchParams.get('v') || (u.pathname.match(/\/(?:embed|shorts)\/([\w-]+)/) || [])[1];
  if (yt) return `<div class="pv"><div class="pv-frame"><iframe loading="lazy" allowfullscreen src="https://www.youtube-nocookie.com/embed/${esc(yt)}"></iframe></div><div class="pv-cap">▶ YouTube ${link}</div></div>`;

  if (host === 'music.163.com' && (m = url.match(/[?&]id=(\d+)/)) && /song/.test(url))
    return `<div class="pv"><iframe loading="lazy" frameborder="0" width="100%" height="86" src="https://music.163.com/outchain/player?type=2&id=${m[1]}&auto=0&height=66"></iframe><div class="pv-cap">🎵 网易云音乐 ${link}</div></div>`;

  const label = SITE_LABELS[host] || Object.entries(SITE_LABELS).find(([k]) => host.endsWith('.' + k))?.[1] || host;
  return `<a class="pv pv-card" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span class="pv-ico">${esc(label[0])}</span><span><b>${esc(label)}</b><small>${esc(url.length > 70 ? url.slice(0, 70) + '…' : url)}</small></span></a>`;
}

// ---------- 头像：DiceBear 开源头像库（非 AI 生成）或自己上传 ----------
export const AVATAR_STYLES = [
  ['lorelei', 'Lorelei'], ['notionists', 'Notionists'], ['open-peeps', 'Open Peeps'], ['thumbs', 'Thumbs'],
  ['pixel-art', '像素'], ['adventurer', 'Adventurer'], ['micah', 'Micah'], ['big-smile', 'Big Smile'],
  ['fun-emoji', 'Fun Emoji'], ['bottts', '机器人'], ['croodles', '涂鸦'], ['miniavs', 'Miniavs'],
  ['personas', 'Personas'], ['avataaars', 'Avataaars'], ['shapes', '几何'], ['identicon', 'Identicon'],
];

export function avatarUrl(a) {
  if (a?.type === 'img' && a.data) return a.data;
  const p = new URLSearchParams({ seed: a?.seed || '?' });
  if (a?.bg) p.set('backgroundColor', a.bg.replace('#', ''));
  if (a?.flip) p.set('flip', 'true');
  return `https://api.dicebear.com/9.x/${encodeURIComponent(a?.style || 'thumbs')}/svg?${p}`;
}

// 图片加载失败时，底下的首字母色块自动露出来
export function avatarHtml(profile, size = 40) {
  const name = profile?.display_name || profile?.username || '?';
  const hue = [...String(profile?.username || name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return `<span class="av" style="--s:${size}px;--h:${hue}" data-l="${esc([...name][0] || '?')}"><img src="${esc(avatarUrl(profile?.avatar))}" alt="" loading="lazy" onerror="this.remove()"></span>`;
}

export function fileToAvatar(file, size = 128) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = size;
      const s = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', .85));
    };
    img.onerror = () => rej(new Error('图片读取失败'));
    img.src = url;
  });
}

export function timeAgo(iso) {
  const d = new Date(iso), s = (Date.now() - d) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 86400 * 7) return Math.floor(s / 86400) + ' 天前';
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
}
