// 论坛式楼层（类型为“帖子”的内容）。首楼是帖子本身，回帖从 2 楼开始，楼号删了也不重排。
import { createRichForm } from './richform.js';
import { layoutPost } from './layout.js';
import { plainText } from './markup.js';
import { esc, htmlFrame, extractUrls, previewHtml, avatarHtml, timeAgo } from './render.js';
import { filesHtml, removeFiles } from './files.js';

let app;            // 由 app.js 传入的公共部分
let cur = null;     // 当前打开的帖子：{ post, floors, replyTo, form }
export const initThread = deps => { app = deps; };

const numberOf = (c, i) => c.floor ?? i + 2;
const ownPaths = c => (Array.isArray(c.files) ? c.files : []).map(f => f.path).filter(p => p?.startsWith(c.author_id + '/'));
const needSql = e => /column|schema cache|set_floor_mark|row-level security/i.test(e.message) ? new Error('数据库还没更新，请在 Supabase 运行最新版 schema.sql') : e;

export async function showThread(post) {
  const { S, $ } = app;
  const box = $('#cmts');
  box.className = '';
  box.innerHTML = '<div id="marks"></div><div id="floors"></div><div class="card" id="replybox"></div>';
  cur = { post, floors: [], replyTo: null, form: null };
  await reloadFloors();
  buildReplyBox();
}

function buildReplyBox() {
  const { S, $, toast, fail, usernames, replaceCard } = app;
  const box = $('#replybox');
  box.innerHTML = '<h3>回帖</h3><div id="replying" class="muted hide"></div><div id="replyform"></div><p><button class="btn primary" id="csend">发布回帖</button></p>';
  cur.replyTo = null;
  cur.form = createRichForm($('#replyform'), { usernames: usernames(), collapse: true, editorId: 'cbody', toast,
    placeholder: '写回帖…（@用户名 会通知对方；写 #3楼 可以跳到那一层）' });
  $('#csend').onclick = async () => {
    const { form, post } = cur, btn = $('#csend');
    if (form.isEmpty()) return toast('写点什么吧');
    btn.disabled = true;
    try {
      const row = await form.submit(S.me.id, post.id, t => { btn.textContent = t; });
      const { data, error } = await app.sb.from('comments').insert({ ...row, post_id: post.id, parent_id: cur.replyTo }).select('id').single();
      if (error) throw error;
      buildReplyBox();
      await reloadFloors();
      replaceCard(post.id);
      jumpToComment(data.id);
    } catch (e) {
      await form.rollback();
      btn.disabled = false; btn.textContent = '发布回帖';
      fail(needSql(e), '发送失败');
    }
  };
}

export async function reloadFloors() {
  const { sb, $, fail } = app;
  const { data, error } = await sb.from('comments').select('*').eq('post_id', cur.post.id).order('created_at');
  if (error) return fail(error);
  cur.floors = data.map((c, i) => ({ ...c, floor: numberOf(c, i) }));
  const marked = cur.floors.filter(c => c.mark);
  $('#marks').innerHTML = marked.length ? `<div class="card marks"><b>🔖 楼主标注</b><div class="chips">${marked.map(c =>
    `<a class="chip tag" data-act="floor" data-floor="${c.floor}">${c.floor}楼 · ${esc(c.mark)}</a>`).join('')}</div></div>` : '';
  $('#floors').innerHTML = cur.floors.map(floorHtml).join('') || '<p class="muted" style="text-align:center">还没有回帖</p>';
}

