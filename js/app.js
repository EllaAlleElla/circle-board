import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SITE_NAME } from './config.js';
import { esc, renderBody, extractUrls, previewHtml, avatarHtml, avatarUrl, AVATAR_STYLES, fileToAvatar, timeAgo } from './render.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ================= 全局状态 =================
const S = { me: null, profiles: [], pById: new Map(), pByName: new Map(), tags: [], tById: new Map(),
  groups: [], gById: new Map(), members: [], rel: new Map(), unread: 0, channel: null };

const THEMES = [['cream', '奶油'], ['night', '夜间'], ['mint', '薄荷'], ['sakura', '樱花'], ['ocean', '海盐'], ['paper', '纸本'], ['terminal', '终端']];
const NOTE_COLORS = ['#fff3a8', '#ffd6e0', '#cfe8ff', '#d4f5d0', '#e6d9ff', '#ffe0b8'];
const VIS = { public: '🌐 所有人', friends: '👥 仅好友', custom: '🎯 指定的人/组', private: '🔒 仅自己' };
const KIND = { post: '帖子', short: '短发言', note: '便利贴' };
const NOTIF_TXT = { mention: '在内容里 @ 了你', remind: '提醒你看一条内容', comment: '评论了你的内容', reply: '回复了你的评论', like: '赞了你的内容' };

// ================= 小工具 =================
function toast(msg, ms = 2600) {
  const d = document.createElement('div'); d.textContent = msg; $('#toast').append(d); setTimeout(() => d.remove(), ms);
}
function modal(html) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener('mousedown', e => { if (e.target === bg) close(); });
  $('#modal-root').append(bg);
  const close = () => bg.remove();
  bg.close = close;
  return bg;
}
const fail = (e, pre = '操作失败') => { console.error(e); toast(`${pre}：${e?.message || e}`, 4000); };
const nameOf = id => { const p = S.pById.get(id); return p ? (p.display_name || p.username) : '（已注销）'; };
const hexOf = s => [...new TextEncoder().encode(s.trim().toLowerCase())].map(b => b.toString(16).padStart(2, '0')).join('');
const emailOf = u => `u${hexOf(u)}@example.com`;   // 不用真实邮箱：用户名 → 一个内部假邮箱

function applyTheme(t = {}) {
  const r = document.documentElement;
  r.dataset.theme = t.name || 'cream';
  if (t.accent) {
    r.style.setProperty('--accent', t.accent);
    const [R, G, B] = [1, 3, 5].map(i => parseInt(t.accent.slice(i, i + 2), 16));
    r.style.setProperty('--accent-fg', (R * 299 + G * 587 + B * 114) / 1000 > 150 ? '#222' : '#fff');
  } else { r.style.removeProperty('--accent'); r.style.removeProperty('--accent-fg'); }
}
applyTheme(JSON.parse(localStorage.getItem('bbs_theme') || '{}'));

// ================= 标签逻辑（同义 / 父子） =================
function canon(id) {
  let t = S.tById.get(id);
  for (let i = 0; i < 5 && t?.canonical_id && S.tById.has(t.canonical_id); i++) t = S.tById.get(t.canonical_id);
  return t?.id ?? id;
}
// 选“游戏”→ 包含 游戏 的所有子标签；选“枪弹辩驳”→ 包含它的所有同义标签
function expandTag(id) {
  const set = new Set([canon(id)]);
  for (let changed = true; changed;) {
    changed = false;
    for (const t of S.tags) {
      if (set.has(t.id)) continue;
      if ((t.canonical_id && set.has(t.canonical_id)) || (t.parent_id && set.has(t.parent_id))) { set.add(t.id); changed = true; }
    }
  }
  return set;
}
function descendantsOf(id) {
  const set = new Set([id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const t of S.tags) if (!set.has(t.id) && t.parent_id && set.has(t.parent_id)) { set.add(t.id); changed = true; }
  }
  return set;
}
function tagChip(t, extra = '') {
  const c = t.color ? `style="border-color:${esc(t.color)};background:${esc(t.color)}22"` : '';
  return `<span class="chip tag" ${c} data-act="tagfilter" data-id="${t.id}" title="${esc(t.description || '')}">#${esc(t.name)}${extra}</span>`;
}
function refreshTagList() {
  let dl = $('#taglist');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'taglist'; document.body.append(dl); }
  dl.innerHTML = S.tags.map(t => `<option value="${esc(t.name)}">`).join('');
}
async function resolveTags(names) {
  const out = [];
  for (const raw of names) {
    const name = raw.trim().replace(/^[#＃]/, '');
    if (!name) continue;
    let t = S.tags.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!t) {
      const { data, error } = await sb.from('tags').insert({ name }).select().single();
      if (error) { await loadTags(); t = S.tags.find(x => x.name.toLowerCase() === name.toLowerCase()); if (!t) throw error; }
      else { t = data; S.tags.push(t); S.tById.set(t.id, t); }
    }
    out.push(canon(t.id));        // 同义标签自动归到主标签
  }
  refreshTagList();
  return [...new Set(out)];
}

// ================= 数据加载 =================
async function loadTags() {
  const { data, error } = await sb.from('tags').select('*').order('name');
  if (error) throw error;
  S.tags = data; S.tById = new Map(data.map(t => [t.id, t])); refreshTagList();
}
async function loadPeople() {
  const [p, g, gm, r] = await Promise.all([
    sb.from('profiles').select('*').order('created_at'),
    sb.from('groups').select('*').order('created_at'),
    sb.from('group_members').select('*'),
    sb.from('relations').select('*'),
  ]);
  for (const x of [p, g, gm, r]) if (x.error) throw x.error;
  S.profiles = p.data; S.pById = new Map(p.data.map(x => [x.id, x])); S.pByName = new Map(p.data.map(x => [x.username.toLowerCase(), x]));
  S.groups = g.data; S.gById = new Map(g.data.map(x => [x.id, x]));
  S.members = gm.data;
  S.rel = new Map(r.data.map(x => [x.target_id, x]));
}
async function refreshUnread() {
  const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).eq('read', false);
  S.unread = count || 0;
  const b = $('#nbadge'); if (b) { b.textContent = S.unread; b.classList.toggle('hide', !S.unread); }
  document.title = (S.unread ? `(${S.unread}) ` : '') + SITE_NAME;
}
const roleBadges = uid => S.members.filter(m => m.user_id === uid).map(m => S.gById.get(m.group_id)).filter(g => g?.badge)
  .map(g => `<span class="chip role" style="background:${esc(g.color)}">${esc(g.name)}</span>`).join('');
const usernames = () => S.profiles.map(p => p.username);

