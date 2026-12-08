// 文本标记 <-> 结构化行。纯函数，不碰页面。
// 行内：**粗** *斜* __下划线__ ~~删除~~ `代码` ||遮挡|| [文字](网址或#3楼)      行首：# 标题  > 引用  - 列表  1. 编号
// 一行 = { type: 'p'|'h'|'q'|'ul'|'ol', num?, runs: [{ t: 文字, m: [标记] , url?: true }] }

const ORDER = ['||', '__', '~~', '**', '*'];          // 从外到内
const URL_RE = /^https?:\/\/[^\s<>"'，。！？、）)】」|`]+/;
const ESCAPABLE = '\\*_~`|#>-.';
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseInline(s) {
  const out = [], stack = [];                          // out: 文字片段或开/关记号
  const text = (t, extra) => out.push({ t, ...extra });
  const close = i => {                                 // 关掉 stack[i]，它里面没配对的记号保持原样文字
    const o = stack[i];
    out[o.at] = { open: o.d };
    stack.length = i;
    out.push({ close: o.d });
  };
  const open = d => { stack.push({ d, at: out.length }); out.push({ t: d }); };
  const find = d => stack.findIndex(x => x.d === d);
  for (let i = 0; i < s.length;) {
    const c = s[i], rest = s.slice(i);
    let m;
    if (c === '\\' && i + 1 < s.length && ESCAPABLE.includes(s[i + 1])) { text(s[i + 1]); i += 2; }
    else if (c === '`' && (m = rest.match(/^`([^`]+)`/))) { text(m[1], { code: true }); i += m[0].length; }
    else if (c === '[' && (m = rest.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|#\d+楼|#首楼)\)/))) { text(m[1], { href: m[2] }); i += m[0].length; }
    else if (c === 'h' && (m = rest.match(URL_RE))) {
      const u = m[0].replace(/(\*+|~~|__)+$/, '');
      text(u, { url: true }); i += u.length;
    }
    else if (c === '*') {
      let n = 1; while (s[i + n] === '*') n++;
      i += n;
      while (n > 0) {
        const top = stack[stack.length - 1]?.d;
        if (top === '*' && (n === 1 || n >= 3)) { close(stack.length - 1); n -= 1; }
        else if (find('**') >= 0 && n >= 2) { close(find('**')); n -= 2; }
        else if (n >= 2) { open('**'); n -= 2; }
        else if (find('*') >= 0) { close(find('*')); n -= 1; }
        else { open('*'); n -= 1; }
      }
    }
    else if ((c === '|' || c === '_' || c === '~') && s[i + 1] === c) {
      const d = c + c, at = find(d);
      at >= 0 ? close(at) : open(d);
      i += 2;
    }
    else { text(c); i++; }
  }
  // 记号列表 → runs
  const runs = [], marks = [];
  for (const p of out) {
    if (p.open) marks.push(p.open);
    else if (p.close) marks.splice(marks.lastIndexOf(p.close), 1);
    else {
      const m = [...new Set(marks)];
      if (p.code) m.push('`');
      const last = runs[runs.length - 1];
      if (last && !last.url && !p.url && !last.href && !p.href && last.m.join() === m.join()) last.t += p.t;
      else runs.push({ t: p.t, m, ...(p.url ? { url: true } : {}), ...(p.href ? { href: p.href } : {}) });
    }
  }
  return runs;
}

export function parseMarkup(src) {
  return String(src ?? '').replace(/\r/g, '').split('\n').map(line => {
    let m;
    if ((m = line.match(/^# (.*)$/))) return { type: 'h', runs: parseInline(m[1]) };
    if ((m = line.match(/^> (.*)$/))) return { type: 'q', runs: parseInline(m[1]) };
    if ((m = line.match(/^- (.*)$/))) return { type: 'ul', runs: parseInline(m[1]) };
    if ((m = line.match(/^(\d{1,3})\. (.*)$/))) return { type: 'ol', num: +m[1], runs: parseInline(m[2]) };
    return { type: 'p', runs: parseInline(line) };
  });
}

// 只给“会被误认成标记”的字符加反斜杠；网址和 @用户名 原样保留（否则 @ 提醒会失效）
function escapeText(t, names) {
  const keep = ['https?:\\/\\/[^\\s<>"\'，。！？、）)】」|`]+',
    ...[...names].sort((a, b) => b.length - a.length).map(n => '@' + reEsc(n))];
  return t.split(new RegExp('(' + keep.join('|') + ')', 'i')).map((part, i) => i % 2 ? part
    : part.replace(/[\\*`]/g, '\\$&').replace(/[|_~]/g, (c, at, s) =>
      (at === 0 || at === s.length - 1 || s[at - 1] === c || s[at + 1] === c) ? '\\' + c : c)).join('');
}

function inlineToMarkup(runs, names) {
  const merged = [];
  for (const r of runs) {
    if (!r.t) continue;
    const last = merged[merged.length - 1];
    if (last && last.href === r.href && last.m.slice().sort().join() === r.m.slice().sort().join()) last.t += r.t;
    else merged.push({ t: r.t, m: r.m, href: r.href });
  }
  let out = '', stack = [];
  for (const r of merged) {
    const want = ORDER.filter(d => r.m.includes(d));
    let k = 0; while (k < stack.length && stack[k] === want[k]) k++;
    out += stack.slice(k).reverse().join('') + want.slice(k).join('');
    stack = want;
    out += r.href ? `[${r.t.replace(/\]/g, '］')}](${r.href})` : r.m.includes('`') && !r.t.includes('`') ? '`' + r.t + '`' : escapeText(r.t, names);
  }
  return out + stack.reverse().join('');
}

export function toMarkup(lines, names = []) {
  let n = 0;
  return lines.map(l => {
    n = l.type === 'ol' ? n + 1 : 0;
    const body = inlineToMarkup(l.runs, names);
    if (l.type === 'h') return '# ' + body;
    if (l.type === 'q') return '> ' + body;
    if (l.type === 'ul') return '- ' + body;
    if (l.type === 'ol') return n + '. ' + body;
    // 普通行恰好以 “# ” “> ” “- ” “1. ” 开头时，防止被当成格式
    return body.replace(/^([#>-]) /, '\\$1 ').replace(/^(\d{1,3})\. /, '$1\\. ');
  }).join('\n').replace(/\n+$/, '');
}

// 摘要用的纯文字：遮挡内容换成方块
export function plainText(src) {
  return parseMarkup(src).map(l => {
    let hidden = false;
    return l.runs.map(r => {
      if (!r.m.includes('||')) { hidden = false; return r.t; }
      if (hidden) return '';
      hidden = true; return '▇▇▇';
    }).join('');
  }).join(' ').replace(/\s+/g, ' ').trim();
}
