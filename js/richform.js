// 内容表单：编辑器 + 图片/附件 + 内容提示 + 自定义样式。主楼和回帖共用同一套。
import { createEditor } from './editor.js';
import { esc, htmlFrame } from './render.js';
import { layoutPost, renumber } from './layout.js';
import { MAX_FILES, MAX_SIZE, isImage, sizeText, prepare, uploadFile, removeFiles } from './files.js';

export function createRichForm(root, { value = null, usernames = [], getTitle = () => '', placeholder = '', collapse = false, editorId = '', toast }) {
  const old = value || {};
  const oldFiles = Array.isArray(old.files) ? old.files : [];
  let kept = [...oldFiles], added = [], uploaded = [];
  const extras = `
    <label class="f">图片和文件（最多 ${MAX_FILES} 个，单个不超过 ${sizeText(MAX_SIZE)}；也可以拖进来或直接粘贴截图）</label>
    <small>想让图片/文件出现在正文中间：把光标放到那个位置，点文件旁的“插入正文”（会插入一行 #配图1）。没插入的显示在末尾。</small>
    <div id="cfiles"></div>
    <div class="row"><label class="btn sm">＋ 添加图片/文件<input type="file" id="cfilein" multiple hidden></label>
      <label><input type="checkbox" id="corig"> 图片保留原图（默认压缩，并去掉拍摄地点等信息）</label></div>
    <label class="f">⚠ 内容提示（可选）：填写后，别人需要点击“我已了解”才会展开。适合剧透、敏感话题、争议观点。</label>
    <input type="text" id="cwarn" maxlength="80" placeholder="例如：含剧透 / 涉及政治话题" value="${esc(old.warning || '')}">
    <details ${old.html ? 'open' : ''}><summary>🎨 自定义 HTML / CSS（可选）</summary>
      <small>样式只在这一条内容里生效。可以写 &lt;style&gt;；脚本（JavaScript）和表单不会运行。<br>用 <code>{{标题}}</code> <code>{{正文}}</code> <code>{{配图1}}</code> 把内容放进你的版式里（放进去的部分不会重复显示）；不写占位符则代码显示在正文下方。</small>
      <textarea id="chtml" class="code-input" spellcheck="false" maxlength="100000" placeholder="<style>\n  .card { padding: 12px; border: 2px dashed tomato; }\n</style>\n<div class=&quot;card&quot;>你好</div>">${esc(old.html || '')}</textarea>
      <small>预览：</small><div id="chtmlprev"></div></details>`;
  root.innerHTML = `<div class="ed-host"></div>${collapse
    ? `<details class="extras" ${oldFiles.length || old.html || old.warning ? 'open' : ''}><summary>📎 图片/文件 · 内容提示 · 自定义样式</summary>${extras}</details>`
    : extras}`;
  const q = s => root.querySelector(s);
  const ed = createEditor(q('.ed-host'), { value: old.body || '', usernames, placeholder, id: editorId });

  // 第 i 个文件叫“配图几”还是“附件几”
  const labelOf = i => {
    const all = [...kept, ...added], img = isImage(all[i]);
    return [img ? '配图' : '附件', all.slice(0, i + 1).filter(f => isImage(f) === img).length];
  };
  const localUrls = new Map();
  const preview = () => {
    const code = q('#chtml').value;
    if (!code.trim()) { q('#chtmlprev').innerHTML = ''; return; }
    const files = [...kept, ...added.map(f => {
      if (!localUrls.has(f)) localUrls.set(f, URL.createObjectURL(f));
      return { name: f.name, type: f.type, url: localUrls.get(f) };
    })];
    const draft = { title: getTitle(), body: ed.getValue(), html: code, files };
    q('#chtmlprev').innerHTML = htmlFrame(layoutPost(draft, usernames).frameCode, { full: true });
  };
  let timer;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(preview, 400); };
  const drawFiles = () => {
    q('#cfiles').innerHTML = [...kept, ...added].map((f, i) => `<div class="file-row"><span class="file-ico">${isImage(f) ? '🖼' : '📎'}</span>
      <span class="grow"><b>${labelOf(i).join('')} · ${esc(f.name)}</b><small>${sizeText(f.size)}${i >= kept.length ? ' · 待上传' : ''}</small></span>
      <button type="button" class="btn sm" data-ins="${i}">插入正文</button><button type="button" class="btn sm" data-rm="${i}">移除</button></div>`).join('');
  };
  const addFiles = list => {
    for (const f of list) {
      if (kept.length + added.length >= MAX_FILES) { toast(`最多 ${MAX_FILES} 个文件`); break; }
      if (f.size > MAX_SIZE) { toast(`「${f.name}」超过 ${sizeText(MAX_SIZE)}，传不了`, 4000); continue; }
      added.push(f);
    }
    if (collapse && added.length) q('.extras').open = true;
    drawFiles(); schedule();
  };
  q('#cfiles').onmousedown = e => { if (e.target.closest('button')) e.preventDefault(); };   // 保住正文里的光标
  q('#cfiles').onclick = e => {
    const ins = e.target.closest('[data-ins]');
    if (ins) { ed.insertLine('#' + labelOf(+ins.dataset.ins).join('')); return schedule(); }
    const b = e.target.closest('[data-rm]'); if (!b) return;
    const i = +b.dataset.rm, [kind, num] = labelOf(i);
    i < kept.length ? kept.splice(i, 1) : added.splice(i - kept.length, 1);
    const next = renumber(ed.getValue(), q('#chtml').value, kind, num);
    ed.setValue(next.body); q('#chtml').value = next.html;
    drawFiles(); schedule();
  };
  q('#cfilein').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  root.addEventListener('dragover', e => e.preventDefault());
  root.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });
  root.addEventListener('paste', e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } }, true);
  root.addEventListener('input', schedule);
  q('#chtml').closest('details').addEventListener('toggle', preview);
  drawFiles(); preview();

  const html = () => q('#chtml').value.trim();
  return {
    editor: ed,
    refreshPreview: schedule,
    isEmpty: () => !ed.getValue() && !html() && !kept.length && !added.length,
    // 上传新附件并返回要写进数据库的字段。没用到的字段不写，旧数据库也不会报错
    async submit(uid, postId, onProgress = () => {}) {
      uploaded = [];
      for (const [i, f] of added.entries()) {
        onProgress(`上传中 ${i + 1}/${added.length}…`);
        uploaded.push(await uploadFile(uid, postId, await prepare(f, q('#corig').checked)));
      }
      const row = { body: ed.getValue() }, warning = q('#cwarn').value.trim();
      if (warning || old.warning) row.warning = warning || null;
      if (html() || old.html) row.html = html() || null;
      if (uploaded.length || oldFiles.length) row.files = [...kept, ...uploaded];
      return row;
    },
    commit: () => removeFiles(oldFiles.filter(f => !kept.includes(f)).map(f => f.path)),   // 保存成功后：删掉被移除的旧文件
    rollback: () => removeFiles(uploaded.map(f => f.path)),                                 // 保存失败：删掉刚传的
  };
}