// ================= 登录 / 注册 =================
async function showAuth() {
  const joinCode = decodeURIComponent((location.hash.match(/^#\/join\/([^/]+)/) || [])[1] || '');
  let needInvite = true;
  try { const { data } = await sb.rpc('registration_mode'); needInvite = data !== 'open'; } catch { }
  $('#app').innerHTML = `
  <div class="auth"><div class="card">
    <h2 style="text-align:center">${esc(SITE_NAME)}</h2>
    <form id="af">
      <label class="f">用户名</label><input type="text" id="au" autocomplete="username" required maxlength="20" placeholder="1–20 字，不含空格和 @">
      <label class="f">密码</label><input type="password" id="ap" autocomplete="current-password" required minlength="6" placeholder="至少 6 位">
      <div id="inv" class="hide"><label class="f">邀请码</label><input type="text" id="ai" placeholder="朋友发给你的邀请码或邀请链接" value="${esc(joinCode)}"></div>
      <div class="row" style="margin-top:16px"><button class="btn primary grow" id="asub">登录</button>
      <button type="button" class="btn" id="atog">我是新人，去注册</button></div>
    </form>
  </div></div>`;
  let reg = false;
  const setReg = () => {
    $('#inv').classList.toggle('hide', !(reg && needInvite));
    $('#asub').textContent = reg ? '注册' : '登录'; $('#atog').textContent = reg ? '已有账号，去登录' : '我是新人，去注册';
    $('#ap').autocomplete = reg ? 'new-password' : 'current-password';
  };
  $('#atog').onclick = () => { reg = !reg; setReg(); };
  if (joinCode) { reg = true; setReg(); }
  $('#af').onsubmit = async e => {
    e.preventDefault();
    const u = $('#au').value.trim(), pw = $('#ap').value;
    if (/[\s@]/.test(u)) return toast('用户名不能包含空格和 @');
    $('#asub').disabled = true;
    try {
      if (reg) {
        const { error } = await sb.auth.signUp({ email: emailOf(u), password: pw, options: { data: { username: u, invite: $('#ai').value.trim().split('/').pop() } } });
        if (error) throw new Error(/Database error|already|invite/i.test(error.message) ? (needInvite ? '邀请码无效/已用完，或用户名已被占用' : '用户名已被占用') : error.message);
      } else {
        const { error } = await sb.auth.signInWithPassword({ email: emailOf(u), password: pw });
        if (error) throw new Error('用户名或密码错误');
      }
      await start();
    } catch (err) { toast(err.message, 4000); }
    $('#asub') && ($('#asub').disabled = false);
  };
}

// ================= 启动 =================
async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showAuth();
  try {
    await Promise.all([loadPeople(), loadTags()]);
  } catch (e) { fail(e, '加载失败，请检查 config.js 和数据库是否已初始化'); return showAuth(); }
  S.me = S.pById.get(session.user.id);
  if (!S.me) { await sb.auth.signOut(); return showAuth(); }
  if (S.me.theme?.name) { applyTheme(S.me.theme); localStorage.setItem('bbs_theme', JSON.stringify(S.me.theme)); }
  renderShell();
  subscribeNotifs();
  await refreshUnread();
  route();
}

function renderShell() {
  $('#app').innerHTML = `
  <header class="topbar"><div class="topbar-in">
    <a class="logo" href="#/">${esc(SITE_NAME)}</a>
    <nav class="nav" id="nav">
      <a href="#/" data-r="">首页</a><a href="#/tags" data-r="tags">标签</a><a href="#/people" data-r="people">人脉</a>
      <a href="#/notifications" data-r="notifications">通知<span class="badge hide" id="nbadge"></span></a>
      <a href="#/u/${encodeURIComponent(S.me.username)}" data-r="u">我的</a><a href="#/settings" data-r="settings">设置</a>
    </nav>
    <button class="btn primary" data-act="compose">✎ 发布</button>
  </div></header>
  <main id="view"></main>
  <div class="foot">头像素材：<a href="https://www.dicebear.com" target="_blank" rel="noopener">DiceBear</a> 开源头像库（各风格许可见其官网）</div>`;
}

function subscribeNotifs() {
  if (S.channel) sb.removeChannel(S.channel);
  S.channel = sb.channel('notifs-' + S.me.id).on('postgres_changes',
    { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${S.me.id}` },
    payload => {
      const n = payload.new, txt = `${nameOf(n.from_id)} ${NOTIF_TXT[n.type] || '有新通知'}`;
      toast('🔔 ' + txt, 4500);
      if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(SITE_NAME, { body: txt + (n.snippet ? '\n' + n.snippet : '') });
      refreshUnread();
      if (location.hash.startsWith('#/notifications')) viewNotifications();
    }).subscribe();
}

// ================= 路由 =================
const VIEWS = { '': viewFeed, post: viewPost, u: viewProfile, tags: viewTags, people: viewPeople, notifications: viewNotifications, settings: viewSettings };
async function route() {
  if (!S.me) return;
  const [a = '', b] = location.hash.replace(/^#\/?/, '').split('/');
  $$('#nav a').forEach(x => x.classList.toggle('on', x.dataset.r === a));
  const view = $('#view'); view.innerHTML = '<p class="muted">加载中…</p>';
  try { await (VIEWS[a] || viewFeed)(b ? decodeURIComponent(b) : undefined); }
  catch (e) { fail(e, '页面出错'); }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ================= 帖子查询 =================
const F0 = () => ({ tags: [], mode: 'and', author: '', kind: '', scope: 'all', from: '', to: '', q: '', order: 'desc' });
let F = F0();
const POST_SEL = '*, post_tags(tag_id), likes(user_id), comments(count)';

async function fetchPosts(f, offset = 0, limit = 20) {
  let sel = POST_SEL, ids = null;
  const ptFilters = [];
  if (f.tags.length) {
    if (f.mode === 'and') f.tags.forEach((t, i) => { sel += `, pt${i}:post_tags!inner(tag_id)`; ptFilters.push([`pt${i}.tag_id`, [...expandTag(t)]]); });
    else { sel += ', pt0:post_tags!inner(tag_id)'; ptFilters.push(['pt0.tag_id', [...new Set(f.tags.flatMap(t => [...expandTag(t)]))]]); }
  }
  if (f.scope === 'mention') {
    const { data } = await sb.from('notifications').select('post_id').in('type', ['mention', 'remind']).order('created_at', { ascending: false }).limit(100);
    ids = [...new Set((data || []).map(x => x.post_id).filter(Boolean))]; if (!ids.length) return [];
  }
  let q = sb.from('posts').select(sel);
  for (const [col, list] of ptFilters) q = q.in(col, list);
  if (ids) q = q.in('id', ids);
  if (f.scope === 'follow' || f.scope === 'friend') {
    const au = [...S.rel.values()].filter(r => f.scope === 'follow' ? true : r.kind === 'friend').map(r => r.target_id);
    if (!au.length) return []; q = q.in('author_id', au);
  }
  if (f.scope === 'mine') q = q.eq('author_id', S.me.id);
  if (f.author) q = q.eq('author_id', f.author);
  if (f.kind) q = q.eq('kind', f.kind);
  if (f.from) q = q.gte('created_at', new Date(f.from + 'T00:00:00').toISOString());
  if (f.to) q = q.lte('created_at', new Date(f.to + 'T23:59:59').toISOString());
  const kw = (f.q || '').replace(/[,()*%\\]/g, ' ').trim();
  if (kw) q = q.or(`title.ilike.%${kw}%,body.ilike.%${kw}%`);
  if (f.order === 'desc') q = q.order('pinned', { ascending: false });
  q = q.order('created_at', { ascending: f.order === 'asc' }).range(offset, offset + limit - 1);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}
async function fetchPost(id) {
  const { data, error } = await sb.from('posts').select(POST_SEL).eq('id', id).maybeSingle();
  if (error) throw error; return data;
}

// ================= 帖子卡片 =================
function postCard(p, { detail = false } = {}) {
  const a = S.pById.get(p.author_id);
  const tags = (p.post_tags || []).map(x => S.tById.get(x.tag_id)).filter(Boolean);
  const liked = (p.likes || []).some(l => l.user_id === S.me.id);
  const nC = p.comments?.[0]?.count ?? 0;
  const mine = p.author_id === S.me.id, canMod = mine || S.me.is_admin;
  const long = !detail && (p.body.length > 420 || p.body.split('\n').length > 9);
  const urls = extractUrls(p.title + ' ' + p.body).slice(0, detail ? 4 : 2);
  const style = p.kind === 'note' ? `style="--note:${esc(p.color || NOTE_COLORS[0])}"` : '';
  return `<article class="card post kind-${p.kind} ${p.pinned ? 'pinned' : ''}" data-pid="${p.id}" ${style}>
    ${p.pinned ? '<span class="pin-mark">📌</span>' : ''}
    <div class="post-head">
      <a href="#/u/${encodeURIComponent(a?.username || '')}">${avatarHtml(a, 40)}</a>
      <div class="grow"><a class="who" href="#/u/${encodeURIComponent(a?.username || '')}">${esc(nameOf(p.author_id))}</a> ${roleBadges(p.author_id)}
        <div class="muted" style="font-size:.85em"><a class="muted" href="#/post/${p.id}">${timeAgo(p.created_at)}</a> · ${KIND[p.kind]} · <span class="vis">${VIS[p.visibility]}</span></div></div>
    </div>
    ${p.title ? `<a class="post-title" href="#/post/${p.id}">${esc(p.title)}</a>` : ''}
    <div class="post-body ${long ? 'clamp' : ''}">${renderBody(p.body, usernames())}</div>
    ${long ? `<a href="#/post/${p.id}">查看全文 →</a>` : ''}
    ${urls.map(previewHtml).join('')}
    ${tags.length ? `<div class="chips" style="margin-top:8px">${tags.map(t => tagChip(t)).join('')}</div>` : ''}
    <div class="post-foot">
      <button class="btn sm ${liked ? 'on' : ''}" data-act="like" data-id="${p.id}">${liked ? '♥' : '♡'} ${(p.likes || []).length || ''}</button>
      <a class="btn sm" href="#/post/${p.id}">💬 ${nC || '评论'}</a>
      ${canMod ? `<span class="grow"></span>
        <button class="btn sm" data-act="pin" data-id="${p.id}">${p.pinned ? '取消置顶' : '置顶'}</button>
        ${mine ? `<button class="btn sm" data-act="edit" data-id="${p.id}">编辑</button>` : ''}
        <button class="btn sm danger" data-act="del" data-id="${p.id}">删除</button>` : ''}
    </div></article>`;
}
async function replaceCard(id) {
  const p = await fetchPost(id), el = $(`[data-pid="${id}"]`); if (!el) return;
  if (!p) return el.remove();
  const t = document.createElement('div'); t.innerHTML = postCard(p, { detail: !!$('#cmts') }); el.replaceWith(t.firstElementChild);
}

// 带“加载更多”的列表
function mountList(el, fetcher, empty = '这里还没有内容') {
  let offset = 0; const PAGE = 20;
  el.innerHTML = '<div class="items"></div><div class="more"></div>';
  const items = $('.items', el), more = $('.more', el);
  const load = async () => {
    more.innerHTML = '<p class="muted">加载中…</p>';
    let rows; try { rows = await fetcher(offset, PAGE); } catch (e) { more.innerHTML = ''; return fail(e, '加载失败'); }
    items.insertAdjacentHTML('beforeend', rows.map(r => postCard(r)).join(''));
    offset += rows.length;
    if (!offset) more.innerHTML = `<p class="muted" style="text-align:center">${empty}</p>`;
    else more.innerHTML = rows.length === PAGE ? '<p style="text-align:center"><button class="btn">加载更多</button></p>' : '';
    $('button', more)?.addEventListener('click', load);
  };
  return load();
}

// ================= 首页 =================
async function viewFeed() {
  const f = F, authorOpts = S.profiles.map(p => `<option value="${p.id}" ${f.author === p.id ? 'selected' : ''}>${esc(p.display_name || p.username)}</option>`).join('');
  $('#view').innerHTML = `
  <div class="card"><div class="row">
    <input type="search" id="fq" class="grow" placeholder="搜索关键词…" value="${esc(f.q)}">
    <button class="btn" id="ftoggle">筛选 ▾</button></div>
    <div id="fpanel" class="${f.tags.length || f.author || f.kind || f.from || f.to || f.scope !== 'all' ? '' : 'hide'}">
      <div class="filters">
        <div><label class="f">范围</label><select id="fscope">
          ${[['all', '全部'], ['follow', '我关注的'], ['friend', '我的好友'], ['mine', '我发的'], ['mention', '@我 / 提醒我的']].map(([v, l]) => `<option value="${v}" ${f.scope === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="f">发布人</label><select id="fauthor"><option value="">所有人</option>${authorOpts}</select></div>
        <div><label class="f">类型</label><select id="fkind"><option value="">全部</option>${Object.entries(KIND).map(([v, l]) => `<option value="${v}" ${f.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="f">起始日期</label><input type="date" id="ffrom" value="${f.from}"></div>
        <div><label class="f">截止日期</label><input type="date" id="fto" value="${f.to}"></div>
        <div><label class="f">排序</label><select id="forder"><option value="desc" ${f.order === 'desc' ? 'selected' : ''}>最新在前</option><option value="asc" ${f.order === 'asc' ? 'selected' : ''}>最早在前</option></select></div>
      </div>
      <label class="f">标签（选父标签会包含所有子标签；选主标签会包含同义标签）</label>
      <div class="row"><div class="chips" id="ftags">${f.tags.map(id => { const t = S.tById.get(id); return t ? `<span class="chip">#${esc(t.name)}<button data-act="untag" data-id="${id}">×</button></span>` : ''; }).join('')}</div>
        <input type="text" id="ftagin" list="taglist" placeholder="输入标签名后回车" style="max-width:200px">
        <select id="fmode" class="inline"><option value="and" ${f.mode === 'and' ? 'selected' : ''}>同时包含</option><option value="or" ${f.mode === 'or' ? 'selected' : ''}>包含任一</option></select></div>
      <p><button class="btn sm" id="freset">清空筛选</button></p>
    </div></div>
  <div id="list"></div>`;
  const reload = () => mountList($('#list'), (o, n) => fetchPosts(F, o, n), '没有符合条件的内容');
  $('#ftoggle').onclick = () => $('#fpanel').classList.toggle('hide');
  const bind = (id, key) => $(id).addEventListener('change', e => { F[key] = e.target.value; reload(); });
  bind('#fq', 'q'); bind('#fscope', 'scope'); bind('#fauthor', 'author'); bind('#fkind', 'kind');
  bind('#ffrom', 'from'); bind('#fto', 'to'); bind('#forder', 'order'); bind('#fmode', 'mode');
  $('#ftagin').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const t = S.tags.find(x => x.name.toLowerCase() === e.target.value.trim().replace(/^#/, '').toLowerCase());
    if (!t) return toast('标签库里没有这个标签');
    if (!F.tags.includes(t.id)) F.tags.push(t.id); viewFeed();
  });
  $('#freset').onclick = () => { F = F0(); viewFeed(); };
  reload();
}

// ================= 帖子详情 + 评论 =================
let replyTo = null;
async function viewPost(id) {
  const p = await fetchPost(id);
  if (!p) { $('#view').innerHTML = '<div class="card">这条内容不存在，或者你没有查看权限。</div>'; return; }
  replyTo = null;
  $('#view').innerHTML = `<p><a href="javascript:history.back()">← 返回</a></p>${postCard(p, { detail: true })}
    <div class="card" id="cmts"></div>`;
  await loadComments(id);
}
async function loadComments(pid) {
  const { data, error } = await sb.from('comments').select('*').eq('post_id', pid).order('created_at');
  if (error) return fail(error);
  const top = data.filter(c => !c.parent_id), byId = new Map(data.map(c => [c.id, c]));
  const rootOf = c => { let x = c; while (x.parent_id && byId.has(x.parent_id)) x = byId.get(x.parent_id); return x.id; };
  const kids = new Map(); data.filter(c => c.parent_id).forEach(c => { const r = rootOf(c); (kids.get(r) || kids.set(r, []).get(r)).push(c); });
  const one = (c, sub) => {
    const a = S.pById.get(c.author_id), par = c.parent_id && byId.get(c.parent_id);
    return `<div class="cmt ${sub ? '' : ''}" data-cid="${c.id}">${avatarHtml(a, 32)}<div class="grow">
      <b>${esc(nameOf(c.author_id))}</b> <small>${timeAgo(c.created_at)}</small>
      <div class="post-body">${sub && par && par.parent_id !== undefined && rootOf(par) !== par.id ? `<span class="muted">回复 ${esc(nameOf(par.author_id))}：</span>` : ''}${renderBody(c.body, usernames())}</div>
      <small><a href="javascript:void 0" data-act="reply" data-id="${c.id}">回复</a>
      ${c.author_id === S.me.id || S.me.is_admin ? ` · <a href="javascript:void 0" data-act="delcmt" data-id="${c.id}">删除</a>` : ''}</small></div></div>`;
  };
  $('#cmts').innerHTML = `<h3>评论 ${data.length}</h3>
    ${top.map(c => one(c) + (kids.get(c.id) ? `<div class="cmt-sub">${kids.get(c.id).map(k => one(k, true)).join('')}</div>` : '')).join('') || '<p class="muted">还没有评论</p>'}
    <div style="margin-top:12px"><div id="replying" class="muted hide"></div>
    <textarea id="cbody" style="min-height:70px" placeholder="写评论…（可以 @用户名 提醒对方）"></textarea>
    <p><button class="btn primary" id="csend">发送</button></p></div>`;
  $('#csend').onclick = async () => {
    const body = $('#cbody').value.trim(); if (!body) return;
    $('#csend').disabled = true;
    const { error } = await sb.from('comments').insert({ post_id: pid, body, parent_id: replyTo });
    if (error) { $('#csend').disabled = false; return fail(error, '发送失败'); }
    replyTo = null; await loadComments(pid); replaceCard(pid);
  };
  if (replyTo) setReply(replyTo, byId);
  window.__cmap = byId;
}
function setReply(id, map = window.__cmap) {
  replyTo = id; const c = map?.get(id), r = $('#replying'); if (!r || !c) return;
  r.classList.remove('hide'); r.innerHTML = `回复 ${esc(nameOf(c.author_id))} <a href="javascript:void 0" data-act="unreply">取消</a>`;
  $('#cbody').focus();
}

// ================= 发布 / 编辑 =================
function openComposer(post) {
  const editing = !!post;
  const myGroups = S.groups.filter(g => g.owner_id === S.me.id);
  const others = S.profiles.filter(p => p.id !== S.me.id);
  const st = { kind: post?.kind || 'short', color: post?.color || NOTE_COLORS[0],
    tags: (post?.post_tags || []).map(x => S.tById.get(x.tag_id)?.name).filter(Boolean) };
  const pickU = (name, sel) => `<div class="pick">${others.map(p => `<label><input type="checkbox" name="${name}" value="${p.id}" ${sel?.includes(p.id) ? 'checked' : ''}> ${esc(p.display_name || p.username)} <small>@${esc(p.username)}</small></label>`).join('') || '<small>还没有别人</small>'}</div>`;
  const pickG = (name, sel) => `<div class="pick">${myGroups.map(g => `<label><input type="checkbox" name="${name}" value="${g.id}" ${sel?.includes(g.id) ? 'checked' : ''}> <span class="chip role" style="background:${esc(g.color)}">${esc(g.name)}</span></label>`).join('') || '<small>你还没有创建身份组（在「人脉」页创建）</small>'}</div>`;
  const m = modal(`
    <h3>${editing ? '编辑内容' : '发布'}</h3>
    <div class="seg" id="ckind">${Object.entries(KIND).map(([v, l]) => `<label><input type="radio" name="k" value="${v}" ${st.kind === v ? 'checked' : ''}>${l}</label>`).join('')}</div>
    <div id="ctitlew"><label class="f">标题</label><input type="text" id="ctitle" maxlength="100" value="${esc(post?.title || '')}"></div>
    <label class="f">内容 <small>（支持 **粗体** *斜体* ~~删除线~~ \`代码\`；直接贴 B站/Steam/YouTube/图片链接会自动出预览；@用户名 会通知对方）</small></label>
    <textarea id="cbody2">${esc(post?.body || '')}</textarea>
    <div id="ccolorw"><label class="f">便利贴颜色</label><div class="swatches">${NOTE_COLORS.map(c => `<span class="sw ${c === st.color ? 'on' : ''}" data-c="${c}" style="background:${c}"></span>`).join('')}</div></div>
    <label class="f">标签（回车添加；没有的标签会自动新建，同义标签会自动归到主标签）</label>
    <div class="chips" id="ctags"></div>
    <input type="text" id="ctagin" list="taglist" placeholder="例如：星露谷物语" style="margin-top:6px">
    <label class="f">谁能看</label>
    <select id="cvis">${Object.entries(VIS).map(([v, l]) => `<option value="${v}" ${(post?.visibility || 'public') === v ? 'selected' : ''}>${l}${v === 'friends' ? '（你标记为“好友”的人）' : ''}</option>`).join('')}</select>
    <div id="ccustom" class="hide"><label class="f">指定的人</label>${pickU('au', post?.audience_users)}<label class="f">指定的身份组</label>${pickG('ag', post?.audience_groups)}</div>
    <details><summary>🔔 额外提醒（对方必须有权限看到才会收到）</summary>
      <label class="f">提醒这些人</label>${pickU('nu', post?.notify_users)}<label class="f">提醒这些身份组</label>${pickG('ng', post?.notify_groups)}
      ${editing ? '<small>注：编辑已发布的内容不会重新发送提醒。</small>' : ''}</details>
    <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" id="ccancel">取消</button><button class="btn primary" id="csave">${editing ? '保存' : '发布'}</button></div>`);
  const sync = () => {
    st.kind = $('input[name=k]:checked', m).value;
    $('#ctitlew', m).classList.toggle('hide', st.kind !== 'post'); $('#ccolorw', m).classList.toggle('hide', st.kind !== 'note');
    $('#ccustom', m).classList.toggle('hide', $('#cvis', m).value !== 'custom');
  };
  const drawTags = () => { $('#ctags', m).innerHTML = st.tags.map((t, i) => `<span class="chip">#${esc(t)}<button data-i="${i}">×</button></span>`).join(''); };
  const addTag = v => { v = v.trim().replace(/^[#＃]/, ''); if (v && !st.tags.some(x => x.toLowerCase() === v.toLowerCase())) st.tags.push(v); drawTags(); };
  $('#ckind', m).onchange = sync; $('#cvis', m).onchange = sync; sync(); drawTags();
  $$('.sw', m).forEach(s => s.onclick = () => { st.color = s.dataset.c; $$('.sw', m).forEach(x => x.classList.toggle('on', x === s)); });
  $('#ctags', m).onclick = e => { const b = e.target.closest('button'); if (b) { st.tags.splice(+b.dataset.i, 1); drawTags(); } };
  const tin = $('#ctagin', m);
  tin.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ',' || e.key === '，') { e.preventDefault(); addTag(tin.value); tin.value = ''; } });
  tin.addEventListener('change', () => { if (S.tags.some(t => t.name === tin.value)) { addTag(tin.value); tin.value = ''; } });
  $('#ccancel', m).onclick = () => m.close();
  const checked = n => $$(`input[name=${n}]:checked`, m).map(x => x.value);
  $('#csave', m).onclick = async () => {
    addTag(tin.value); tin.value = '';
    const body = $('#cbody2', m).value.trim(), title = $('#ctitle', m).value.trim(), vis = $('#cvis', m).value;
    if (!body && !title) return toast('写点什么吧');
    const row = { kind: st.kind, title: st.kind === 'post' ? (title || null) : null, body, color: st.kind === 'note' ? st.color : null,
      visibility: vis, audience_users: vis === 'custom' ? checked('au') : [], audience_groups: vis === 'custom' ? checked('ag') : [],
      notify_users: checked('nu'), notify_groups: checked('ng') };
    if (vis === 'custom' && !row.audience_users.length && !row.audience_groups.length) return toast('请至少选一个可见的人或身份组');
    $('#csave', m).disabled = true;
    try {
      let id = post?.id;
      if (editing) { const { error } = await sb.from('posts').update({ ...row, updated_at: new Date().toISOString() }).eq('id', id); if (error) throw error; }
      else { const { data, error } = await sb.from('posts').insert(row).select('id').single(); if (error) throw error; id = data.id; }
      const want = await resolveTags(st.tags), have = (post?.post_tags || []).map(x => x.tag_id);
      const add = want.filter(t => !have.includes(t)), del = have.filter(t => !want.includes(t));
      if (del.length) { const { error } = await sb.from('post_tags').delete().eq('post_id', id).in('tag_id', del); if (error) throw error; }
      if (add.length) { const { error } = await sb.from('post_tags').insert(add.map(tag_id => ({ post_id: id, tag_id }))); if (error) throw error; }
      m.close(); toast(editing ? '已保存' : '已发布'); route();
    } catch (e) { $('#csave', m).disabled = false; fail(e, '保存失败'); }
  };
}

// ================= 用户主页 =================
async function viewProfile(username) {
  const p = S.pByName.get((username || S.me.username).toLowerCase());
  if (!p) { $('#view').innerHTML = '<div class="card">找不到这个用户</div>'; return; }
  const mine = p.id === S.me.id, rel = S.rel.get(p.id);
  $('#view').innerHTML = `
  <div class="card"><div class="row" style="align-items:flex-start">${avatarHtml(p, 84)}
    <div class="grow"><h2 style="margin:0">${esc(p.display_name || p.username)} ${roleBadges(p.id)}${p.is_admin ? ' <span class="chip">管理员</span>' : ''}</h2>
      <div class="muted">@${esc(p.username)} · 加入于 ${new Date(p.created_at).toLocaleDateString('zh-CN')}</div>
      ${p.signature ? `<p style="margin:.5em 0">✎ ${renderBody(p.signature, [])}</p>` : ''}
    </div></div>
    ${p.bio ? `<div class="post-body" style="margin-top:8px">${renderBody(p.bio, usernames())}</div>` : ''}
    <div class="row" style="margin-top:10px">${mine ? '<a class="btn" href="#/settings">编辑资料</a>' : `
      <small>我对 ta 的关系：</small>
      ${[['', '无'], ['follow', '关注'], ['friend', '好友']].map(([k, l]) => `<button class="btn sm ${(rel?.kind || '') === k ? 'on' : ''}" data-act="setrel" data-id="${p.id}" data-k="${k}">${l}</button>`).join('')}
      ${rel?.note ? `<small>备注：${esc(rel.note)}</small>` : ''}`}</div></div>
  <div id="list"></div>`;
  await mountList($('#list'), (o, n) => fetchPosts({ ...F0(), author: p.id }, o, n), mine ? '你还没发过内容' : '没有你能看到的内容');
}

// ================= 标签库 =================
async function viewTags() {
  const { data: pt } = await sb.from('post_tags').select('tag_id').limit(10000);
  const cnt = new Map(); (pt || []).forEach(x => cnt.set(x.tag_id, (cnt.get(x.tag_id) || 0) + 1));
  const syns = new Map(), kids = new Map(), roots = [];
  for (const t of S.tags) {
    if (t.canonical_id && S.tById.has(t.canonical_id)) (syns.get(t.canonical_id) || syns.set(t.canonical_id, []).get(t.canonical_id)).push(t);
    else if (t.parent_id && S.tById.has(t.parent_id)) (kids.get(t.parent_id) || kids.set(t.parent_id, []).get(t.parent_id)).push(t);
    else roots.push(t);
  }
  const node = (t, depth = 0) => `<li>${tagChip(t, ` <small>${cnt.get(t.id) || 0}</small>`)}
    ${(syns.get(t.id) || []).map(s => `<span class="syn">≈ ${esc(s.name)}</span>`).join(' ')}
    <a href="javascript:void 0" data-act="edittag" data-id="${t.id}" class="syn">编辑</a>
    ${kids.get(t.id) && depth < 8 ? `<ul>${kids.get(t.id).map(k => node(k, depth + 1)).join('')}</ul>` : ''}</li>`;
  $('#view').innerHTML = `<div class="card"><div class="row"><h2 class="grow" style="margin:0">标签库</h2><button class="btn primary" data-act="edittag">＋ 新建标签</button></div>
    <p class="muted">标签由大家共同维护。<b>父子</b>：给标签设置“属于”的大类（如 星露谷物语 → 游戏），筛选大类时会包含所有子类。<b>同义</b>：把写法不同但意思一样的标签指向主标签（如 弹丸论破 ≈ 枪弹辩驳），发布时自动归并，筛选时互通。点标签名即可按它筛选。</p>
    <div class="tree"><ul>${roots.map(r => node(r)).join('') || '<li class="muted">还没有标签，发布内容时输入的新标签会自动出现在这里</li>'}</ul></div></div>`;
}
function openTagEditor(id) {
  const t = id ? S.tById.get(id) : null;
  const banned = t ? descendantsOf(t.id) : new Set();
  const hasSyn = t && S.tags.some(x => x.canonical_id === t.id);
  const opts = (sel, skipSyn) => `<option value="">（无）</option>` + S.tags.filter(x => !banned.has(x.id) && !(skipSyn && x.canonical_id))
    .map(x => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const m = modal(`<h3>${t ? '编辑标签' : '新建标签'}</h3>
    <label class="f">名称</label><input type="text" id="tn" value="${esc(t?.name || '')}" maxlength="40">
    <label class="f">说明（可选，鼠标悬停显示）</label><input type="text" id="td" value="${esc(t?.description || '')}">
    <label class="f">属于（父标签，可选）</label><select id="tp">${opts(t?.parent_id, true)}</select>
    <label class="f">同义于（让这个标签成为另一个主标签的别名）</label>
    ${hasSyn ? '<small>这个标签已有别名，不能再设为别人的同义标签。</small>' : `<select id="tc">${opts(t?.canonical_id, true)}</select>`}
    <label class="f">颜色（可选）</label><div class="row"><input type="color" id="tcol" value="${t?.color || '#e0884f'}"><label><input type="checkbox" id="tcn" ${t?.color ? '' : 'checked'}> 不指定</label></div>
    <div class="row" style="margin-top:16px">${t ? '<button class="btn danger" id="tdel">删除</button>' : ''}<span class="grow"></span><button class="btn" id="tx">取消</button><button class="btn primary" id="ts">保存</button></div>`);
  $('#tx', m).onclick = () => m.close();
  $('#ts', m).onclick = async () => {
    const name = $('#tn', m).value.trim().replace(/^[#＃]/, ''); if (!name) return toast('名称不能为空');
    const row = { name, description: $('#td', m).value.trim(), parent_id: $('#tp', m).value || null,
      canonical_id: hasSyn ? null : ($('#tc', m).value || null), color: $('#tcn', m).checked ? null : $('#tcol', m).value };
    if (row.canonical_id) row.parent_id = null;
    const { error } = t ? await sb.from('tags').update(row).eq('id', t.id) : await sb.from('tags').insert(row);
    if (error) return fail(/duplicate|unique/i.test(error.message) ? new Error('已经有同名标签了') : error, '保存失败');
    await loadTags(); m.close(); route();
  };
  $('#tdel', m)?.addEventListener('click', async () => {
    if (!confirm('删除这个标签？（已打上它的内容会失去这个标签）')) return;
    const { error, count } = await sb.from('tags').delete({ count: 'exact' }).eq('id', t.id);
    if (error || !count) return toast('只有标签创建者或管理员才能删除');
    await loadTags(); m.close(); route();
  });
}

// ================= 人脉 / 身份组 =================
async function viewPeople() {
  const others = S.profiles.filter(p => p.id !== S.me.id);
  const mine = S.groups.filter(g => g.owner_id === S.me.id), joined = S.groups.filter(g => g.owner_id !== S.me.id && S.members.some(m => m.group_id === g.id && m.user_id === S.me.id));
  const memberChips = g => S.members.filter(m => m.group_id === g.id).map(m => `<span class="chip">${esc(nameOf(m.user_id))}<button data-act="rmmember" data-g="${g.id}" data-u="${m.user_id}">×</button></span>`).join('') || '<small>暂无成员</small>';
  $('#view').innerHTML = `
  <div class="card"><h2>人脉</h2><p class="muted">这里设置的关系只有你自己看得到。“好友”决定了你发的“仅好友”内容谁能看；“关注”用于首页筛选。备注只有你能看到。</p>
    ${others.map(p => { const r = S.rel.get(p.id); return `<div class="row" style="padding:6px 0;border-top:1px solid var(--line)">
      <a href="#/u/${encodeURIComponent(p.username)}">${avatarHtml(p, 38)}</a>
      <div class="grow"><a href="#/u/${encodeURIComponent(p.username)}"><b>${esc(p.display_name || p.username)}</b></a> ${roleBadges(p.id)}<br><small>${esc(p.signature || '@' + p.username)}</small></div>
      <input type="text" class="inline" style="width:130px" placeholder="备注" value="${esc(r?.note || '')}" data-note="${p.id}">
      <select class="inline" data-relsel="${p.id}"><option value="">无关系</option><option value="follow" ${r?.kind === 'follow' ? 'selected' : ''}>关注</option><option value="friend" ${r?.kind === 'friend' ? 'selected' : ''}>好友</option></select></div>`; }).join('') || '<p class="muted">还没有其他人，把网址和邀请码发给朋友吧</p>'}
  </div>
  <div class="card"><h2>我的身份组</h2><p class="muted">身份组可以用来：①发内容时选择“仅这个组可见”；②一次提醒整组人；③勾选“显示为头衔”后，会作为徽章显示在成员名字旁边。</p>
    ${mine.map(g => `<div style="padding:8px 0;border-top:1px solid var(--line)">
      <div class="row"><span class="chip role" style="background:${esc(g.color)};font-size:.9em">${esc(g.name)}</span>
        <label><input type="checkbox" data-gbadge="${g.id}" ${g.badge ? 'checked' : ''}> 显示为头衔</label><input type="color" data-gcolor="${g.id}" value="${g.color}">
        <span class="grow"></span><button class="btn sm danger" data-act="delgroup" data-id="${g.id}">删除</button></div>
      <div class="chips" style="margin:6px 0">${memberChips(g)}</div>
      <select data-addmember="${g.id}" class="inline"><option value="">＋ 添加成员…</option>${others.filter(p => !S.members.some(m => m.group_id === g.id && m.user_id === p.id)).map(p => `<option value="${p.id}">${esc(p.display_name || p.username)}</option>`).join('')}</select></div>`).join('') || '<p class="muted">你还没有身份组</p>'}
    <div class="row" style="margin-top:12px"><input type="text" id="gname" class="grow" placeholder="新身份组名称，如：游戏搭子" maxlength="20"><input type="color" id="gcolor" value="#8fbf9f"><button class="btn primary" id="gadd">创建</button></div>
    ${joined.length ? `<h3 style="margin-top:18px">我所在的身份组</h3><div class="chips">${joined.map(g => `<span class="chip role" style="background:${esc(g.color)}">${esc(g.name)}</span><small>by ${esc(nameOf(g.owner_id))}</small>`).join('')}</div>` : ''}
  </div>`;
  $$('[data-relsel]').forEach(s => s.onchange = () => setRel(s.dataset.relsel, s.value, $(`[data-note="${s.dataset.relsel}"]`).value, false));
  $$('[data-note]').forEach(i => i.onchange = () => { const r = S.rel.get(i.dataset.note); if (r) setRel(i.dataset.note, r.kind, i.value, false); else toast('先选一个关系再写备注'); });
  $$('[data-gbadge]').forEach(c => c.onchange = async () => { await sb.from('groups').update({ badge: c.checked }).eq('id', c.dataset.gbadge); await loadPeople(); toast('已更新'); });
  $$('[data-gcolor]').forEach(c => c.onchange = async () => { await sb.from('groups').update({ color: c.value }).eq('id', c.dataset.gcolor); await loadPeople(); viewPeople(); });
  $$('[data-addmember]').forEach(s => s.onchange = async () => {
    if (!s.value) return;
    const { error } = await sb.from('group_members').insert({ group_id: s.dataset.addmember, user_id: s.value });
    if (error) return fail(error); await loadPeople(); viewPeople();
  });
  $('#gadd').onclick = async () => {
    const name = $('#gname').value.trim(); if (!name) return;
    const { error } = await sb.from('groups').insert({ name, color: $('#gcolor').value }); if (error) return fail(error);
    await loadPeople(); viewPeople();
  };
}
async function setRel(target, kind, note, rerender = true) {
  if (!kind) { await sb.from('relations').delete().eq('target_id', target); S.rel.delete(target); }
  else {
    const { data, error } = await sb.from('relations').upsert({ owner_id: S.me.id, target_id: target, kind, note: note || '' }, { onConflict: 'owner_id,target_id' }).select().single();
    if (error) return fail(error); S.rel.set(target, data);
  }
  toast('已更新'); if (rerender) route();
}

// ================= 通知 =================
async function viewNotifications() {
  const { data, error } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(60);
  if (error) return fail(error);
  $('#view').innerHTML = `<div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">通知</h2>
    <button class="btn sm" id="nperm">开启浏览器弹窗</button><button class="btn sm" id="nall">全部标为已读</button></div>
    ${data.map(n => `<div class="card notif ${n.read ? '' : 'unread'}" data-nid="${n.id}" data-post="${n.post_id || ''}">
      ${avatarHtml(S.pById.get(n.from_id), 36)}<div class="grow"><b>${esc(nameOf(n.from_id))}</b> ${NOTIF_TXT[n.type] || ''}
      ${n.snippet ? `<div class="muted" style="font-size:.9em">${esc(n.snippet)}</div>` : ''}</div><small>${timeAgo(n.created_at)}</small></div>`).join('') || '<div class="card muted">暂时没有通知</div>'}`;
  $$('.notif').forEach(el => el.onclick = async () => {
    await sb.from('notifications').update({ read: true }).eq('id', el.dataset.nid); refreshUnread();
    if (el.dataset.post) location.hash = '#/post/' + el.dataset.post; else el.classList.remove('unread');
  });
  $('#nall').onclick = async () => { await sb.from('notifications').update({ read: true }).eq('read', false); refreshUnread(); viewNotifications(); };
  $('#nperm').onclick = async () => { if (!('Notification' in window)) return toast('此浏览器不支持'); toast((await Notification.requestPermission()) === 'granted' ? '已开启（页面在后台时会弹窗）' : '未授权'); };
}

// ================= 设置 =================
async function viewSettings() {
  const me = S.me; let av = { style: 'thumbs', seed: me.username, bg: '', ...(me.avatar || {}) };
  let th = { name: 'cream', accent: '', ...(me.theme || {}) };
  const { data: ps } = await sb.from('private_settings').select('*').eq('user_id', me.id).maybeSingle();
  const types = ps?.push_types || ['mention', 'remind', 'comment', 'reply'];
  $('#view').innerHTML = `
  <div class="card"><h3>个人资料</h3>
    <label class="f">昵称</label><input type="text" id="sdn" maxlength="30" value="${esc(me.display_name || '')}">
    <label class="f">个性签名</label><input type="text" id="ssig" maxlength="80" value="${esc(me.signature || '')}">
    <label class="f">自我介绍</label><textarea id="sbio" style="min-height:80px">${esc(me.bio || '')}</textarea>
    <p><button class="btn primary" id="ssaveprof">保存资料</button></p></div>

  <div class="card"><h3>头像</h3><div class="row" style="align-items:flex-start"><div id="avprev"></div><div class="grow">
    <label class="f">风格（来自 DiceBear 开源库，全部是手工设计的矢量素材）</label><div class="av-styles" id="avstyles"></div>
    <div class="row" style="margin-top:8px"><div class="grow"><label class="f">种子（同样的文字永远生成同一个头像，随便写）</label><input type="text" id="avseed"></div>
      <button class="btn" id="avrand">🎲 随机</button></div>
    <div class="row" style="margin-top:8px"><label>背景色 <input type="color" id="avbg"></label><label><input type="checkbox" id="avbgn"> 透明/默认</label><label><input type="checkbox" id="avflip"> 左右翻转</label></div>
    <div class="row" style="margin-top:8px"><label class="btn">上传自己的图片<input type="file" id="avfile" accept="image/*" hidden></label><small>会裁成 128px 方图存进你的资料</small></div>
  </div></div><p><button class="btn primary" id="savatar">保存头像</button></p></div>

  <div class="card"><h3>外观</h3><div class="chips">${THEMES.map(([v, l]) => `<button class="btn sm ${th.name === v ? 'on' : ''}" data-theme="${v}">${l}</button>`).join('')}</div>
    <div class="row" style="margin-top:10px"><label>强调色 <input type="color" id="thacc" value="${th.accent || '#e0884f'}"></label><button class="btn sm" id="thaccreset">恢复主题默认色</button></div>
    <small>主题会跟着你的账号走，换设备登录也一样。</small></div>

  <div class="card"><h3>外部推送（被 @ / 被提醒时通知到 QQ、微信、手机）</h3>
    <p class="muted">网站本身没法直接给 QQ 发消息，所以借助“推送服务”：你在服务商那里拿到一个专属推送地址，贴在这里，之后有人 @ 你，服务器就会请求这个地址，消息就会出现在你的 QQ/微信/手机上。<b>地址相当于你的私人密钥，别人读不到。</b></p>
    <label class="f">推送方式</label><select id="pkind">
      ${[['', '不启用'], ['qmsg', 'QQ · Qmsg 酱 (qmsg.zendee.cn)'], ['serverchan', '微信 · Server 酱 Turbo (sct.ftqq.com)'], ['bark', 'iPhone · Bark'], ['ntfy', '手机/电脑 · ntfy'], ['webhook', '自建 · 通用 Webhook(POST JSON)，可接 QQ 机器人']].map(([v, l]) => `<option value="${v}" ${(ps?.push_kind || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <label class="f">推送地址（完整 https 链接）</label><input type="text" id="purl" placeholder="见 README 里各服务的格式" value="${esc(ps?.push_url || '')}">
    <label class="f">哪些事件要推送</label><div class="row">${Object.entries(NOTIF_TXT).map(([k, l]) => `<label><input type="checkbox" name="pt" value="${k}" ${types.includes(k) ? 'checked' : ''}> ${l.replace('在内容里 ', '').replace('你看一条内容', '')}</label>`).join('')}</div>
    <p class="row"><button class="btn primary" id="psave">保存</button><button class="btn" id="ptest">发送测试推送</button></p></div>

  <div class="card"><h3>账号</h3><div class="row"><input type="password" id="npw" placeholder="新密码（至少 6 位）" class="grow"><button class="btn" id="pwsave">修改密码</button></div>
    <p><button class="btn danger" id="logout">退出登录</button></p></div>
  <div class="card"><h3>邀请朋友</h3>
    <p class="muted">生成一个邀请链接发给朋友，对方点开就能注册。每个人都可以生成自己的邀请链接，朋友的朋友也可以继续邀请。</p>
    <div class="row"><label>最多可用 <select id="imax" class="inline"><option value="1">1 次</option><option value="5">5 次</option><option value="20" selected>20 次</option><option value="1000">不限</option></select></label>
      <button class="btn primary" id="inew">生成邀请链接</button></div><div id="ilist" style="margin-top:10px"></div></div>
  ${me.is_admin ? `<div class="card"><h3>管理员</h3><label class="f">注册方式</label>
    <select id="rmode"><option value="invite">需要邀请链接（成员都能生成）</option><option value="open">完全开放（任何拿到网址的人都能注册）</option></select></div>` : ''}`;

  // --- 资料
  $('#ssaveprof').onclick = async () => {
    const { error } = await sb.from('profiles').update({ display_name: $('#sdn').value.trim() || me.username, signature: $('#ssig').value.trim(), bio: $('#sbio').value.trim() }).eq('id', me.id);
    if (error) return fail(error); await loadPeople(); S.me = S.pById.get(me.id); toast('已保存');
  };
  // --- 头像
  const drawAv = () => {
    $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96);
    $('#avstyles').innerHTML = AVATAR_STYLES.map(([s, l]) => `<button data-s="${s}" class="${av.type !== 'img' && av.style === s ? 'on' : ''}"><img src="${esc(avatarUrl({ ...av, type: 'dicebear', style: s }))}" width="44" height="44" loading="lazy"><br>${l}</button>`).join('');
    $('#avseed').value = av.seed || ''; $('#avbg').value = av.bg || '#ffffff'; $('#avbgn').checked = !av.bg; $('#avflip').checked = !!av.flip;
  };
  drawAv();
  $('#avstyles').onclick = e => { const b = e.target.closest('button'); if (b) { av = { ...av, type: 'dicebear', style: b.dataset.s }; delete av.data; drawAv(); } };
  $('#avseed').oninput = e => { av = { ...av, type: 'dicebear', seed: e.target.value }; $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96); };
  $('#avseed').onchange = drawAv;
  $('#avrand').onclick = () => { av = { ...av, type: 'dicebear', seed: Math.random().toString(36).slice(2, 9) }; drawAv(); };
  $('#avbg').oninput = e => { av = { ...av, type: 'dicebear', bg: e.target.value }; $('#avbgn').checked = false; $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96); };
  $('#avbg').onchange = drawAv;
  $('#avbgn').onchange = e => { av = { ...av, type: 'dicebear', bg: e.target.checked ? '' : $('#avbg').value }; drawAv(); };
  $('#avflip').onchange = e => { av = { ...av, type: 'dicebear', flip: e.target.checked }; drawAv(); };
  $('#avfile').onchange = async e => { try { av = { type: 'img', data: await fileToAvatar(e.target.files[0]) }; drawAv(); } catch (err) { fail(err); } };
  $('#savatar').onclick = async () => {
    const { error } = await sb.from('profiles').update({ avatar: av }).eq('id', me.id);
    if (error) return fail(error); await loadPeople(); S.me = S.pById.get(me.id); toast('头像已保存');
  };
  // --- 主题
  const saveTheme = async () => {
    applyTheme(th); localStorage.setItem('bbs_theme', JSON.stringify(th));
    await sb.from('profiles').update({ theme: th }).eq('id', me.id); S.me.theme = th;
  };
  $$('[data-theme]').forEach(b => b.onclick = async () => { th.name = b.dataset.theme; await saveTheme(); $$('[data-theme]').forEach(x => x.classList.toggle('on', x === b)); });
  $('#thacc').onchange = async e => { th.accent = e.target.value; await saveTheme(); };
  $('#thaccreset').onclick = async () => { th.accent = ''; await saveTheme(); };
  // --- 推送
  $('#psave').onclick = async () => {
    const url = $('#purl').value.trim(), kind = $('#pkind').value;
    if (kind && !/^https:\/\//.test(url)) return toast('推送地址必须以 https:// 开头');
    const { error } = await sb.from('private_settings').upsert({ user_id: me.id, push_kind: kind || null, push_url: kind ? url : null, push_types: $$('input[name=pt]:checked').map(x => x.value) });
    if (error) return fail(error); toast('已保存');
  };
  $('#ptest').onclick = async () => { const { error } = await sb.rpc('send_test_push'); error ? fail(error, '请先保存设置') : toast('已发出，稍等几秒看看手机/QQ'); };
  // --- 账号
  $('#pwsave').onclick = async () => { const { error } = await sb.auth.updateUser({ password: $('#npw').value }); error ? fail(error) : (toast('密码已修改'), $('#npw').value = ''); };
  $('#logout').onclick = async () => { await sb.auth.signOut(); location.hash = ''; S.me = null; showAuth(); };
  // --- 邀请
  const linkOf = c => `${location.origin}${location.pathname}#/join/${c}`;
  const drawInvites = async () => {
    const { data, error } = await sb.from('invites').select('*').eq('created_by', me.id).order('created_at', { ascending: false });
    if (error) return fail(error);
    $('#ilist').innerHTML = data.map(i => `<div class="row" style="padding:5px 0;border-top:1px solid var(--line)">
      <input type="text" readonly value="${esc(linkOf(i.code))}" class="grow" onfocus="this.select()">
      <small>${i.uses}/${i.max_uses >= 1000 ? '∞' : i.max_uses}${i.disabled ? ' · 已停用' : ''}</small>
      <button class="btn sm" data-copy="${esc(linkOf(i.code))}">复制</button>
      ${i.disabled ? '' : `<button class="btn sm danger" data-stop="${i.code}">停用</button>`}</div>`).join('') || '<small>还没有邀请链接</small>';
    $$('[data-copy]').forEach(b => b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('已复制'), () => toast('复制失败，请手动选中复制')));
    $$('[data-stop]').forEach(b => b.onclick = async () => { await sb.from('invites').update({ disabled: true }).eq('code', b.dataset.stop); drawInvites(); });
  };
  $('#inew').onclick = async () => {
    const { error } = await sb.from('invites').insert({ max_uses: +$('#imax').value }); if (error) return fail(error); drawInvites();
  };
  drawInvites();
  if (me.is_admin) {
    const { data: m } = await sb.rpc('registration_mode'); $('#rmode').value = m || 'invite';
    $('#rmode').onchange = async e => { const { error } = await sb.rpc('set_registration_mode', { m: e.target.value }); error ? fail(error) : toast('已更新'); };
  }
}

// ================= 全局点击事件 =================
const ACT = {
  compose: () => openComposer(),
  async like(el) {
    const id = el.dataset.id, on = el.classList.contains('on');
    const { error } = on ? await sb.from('likes').delete().eq('post_id', id).eq('user_id', S.me.id) : await sb.from('likes').insert({ post_id: id });
    if (error) return fail(error); replaceCard(id);
  },
  async edit(el) { openComposer(await fetchPost(el.dataset.id)); },
  async del(el) {
    if (!confirm('确定删除？不能恢复。')) return;
    const { error } = await sb.from('posts').delete().eq('id', el.dataset.id); if (error) return fail(error);
    if (location.hash.startsWith('#/post/')) location.hash = '#/'; else $(`[data-pid="${el.dataset.id}"]`)?.remove();
  },
  async pin(el) {
    const p = await fetchPost(el.dataset.id);
    const { error } = await sb.from('posts').update({ pinned: !p.pinned }).eq('id', p.id); if (error) return fail(error); route();
  },
  tagfilter(el) { F = F0(); F.tags = [el.dataset.id]; location.hash === '#/' ? viewFeed() : (location.hash = '#/'); },
  untag(el) { F.tags = F.tags.filter(x => x !== el.dataset.id); viewFeed(); },
  reply(el) { setReply(el.dataset.id); },
  unreply() { replyTo = null; $('#replying').classList.add('hide'); },
  async delcmt(el) {
    if (!confirm('删除这条评论？')) return;
    const { error } = await sb.from('comments').delete().eq('id', el.dataset.id); if (error) return fail(error);
    const pid = location.hash.split('/')[2]; await loadComments(pid); replaceCard(pid);
  },
  setrel(el) { setRel(el.dataset.id, el.dataset.k, S.rel.get(el.dataset.id)?.note); },
  edittag(el) { openTagEditor(el.dataset.id); },
  async rmmember(el) {
    const { error } = await sb.from('group_members').delete().eq('group_id', el.dataset.g).eq('user_id', el.dataset.u);
    if (error) return fail(error); await loadPeople(); viewPeople();
  },
  async delgroup(el) {
    if (!confirm('删除这个身份组？（已经设为“指定身份组可见”的内容将不再对这个组开放）')) return;
    const { error } = await sb.from('groups').delete().eq('id', el.dataset.id); if (error) return fail(error); await loadPeople(); viewPeople();
  },
};
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el || !ACT[el.dataset.act]) return;
  e.preventDefault();
  try { await ACT[el.dataset.act](el); } catch (err) { fail(err); }
});

// ================= go =================
sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') { S.me = null; showAuth(); } });
start();