function floorHtml(c) {
  const { S, nameOf, roleBadges, usernames, MUTE_TXT } = app;
  const post = cur.post;
  const anchor = `data-floor-id="${c.floor}" data-cid="${c.id}"`;
  if (S.mutes.user.has(c.author_id) && !S.revealed.has(c.id))
    return `<article class="card ph floor" ${anchor}>${c.floor}楼 · 🙈 ${MUTE_TXT.user} · <a href="javascript:void 0" data-act="revealc" data-id="${c.id}">显示</a></article>`;
  const a = S.pById.get(c.author_id), mine = c.author_id === S.me.id, op = post.author_id === S.me.id;
  const canDel = mine || op || S.scope.has(c.author_id);
  const par = c.parent_id && cur.floors.find(x => x.id === c.parent_id);
  const quote = par ? `<a class="quote" data-act="floor" data-floor="${par.floor}">↪ 回复 ${par.floor}楼 ${esc(nameOf(par.author_id))}：${esc(
    S.mutes.user.has(par.author_id) ? '（已屏蔽）' : par.warning ? '⚠ ' + par.warning : plainText(par.body).slice(0, 40))}</a>` : '';
  const lay = layoutPost(c, usernames());
  const gated = c.warning && !mine && !S.revealed.has(c.id);
  const content = gated ? `<div class="cw"><b>⚠ 内容提示</b><div style="margin:6px 0">${esc(c.warning)}</div>
      <button class="btn sm" data-act="revealc" data-id="${c.id}">我已了解，展开查看</button></div>` : `
    ${lay.bodyHtml ? `<div class="post-body">${lay.bodyHtml}</div>` : ''}
    ${c.html ? htmlFrame(lay.frameCode, { full: true }) : ''}
    ${filesHtml(lay.rest)}
    ${extractUrls(c.body).slice(0, 3).map(previewHtml).join('')}`;
  return `<article class="card floor ${c.mark ? 'marked' : ''}" ${anchor}>
    <div class="post-head">
      <a href="#/u/${encodeURIComponent(a?.username || '')}">${avatarHtml(a, 36)}</a>
      <div class="grow"><b>${esc(nameOf(c.author_id))}</b> ${c.author_id === post.author_id ? '<span class="chip op">楼主</span>' : ''} ${roleBadges(c.author_id)}
        <div class="muted" style="font-size:.85em">${timeAgo(c.created_at)}${c.edited_at ? ' · 已编辑' : ''}</div></div>
      <a class="floor-no" data-act="floorlink" data-floor="${c.floor}" title="复制这一层的链接">${c.floor}楼</a>
    </div>
    ${c.mark ? `<span class="chip mark">🔖 ${esc(c.mark)}</span>` : ''}${quote}${content}
    <div class="post-foot">
      <button class="btn sm" data-act="reply" data-id="${c.id}">↩ 回复</button>
      <span class="grow"></span>
      ${op ? `<button class="btn sm" data-act="markfloor" data-id="${c.id}">${c.mark ? '改标注' : '🔖 标注'}</button>` : ''}
      ${mine ? `<button class="btn sm" data-act="editfloor" data-id="${c.id}">✎ 编辑</button>` : ''}
      ${canDel ? `<button class="btn sm danger" data-act="delcmt" data-id="${c.id}">删除</button>` : ''}
    </div></article>`;
}

// ---------- 楼内跳转 ----------
export function jumpToFloor(n) {
  const { $, toast } = app;
  const el = n === '首' ? $('#view [data-pid]') : $(`#floors [data-floor-id="${CSS.escape(String(n))}"]`);
  if (!el) return toast('这一层不存在或已删除');
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}
function jumpToComment(id) {
  const c = cur?.floors.find(x => x.id === id);
  if (c) jumpToFloor(c.floor);
}
// 地址里带的定位：#/post/帖子id/3 或 #/post/帖子id/c-回帖id
export function jumpFromRoute(target) {
  if (!target) return;
  setTimeout(() => target.startsWith('c-') ? jumpToComment(target.slice(2)) : jumpToFloor(target), 150);
}
export const inThread = pid => !!app.$('#floors') && cur?.post.id === pid;

