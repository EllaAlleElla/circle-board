// 文本渲染、外链预览、头像
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const URL_SPLIT = /(https?:\/\/[^\s<>"'，。！？、）)】」]+)/g;

// 轻量格式：**粗体** *斜体* ~~删除~~ `代码`，链接自动识别，@用户名 高亮
export function renderBody(text, usernames = []) {
  const names = [...usernames].sort((a, b) => b.length - a.length).map(n => reEsc(esc(n)));
  const mre = names.length ? new RegExp('@(?:' + names.join('|') + ')', 'gi') : null;
  return String(text ?? '').split(URL_SPLIT).map((p, i) => {
    if (i % 2) return `<a href="${esc(p)}" target="_blank" rel="noopener noreferrer">${esc(p)}</a>`;
    let h = esc(p)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
    if (mre) h = h.replace(mre, m => `<span class="mention">${m}</span>`);
    return h;
  }).join('');
}

export function extractUrls(text) {
  return [...new Set(String(text ?? '').match(/https?:\/\/[^\s<>"'，。！？、）)】」]+/g) || [])].slice(0, 4);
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
