// 可视化编辑器：工具栏 + contenteditable。读写的仍是 markup.js 定义的纯文本标记。
import { toMarkup, parseMarkup } from './markup.js';
import { linesToHtml } from './render.js';

const BLOCK = /^(DIV|P|H[1-6]|BLOCKQUOTE|UL|OL|LI|PRE)$/;

// 页面结构 → 结构化行
export function domToLines(root) {
  const lines = [];
  let cur = null;
  const flush = () => { if (cur) lines.push(cur); cur = null; };
  const line = type => cur || (cur = { type, runs: [] });
  const isLast = node => {                       // 是不是所在段落的最后一个节点
    for (let n = node; n && n !== root; n = n.parentNode) {
      if (n.nextSibling) return false;
      if (BLOCK.test(n.parentNode.nodeName)) return true;
    }
    return true;
  };
  const walk = (node, marks, type, href) => {
    if (node.nodeType === 3) {
      const t = node.nodeValue.replace(/​/g, '').replace(/ /g, ' ').replace(/\n/g, ' ');
      if (t) line(type).runs.push({ t, m: type === 'h' ? marks.filter(x => x !== '**') : marks, ...(href ? { href } : {}) });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.nodeName;
    if (tag === 'BR') {
      line(type);
      if (!isLast(node)) { flush(); line(type); }
      return;
    }
    const st = node.style, m = new Set(marks);
    if (tag === 'B' || tag === 'STRONG' || st.fontWeight === 'bold' || +st.fontWeight >= 600) m.add('**');
    if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') m.add('*');
    if (tag === 'U' || /underline/.test(st.textDecorationLine || st.textDecoration)) m.add('__');
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(st.textDecorationLine || st.textDecoration)) m.add('~~');
    if (tag === 'CODE') m.add('`');
    if (tag === 'MARK') m.add('||');
    if (BLOCK.test(tag)) {
      flush();
      const t = /^H/.test(tag) ? 'h' : tag === 'BLOCKQUOTE' ? 'q' : tag === 'LI' ? (node.parentNode.nodeName === 'OL' ? 'ol' : 'ul') : type;
      node.childNodes.forEach(c => walk(c, [...m], t, href));
      flush();
    } else node.childNodes.forEach(c => walk(c, [...m], type, node.dataset.href || href));
  };
  root.childNodes.forEach(c => walk(c, [], 'p'));
  flush();
  return lines;
}

const TOOLS = {
  bold: ['<b>B</b>', '加粗 (Ctrl+B)'], italic: ['<i>I</i>', '斜体 (Ctrl+I)'], underline: ['<u>U</u>', '下划线 (Ctrl+U)'],
  strikeThrough: ['<s>S</s>', '删除线'], spoiler: ['<span class="tb-spoiler">遮挡</span>', '黑块遮挡，别人点击后才显示'],
  code: ['&lt;/&gt;', '代码'], link: ['🔗 链接', '插入链接或楼层跳转'], heading: ['标题', '小标题'], quote: ['❝', '引用'],
  insertUnorderedList: ['• 列表', '项目符号'], insertOrderedList: ['1. 列表', '编号'],
  removeFormat: ['清除格式', '清除选中文字的格式'], undo: ['↶', '撤销'], redo: ['↷', '重做'],
};
const FULL = ['bold', 'italic', 'underline', 'strikeThrough', '|', 'spoiler', 'code', 'link', '|', 'heading', 'quote', 'insertUnorderedList', 'insertOrderedList', '|', 'removeFormat', 'undo', 'redo'];
const COMPACT = ['bold', 'italic', 'underline', 'strikeThrough', 'spoiler', 'link'];