// ---------- 楼层操作 ----------
export function replyFloor(id) {
  const { $, nameOf } = app;
  const c = cur?.floors.find(x => x.id === id), r = $('#replying');
  if (!c || !r) return;
  cur.replyTo = id;
  r.classList.remove('hide');
  r.innerHTML = `↪ 回复 ${c.floor}楼 ${esc(nameOf(c.author_id))} <a href="javascript:void 0" data-act="unreply">取消</a>`;
  $('#replybox').scrollIntoView({ behavior: 'smooth', block: 'start' });
  cur.form.editor.focus();
}
export function cancelReply() { cur.replyTo = null; app.$('#replying').classList.add('hide'); }

export function editFloor(id) {
  const { S, sb, modal, toast, fail, usernames, $ } = app;
  const c = cur.floors.find(x => x.id === id); if (!c) return;
  const m = modal(`<h3>编辑 ${c.floor}楼</h3><div class="slot"></div>
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn x">取消</button><button class="btn primary ok">保存</button></div>`);
  const form = createRichForm($('.slot', m), { value: c, usernames: usernames(), collapse: true, toast });
  $('.x', m).onclick = () => m.close();
  $('.ok', m).onclick = async () => {
    const btn = $('.ok', m);
    if (form.isEmpty()) return toast('内容不能为空');
    btn.disabled = true;
    try {
      const row = await form.submit(S.me.id, cur.post.id, t => { btn.textContent = t; });
      const { error } = await sb.from('comments').update({ ...row, edited_at: new Date().toISOString() }).eq('id', id).select('id').single();
      if (error) throw error;
      await form.commit();
      m.close(); await reloadFloors(); jumpToComment(id);
    } catch (e) {
      await form.rollback();
      btn.disabled = false; btn.textContent = '保存';
      fail(needSql(e), '保存失败');
    }
  };
}

export function markFloor(id) {
  const { sb, modal, toast, fail, $, $$ } = app;
  const c = cur.floors.find(x => x.id === id); if (!c) return;
  const m = modal(`<h3>标注 ${c.floor}楼</h3><p class="muted">标注过的楼层会列在帖子顶部，点一下就能跳过去。只有楼主能标注。</p>
    <div class="chips">${['精华', '解答', '重要', '目录', '更新'].map(t => `<button class="btn sm" data-preset="${t}">${t}</button>`).join('')}</div>
    <label class="f">标注文字</label><input type="text" class="lbl" maxlength="20" value="${esc(c.mark || '')}" placeholder="例如：第二章 / 投票结果">
    <div class="row" style="margin-top:14px">${c.mark ? '<button class="btn danger off">取消标注</button>' : ''}<span class="grow"></span><button class="btn x">关闭</button><button class="btn primary ok">保存</button></div>`);
  const save = async label => {
    const { error } = await sb.rpc('set_floor_mark', { cid: id, label });
    if (error) return fail(needSql(error));
    m.close(); await reloadFloors();
  };
  $$('[data-preset]', m).forEach(b => b.onclick = () => { $('.lbl', m).value = b.dataset.preset; });
  $('.x', m).onclick = () => m.close();
  $('.off', m)?.addEventListener('click', () => save(''));
  $('.ok', m).onclick = () => $('.lbl', m).value.trim() ? save($('.lbl', m).value.trim()) : toast('写一下标注文字');
}

export async function deleteFloor(id) {
  const { sb, fail, replaceCard } = app;
  const c = cur.floors.find(x => x.id === id); if (!c) return;
  if (!confirm(`删除 ${c.floor}楼？`)) return;
  await removeFiles(ownPaths(c));          // 先删附件：楼删掉后别人就没权限清理了
  const { error } = await sb.from('comments').delete().eq('id', id);
  if (error) return fail(error);
  if (cur.replyTo === id) cancelReply();
  await reloadFloors(); replaceCard(cur.post.id);
}

// 整帖删除前，清掉各层回帖人上传的附件
export async function removeThreadFiles(sb, postId) {
  const { data } = await sb.from('comments').select('*').eq('post_id', postId);
  await removeFiles((data || []).flatMap(ownPaths));
}