export function createEditor(host, { value = '', placeholder = '', compact = false, id = '', usernames = [] } = {}) {
  host.innerHTML = `<div class="editor ${compact ? 'compact' : ''}">
    <div class="toolbar">${(compact ? COMPACT : FULL).map(k => k === '|' ? '<span class="tb-sep"></span>'
      : `<button type="button" data-cmd="${k}" title="${TOOLS[k][1]}">${TOOLS[k][0]}</button>`).join('')}</div>
    <div class="link-panel hide"><input type="text" class="lp-text" placeholder="显示的文字（可不填）"><input type="text" class="lp-url" placeholder="网址，或楼层号（如 3、首楼）"><button type="button" class="btn sm primary lp-ok">插入</button></div>
    <div class="ed-body post-body" contenteditable="true" role="textbox" aria-multiline="true" ${id ? `id="${id}"` : ''} data-ph="${placeholder.replace(/"/g, '&quot;')}"></div></div>`;
  const body = host.querySelector('.ed-body'), bar = host.querySelector('.toolbar');
  const exec = (c, v) => document.execCommand(c, false, v);
  const setValue = v => { body.innerHTML = v ? linesToHtml(parseMarkup(v), { editor: true }) : ''; mark(); };
  const mark = () => body.classList.toggle('empty', !body.textContent.replace(/​/g, '') && !body.querySelector('li,h4,blockquote'));

  const selection = () => {
    const s = getSelection();
    return s.rangeCount && body.contains(s.anchorNode) ? s : null;
  };
  const closest = (node, tag) => {
    for (let n = node; n && n !== body; n = n.parentNode) if (n.nodeName === tag) return n;
    return null;
  };
  const caret = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };

  // 遮挡 / 代码：浏览器没有内置命令，自己包一层标签
  function toggleWrap(tag) {
    const s = selection(); if (!s) return;
    const range = s.getRangeAt(0);
    const inside = closest(range.startContainer, tag);
    if (range.collapsed) {
      if (inside) {                                   // 光标在里面：跳出来继续打字
        const z = document.createTextNode('​'); inside.after(z); caret(z, 1);
      } else {                                        // 先放一个空的，接着打的字就在里面
        const el = document.createElement(tag.toLowerCase()); el.textContent = '​';
        range.insertNode(el); caret(el.firstChild, 1);
      }
      return;
    }
    // 收集选区里的文字节点（跨行也能处理）
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n; (n = walker.nextNode());) if (range.intersectsNode(n)) nodes.push(n);
    const { startContainer, startOffset, endContainer, endOffset } = range;
    const parts = nodes.map(n => {
      const from = n === startContainer ? startOffset : 0, to = n === endContainer ? endOffset : n.length;
      if (to <= from) return null;
      if (to < n.length) n.splitText(to);
      return from > 0 ? n.splitText(from) : n;
    }).filter(Boolean);
    if (!parts.length) return;
    if (parts.every(p => closest(p, tag))) {          // 已经全部套着 → 取消
      new Set(parts.map(p => closest(p, tag))).forEach(el => el.replaceWith(...el.childNodes));
    } else {
      parts.filter(p => !closest(p, tag)).forEach(p => { const el = document.createElement(tag.toLowerCase()); p.replaceWith(el); el.append(p); });
    }
    const r = document.createRange();
    r.setStart(parts[0], 0); r.setEnd(parts[parts.length - 1], parts[parts.length - 1].length);
    s.removeAllRanges(); s.addRange(r);
  }

  // ----- 链接 / 楼层跳转 -----
  const panel = host.querySelector('.link-panel'), lpText = panel.querySelector('.lp-text'), lpUrl = panel.querySelector('.lp-url');
  let linkRange = null;
  function openLink() {
    if (!panel.classList.contains('hide')) return panel.classList.add('hide');
    const s = selection();
    linkRange = s ? s.getRangeAt(0).cloneRange() : null;
    lpText.value = linkRange ? linkRange.toString() : ''; lpUrl.value = '';
    panel.classList.remove('hide'); lpUrl.focus();
  }
  function insertLink() {
    let v = lpUrl.value.trim(), m;
    if (!v) return lpUrl.focus();
    if ((m = v.match(/^[#＃]?\s*(\d+|首)\s*楼?$/))) v = `#${m[1]}楼`;
    else v = (/^https?:\/\//i.test(v) ? v : 'https://' + v).replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
    const a = document.createElement('a'); a.dataset.href = v;
    a.textContent = lpText.value.trim() || (v.startsWith('#') ? v.slice(1) : v);
    const r = linkRange && body.contains(linkRange.startContainer) ? linkRange : document.createRange();
    if (r !== linkRange) { r.selectNodeContents(body.lastElementChild || body); r.collapse(false); }
    r.deleteContents(); r.insertNode(a);
    const z = document.createTextNode('\u200B'); a.after(z);
    panel.classList.add('hide'); body.focus(); caret(z, 1); mark();
    body.dispatchEvent(new Event('input', { bubbles: true }));
  }
  panel.querySelector('.lp-ok').onclick = insertLink;
  panel.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); insertLink(); } });

  const run = cmd => {
    if (cmd === 'link') return openLink();
    body.focus();
    exec('defaultParagraphSeparator', 'div');
    const node = getSelection().anchorNode;
    if (cmd === 'spoiler') toggleWrap('MARK');
    else if (cmd === 'code') toggleWrap('CODE');
    else if (cmd === 'heading') exec('formatBlock', closest(node, 'H4') ? 'div' : 'h4');
    else if (cmd === 'quote') closest(node, 'BLOCKQUOTE') ? exec('outdent') : exec('formatBlock', 'blockquote');
    else if (cmd === 'removeFormat') {
      exec('removeFormat');
      const s = selection();
      if (s) body.querySelectorAll('mark,code,a').forEach(el => { if (s.containsNode(el, true)) el.replaceWith(...el.childNodes); });
    }
    else exec(cmd);
    mark(); refresh();
  };
  const refresh = () => {
    if (!body.isConnected) return document.removeEventListener('selectionchange', refresh);
    const s = selection();
    bar.querySelectorAll('button').forEach(b => {
      const c = b.dataset.cmd;
      let on = false;
      if (s) {
        if (c === 'spoiler') on = !!closest(s.anchorNode, 'MARK');
        else if (c === 'code') on = !!closest(s.anchorNode, 'CODE');
        else if (c === 'heading') on = !!closest(s.anchorNode, 'H4');
        else if (c === 'quote') on = !!closest(s.anchorNode, 'BLOCKQUOTE');
        else if (!['undo', 'redo', 'removeFormat'].includes(c)) on = document.queryCommandState(c);
      }
      b.classList.toggle('on', on);
    });
  };

  bar.addEventListener('mousedown', e => e.preventDefault());       // 点按钮时不丢失选中的文字
  bar.addEventListener('click', e => { const b = e.target.closest('button'); if (b) run(b.dataset.cmd); });
  body.addEventListener('input', mark);
  body.addEventListener('focus', () => exec('defaultParagraphSeparator', 'div'));
  body.addEventListener('paste', e => {                            // 只粘贴纯文字，避免带进网页样式
    e.preventDefault();
    exec('insertText', e.clipboardData.getData('text/plain').replace(/\r/g, ''));
  });
  body.addEventListener('drop', e => e.preventDefault());
  document.addEventListener('selectionchange', refresh);

  // 记住最后一次光标位置，点编辑器外面的按钮插入时用
  let last = null;
  const remember = () => {
    if (!body.isConnected) return document.removeEventListener('selectionchange', remember);
    const s = selection(); if (s) last = s.getRangeAt(0).cloneRange();
  };
  document.addEventListener('selectionchange', remember);

  // 在光标所在行的下面插入单独的一行。直接按“行”操作，避免浏览器换行命令多出空行
  function insertLine(text) {
    const FLAG = '';
    const flag = document.createTextNode(FLAG);
    if (last && body.contains(last.startContainer)) {
      const r = document.createRange(); r.setStart(last.startContainer, last.startOffset); r.collapse(true); r.insertNode(flag);
    } else (body.lastElementChild || body).append(flag);
    const lines = domToLines(body);
    let at = lines.findIndex(l => l.runs.some(x => x.t.includes(FLAG)));
    if (at < 0) at = lines.length - 1;
    lines.forEach(l => { l.runs = l.runs.map(x => ({ ...x, t: x.t.split(FLAG).join('') })).filter(x => x.t); });
    const added = { type: 'p', runs: [{ t: text, m: [] }] };
    if (lines[at] && !lines[at].runs.length) lines[at] = added;       // 光标在空行：直接用这一行
    else lines.splice(++at, 0, added);
    setValue(toMarkup(lines, usernames));
    // 光标放到刚插入那行的末尾，连续插入时按顺序往下排
    const nth = lines.slice(0, at).filter(l => l.runs.map(x => x.t).join('') === text).length;
    const el = [...body.querySelectorAll('div')].filter(d => d.textContent === text)[nth];
    if (el) { body.focus(); caret(el.firstChild, el.firstChild.length); last = getSelection().getRangeAt(0).cloneRange(); }
  }

  setValue(value);
  return {
    insertLine,
    getValue: () => toMarkup(domToLines(body), usernames).trim(),
    setValue,
    focus: () => body.focus(),
  };
}
