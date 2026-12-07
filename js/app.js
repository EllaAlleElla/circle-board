import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SITE_NAME } from './config.js';
import { createEditor } from './editor.js';
import { layoutPost, renumber } from './layout.js';
import { MAX_FILES, MAX_SIZE, initFiles, clearFileCache, filesHtml, isImage, hydrate, sizeText, prepare, uploadFile, downloadFile, removeFiles, removePostFiles, removeUserFiles } from './files.js';
import { plainText } from './markup.js';
import { esc, renderBody, renderInline, extractUrls, htmlFrame, fitFrame, previewHtml, avatarHtml, avatarUrl, AVATAR_STYLES, timeAgo } from './render.js';
import { PUSH_KINDS, GUIDES, randomTopic } from './guides.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
initFiles(sb);

// ================= 全局状态 =================
const S = {
  me: null, profiles: [], pById: new Map(), pByName: new Map(), tags: [], tById: new Map(),
  groups: [], gById: new Map(), members: [], rel: new Map(), unread: 0, channel: null,
  prefs: {}, mutes: { user: new Set(), tag: new Set(), post: new Set() }, mutedTags: new Set(),
  bm: new Set(), todos: [], seen: new Map(), reminders: [], scope: new Set(), revealed: new Set(), timer: null,
};
const PREF0 = { auto_seen: false, seen_share: 'none', seen_users: [], def_vis: 'public', def_users: [], def_groups: [] };

const THEMES = [['cream', '奶油'], ['night', '夜间'], ['mint', '薄荷'], ['sakura', '樱花'], ['ocean', '海盐'], ['paper', '纸本'], ['terminal', '终端']];
const NOTE_COLORS = ['#fff3a8', '#ffd6e0', '#cfe8ff', '#d4f5d0', '#e6d9ff', '#ffe0b8'];
const VIS = { public: '🌐 所有人', friends: '👥 仅好友', custom: '🎯 指定的人/组', private: '🔒 仅自己' };
const KIND = { post: '帖子', short: '短发言', note: '便利贴' };
const NOTIF_TXT = { mention: '在内容里 @ 了你', remind: '提醒你看一条内容', comment: '评论了你的内容', reply: '回复了你的评论', like: '赞了你的内容', timer: '设置的提醒到时间了' };
const ROLE_TXT = { owner: '站长', admin: '副管理' };
const MUTE_TXT = { user: '你屏蔽了这位用户', post: '你屏蔽了这条内容', tag: '含有你屏蔽的标签' };

// ================= 小工具 =================
function toast(msg, ms = 2600) {
  const d = document.createElement('div'); d.textContent = msg; $('#toast').append(d); setTimeout(() => d.remove(), ms);
}
function modal(html) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener('mousedown', e => { if (e.target === bg) bg.remove(); });
  $('#modal-root').append(bg);
  bg.close = () => bg.remove();
  return bg;
}
const fail = (e, pre = '操作失败') => { console.error(e); toast(`${pre}：${e?.message || e}`, 4500); };
const nameOf = id => { const p = S.pById.get(id); return p ? (p.display_name || p.username) : '（已注销）'; };
const hexOf = s => [...new TextEncoder().encode(s.trim().toLowerCase())].map(b => b.toString(16).padStart(2, '0')).join('');
const emailOf = u => `u${hexOf(u)}@example.com`;   // 不用真实邮箱：用户名 → 一个内部假邮箱
const isAdmin = () => S.me && (S.me.role === 'owner' || S.me.role === 'admin');
const isOwner = () => S.me?.role === 'owner';
const fmtTime = iso => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const notifText = n => n.type === 'timer'
  ? (n.from_id === S.me.id ? '⏰ 你设置的提醒到时间了' : `⏰ ${nameOf(n.from_id)} 设置的提醒到时间了`)
  : `${nameOf(n.from_id)} ${NOTIF_TXT[n.type] || '有新通知'}`;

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
const unionExpand = ids => new Set(ids.flatMap(id => [...expandTag(id)]));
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
  S.tags = data; S.tById = new Map(data.map(t => [t.id, t])); refreshTagList(); recomputeMutedTags();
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
  if (S.me) S.me = S.pById.get(S.me.id) || S.me;
}
function recomputeMutedTags() { S.mutedTags = unionExpand([...S.mutes.tag]); }
async function loadPersonal() {
  const [m, b, t, s, r, ps] = await Promise.all([
    sb.from('mutes').select('*'), sb.from('bookmarks').select('post_id'),
    sb.from('todos').select('*').order('created_at'), sb.from('post_seen').select('*').eq('user_id', S.me.id),
    sb.from('reminders').select('*').eq('sent', false).order('remind_at'),
    sb.from('private_settings').select('prefs').eq('user_id', S.me.id).maybeSingle(),
  ]);
  S.mutes = { user: new Set(), tag: new Set(), post: new Set() };
  (m.data || []).forEach(x => S.mutes[x.kind]?.add(x.target_id));
  recomputeMutedTags();
  S.bm = new Set((b.data || []).map(x => x.post_id));
  S.todos = t.data || [];
  S.seen = new Map((s.data || []).map(x => [x.post_id, x]));
  S.reminders = r.data || [];
  S.prefs = { ...PREF0, ...(ps.data?.prefs || {}) };
  if (isAdmin()) { const { data } = await sb.rpc('admin_scope'); S.scope = new Set((data || []).map(x => x.id)); } else S.scope = new Set();
}
async function reloadTodos() { const { data } = await sb.from('todos').select('*').order('created_at'); S.todos = data || []; }
async function reloadReminders() { const { data } = await sb.from('reminders').select('*').eq('sent', false).order('remind_at'); S.reminders = data || []; }
async function refreshUnread() {
  const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).eq('read', false);
  S.unread = count || 0;
  const b = $('#nbadge'); if (b) { b.textContent = S.unread; b.classList.toggle('hide', !S.unread); }
  document.title = (S.unread ? `(${S.unread}) ` : '') + SITE_NAME;
}
const roleBadges = uid => {
  const p = S.pById.get(uid);
  const r = ROLE_TXT[p?.role] ? `<span class="chip role role-${p.role}">${ROLE_TXT[p.role]}</span> ` : '';
  return r + S.members.filter(m => m.user_id === uid).map(m => S.gById.get(m.group_id)).filter(g => g?.badge)
    .map(g => `<span class="chip role" style="background:${esc(g.color)}">${esc(g.name)}</span>`).join(' ');
};
const usernames = () => S.profiles.map(p => p.username);
const snippetOf = p => (p.warning ? '⚠ ' + p.warning : (p.title ? p.title + ' ' : '') + plainText(p.body)).slice(0, 60);

// ================= 登录 / 注册 =================
async function showAuth() {
  clearFileCache();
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
    S.me = { id: session.user.id };
    await Promise.all([loadPeople(), loadTags()]);
    S.me = S.pById.get(session.user.id);
    if (!S.me) { await sb.auth.signOut(); return showAuth(); }
    await loadPersonal();
  } catch (e) { fail(e, '加载失败，请检查 config.js 和数据库是否已初始化（运行最新版 schema.sql）'); return showAuth(); }
  if (S.me.theme?.name) { applyTheme(S.me.theme); localStorage.setItem('bbs_theme', JSON.stringify(S.me.theme)); }
  renderShell();
  subscribeNotifs();
  await refreshUnread();
  startTimer();
  route();
}
// 每分钟让数据库检查一次到期的定时提醒（有 pg_cron 时这只是双保险）
function startTimer() {
  clearInterval(S.timer);
  const tick = async () => {
    const { data } = await sb.rpc('fire_reminders');
    if (data > 0) { refreshUnread(); }
    if (S.me) { await reloadReminders(); drawSide(); }
  };
  tick(); S.timer = setInterval(tick, 60000);
}

function renderShell() {
  $('#app').innerHTML = `
  <header class="topbar"><div class="topbar-in">
    <a class="logo" href="#/">${esc(SITE_NAME)}</a>
    <nav class="nav" id="nav">
      <a href="#/" data-r="">首页</a><a href="#/tags" data-r="tags">标签</a><a href="#/people" data-r="people">好友</a>
      <a href="#/notifications" data-r="notifications">通知<span class="badge hide" id="nbadge"></span></a>
      <a href="#/u/${encodeURIComponent(S.me.username)}" data-r="u">我的</a><a href="#/settings" data-r="settings">设置</a>
      ${isAdmin() ? '<a href="#/admin" data-r="admin">🛡 管理</a>' : ''}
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
      const n = payload.new, txt = notifText(n);
      toast('🔔 ' + txt, 4500);
      if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(SITE_NAME, { body: txt + (n.snippet ? '\n' + n.snippet : '') });
      refreshUnread();
      if (location.hash.startsWith('#/notifications')) viewNotifications();
    }).subscribe();
}

// ================= 路由 =================
const VIEWS = { '': viewFeed, post: viewPost, u: viewProfile, tags: viewTags, people: viewPeople, notifications: viewNotifications, settings: viewSettings, admin: viewAdmin };
async function route() {
  if (!S.me) return;
  const [a = '', b] = location.hash.replace(/^#\/?/, '').split('/');
  $$('#nav a').forEach(x => x.classList.toggle('on', x.dataset.r === a));
  const view = $('#view'); view.innerHTML = '<p class="muted">加载中…</p>';
  view.classList.toggle('wide', a === '');
  try {
    await loadPeople();        // 每次换页都重读，刚注册的朋友才会出现
    await (VIEWS[a] || viewFeed)(b ? decodeURIComponent(b) : undefined);
  }
  catch (e) { fail(e, '页面出错'); }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ================= 屏蔽 =================
function hasTagIn(p, set) { return (p.post_tags || []).some(x => set.has(x.tag_id)); }
function muteReason(p) {
  if (p.author_id === S.me.id || S.revealed.has(p.id)) return null;
  if (S.mutes.user.has(p.author_id)) return 'user';
  if (S.mutes.post.has(p.id)) return 'post';
  if (S.mutedTags.size && hasTagIn(p, S.mutedTags)) return 'tag';
  return null;
}
async function setMute(kind, id, on) {
  const { error } = on ? await sb.from('mutes').upsert({ owner_id: S.me.id, kind, target_id: id }, { onConflict: 'owner_id,kind,target_id' })
    : await sb.from('mutes').delete().eq('kind', kind).eq('target_id', id);
  if (error) return fail(error);
  on ? S.mutes[kind].add(id) : S.mutes[kind].delete(id);
  if (kind === 'tag') recomputeMutedTags();
  S.revealed.delete(id);
  toast(on ? '已屏蔽（可在 设置 → 屏蔽管理 里取消）' : '已取消屏蔽');
  route();
}

// ================= 帖子查询 =================
const F0 = () => ({ tags: [], exTags: [], mode: 'and', author: '', kind: '', scope: 'all', seen: '', from: '', to: '', q: '', order: 'desc' });
let F = F0();
const POST_SEL = '*, post_tags(tag_id), likes(user_id), comments(count)';

async function fetchPosts(f, offset = 0, limit = 20) {
  let sel = POST_SEL, ids = null;
  const ptFilters = [];
  if (f.tags.length) {
    if (f.mode === 'and') f.tags.forEach((t, i) => { sel += `, pt${i}:post_tags!inner(tag_id)`; ptFilters.push([`pt${i}.tag_id`, [...expandTag(t)]]); });
    else { sel += ', pt0:post_tags!inner(tag_id)'; ptFilters.push(['pt0.tag_id', [...unionExpand(f.tags)]]); }
  }
  if (f.scope === 'mention') {
    const { data } = await sb.from('notifications').select('post_id').in('type', ['mention', 'remind']).order('created_at', { ascending: false }).limit(100);
    ids = [...new Set((data || []).map(x => x.post_id).filter(Boolean))]; if (!ids.length) return [];
  }
  if (f.scope === 'bookmark') { ids = [...S.bm].slice(0, 150); if (!ids.length) return []; }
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
  if (data.some(p => !S.pById.has(p.author_id))) await loadPeople();
  return data;
}
async function fetchPost(id) {
  const { data, error } = await sb.from('posts').select(POST_SEL).eq('id', id).maybeSingle();
  if (error) throw error; return data;
}

// ================= 帖子卡片 =================
function postCard(p, { detail = false } = {}) {
  const reason = muteReason(p);
  if (reason) return `<article class="card ph" data-pid="${p.id}">🙈 ${MUTE_TXT[reason]} · <a href="javascript:void 0" data-act="reveal" data-id="${p.id}">仍然查看</a></article>`;
  const a = S.pById.get(p.author_id);
  const tags = (p.post_tags || []).map(x => S.tById.get(x.tag_id)).filter(Boolean);
  const liked = (p.likes || []).some(l => l.user_id === S.me.id);
  const nC = p.comments?.[0]?.count ?? 0;
  const mine = p.author_id === S.me.id;
  const gated = p.warning && !mine && !S.revealed.has(p.id);
  const long = !detail && (p.body.length > 420 || p.body.split('\n').length > 9);
  const lay = layoutPost(p, usernames());
  const urls = extractUrls(p.title + ' ' + p.body).slice(0, detail ? 4 : 2);
  const style = p.kind === 'note' ? `style="--note:${esc(p.color || NOTE_COLORS[0])}"` : '';
  const bm = S.bm.has(p.id), td = S.todos.some(t => t.post_id === p.id && !t.done), sn = S.seen.has(p.id);
  const content = gated ? `<div class="cw"><b>⚠ 内容提示</b><div style="margin:6px 0">${esc(p.warning)}</div>
      <button class="btn sm" data-act="reveal" data-id="${p.id}">我已了解，展开查看</button></div>` : `
    ${p.title && !lay.titleInFrame ? `<a class="post-title" href="#/post/${p.id}">${esc(p.title)}</a>` : ''}
    ${lay.bodyInFrame ? '' : `<div class="post-body ${long ? 'clamp' : ''} ${lay.bodyHtml.includes('data-img') ? 'media' : ''}">${lay.bodyHtml}</div>
    ${long ? `<a href="#/post/${p.id}">查看全文 →</a>` : ''}`}
    ${p.html ? htmlFrame(lay.frameCode, { full: detail }) + (detail ? '' : `<a class="html-more hide" href="#/post/${p.id}">查看全文 →</a>`) : ''}
    ${filesHtml(lay.rest)}
    ${urls.map(previewHtml).join('')}`;
  return `<article class="card post kind-${p.kind} ${p.pinned ? 'pinned' : ''}" data-pid="${p.id}" ${style}>
    ${p.pinned ? '<span class="pin-mark">📌</span>' : ''}
    <div class="post-head">
      <a href="#/u/${encodeURIComponent(a?.username || '')}">${avatarHtml(a, 40)}</a>
      <div class="grow"><a class="who" href="#/u/${encodeURIComponent(a?.username || '')}">${esc(nameOf(p.author_id))}</a> ${roleBadges(p.author_id)}
        <div class="muted" style="font-size:.85em"><a class="muted" href="#/post/${p.id}">${timeAgo(p.created_at)}</a> · ${KIND[p.kind]} · <span class="vis">${VIS[p.visibility]}</span>${p.warning && mine ? ' · ⚠ 有内容提示' : ''}</div></div>
    </div>
    ${content}
    ${tags.length ? `<div class="chips" style="margin-top:8px">${tags.map(t => tagChip(t)).join('')}</div>` : ''}
    <div class="post-foot">
      <button class="btn sm ${liked ? 'on' : ''}" data-act="like" data-id="${p.id}">${liked ? '♥' : '♡'} ${(p.likes || []).length || ''}</button>
      <a class="btn sm" href="#/post/${p.id}">💬 ${nC || '评论'}</a>
      <span class="grow"></span>
      <button class="btn sm ib ${bm ? 'on' : ''}" data-act="bm" data-id="${p.id}" title="收藏">${bm ? '★' : '☆'}</button>
      <button class="btn sm ib ${td ? 'on' : ''}" data-act="todo" data-id="${p.id}" title="加入待办（显示在首页侧栏）">☑</button>
      <button class="btn sm ib ${sn ? 'on' : ''}" data-act="seen" data-id="${p.id}" title="标记为看过">👁${sn ? ' 已看' : ''}</button>
      <button class="btn sm ib" data-act="remind" data-id="${p.id}" title="定时提醒">⏰</button>
      <button class="btn sm ib" data-act="menu" data-id="${p.id}" title="更多">⋯</button>
    </div></article>`;
}
async function replaceCard(id) {
  const p = await fetchPost(id), el = $(`[data-pid="${id}"]`); if (!el) return;
  if (!p) return el.remove();
  const t = document.createElement('div'); t.innerHTML = postCard(p, { detail: !!$('#cmts') }); el.replaceWith(t.firstElementChild);
}

// 带“加载更多”的列表。filter 用来在客户端隐藏内容（屏蔽 / 排除标签等）
function mountList(el, fetcher, empty = '这里还没有内容', filter = p => muteReason(p) !== 'user') {
  let offset = 0, shown = 0; const PAGE = 20;
  el.innerHTML = '<div class="items"></div><div class="more"></div>';
  const items = $('.items', el), more = $('.more', el);
  const load = async () => {
    more.innerHTML = '<p class="muted">加载中…</p>';
    let rows; try { rows = await fetcher(offset, PAGE); } catch (e) { more.innerHTML = ''; return fail(e, '加载失败'); }
    const keep = rows.filter(filter);
    items.insertAdjacentHTML('beforeend', keep.map(r => postCard(r)).join(''));
    offset += rows.length; shown += keep.length;
    if (rows.length === PAGE) more.innerHTML = '<p style="text-align:center"><button class="btn">加载更多</button></p>';
    else more.innerHTML = shown ? '' : `<p class="muted" style="text-align:center">${empty}</p>`;
    $('button', more)?.addEventListener('click', load);
  };
  return load();
}

// ================= 首页 =================
async function viewFeed() {
  const f = F, authorOpts = S.profiles.map(p => `<option value="${p.id}" ${f.author === p.id ? 'selected' : ''}>${esc(p.display_name || p.username)}</option>`).join('');
  const tagChips = (arr, act) => arr.map(id => { const t = S.tById.get(id); return t ? `<span class="chip">#${esc(t.name)}<button data-act="${act}" data-id="${id}">×</button></span>` : ''; }).join('');
  const open = f.tags.length || f.exTags.length || f.author || f.kind || f.from || f.to || f.seen || f.scope !== 'all';
  $('#view').innerHTML = `<div class="home"><div>
  <div class="card"><div class="row">
    <input type="search" id="fq" class="grow" placeholder="搜索关键词…" value="${esc(f.q)}">
    <button class="btn" id="ftoggle">筛选 ▾</button></div>
    <div id="fpanel" class="${open ? '' : 'hide'}">
      <div class="filters">
        <div><label class="f">范围</label><select id="fscope">
          ${[['all', '全部'], ['follow', '我关注的'], ['friend', '我的好友'], ['mine', '我发的'], ['bookmark', '⭐ 我的收藏'], ['mention', '@我 / 提醒我的']].map(([v, l]) => `<option value="${v}" ${f.scope === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="f">发布人</label><select id="fauthor"><option value="">所有人</option>${authorOpts}</select></div>
        <div><label class="f">类型</label><select id="fkind"><option value="">全部</option>${Object.entries(KIND).map(([v, l]) => `<option value="${v}" ${f.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="f">看过状态</label><select id="fseen"><option value="">全部</option><option value="unseen" ${f.seen === 'unseen' ? 'selected' : ''}>还没看过</option><option value="seen" ${f.seen === 'seen' ? 'selected' : ''}>已看过</option></select></div>
        <div><label class="f">起始日期</label><input type="date" id="ffrom" value="${f.from}"></div>
        <div><label class="f">截止日期</label><input type="date" id="fto" value="${f.to}"></div>
        <div><label class="f">排序</label><select id="forder"><option value="desc" ${f.order === 'desc' ? 'selected' : ''}>最新在前</option><option value="asc" ${f.order === 'asc' ? 'selected' : ''}>最早在前</option></select></div>
      </div>
      <label class="f">只看这些标签（选父标签会包含所有子标签；选主标签会包含同义标签）</label>
      <div class="row"><div class="chips">${tagChips(f.tags, 'untag')}</div>
        <input type="text" id="ftagin" list="taglist" placeholder="输入标签名后回车" style="max-width:200px">
        <select id="fmode" class="inline"><option value="and" ${f.mode === 'and' ? 'selected' : ''}>同时包含</option><option value="or" ${f.mode === 'or' ? 'selected' : ''}>包含任一</option></select></div>
      <label class="f">🚫 不看这些标签（含子标签和同义标签）</label>
      <div class="row"><div class="chips">${tagChips(f.exTags, 'untagex')}</div>
        <input type="text" id="fextagin" list="taglist" placeholder="输入标签名后回车" style="max-width:200px"></div>
      <p><button class="btn sm" id="freset">清空筛选</button> <small>想长期不看某个标签/某个人？用 设置 → 屏蔽管理。</small></p>
    </div></div>
  <div id="list"></div></div>
  <aside class="side"><div class="card" id="side"></div></aside></div>`;
  drawSide();
  const filter = p => {
    if (muteReason(p) === 'user') return false;
    if (f.exTags.length && hasTagIn(p, unionExpand(f.exTags))) return false;
    if (f.seen === 'unseen' && S.seen.has(p.id)) return false;
    if (f.seen === 'seen' && !S.seen.has(p.id)) return false;
    return true;
  };
  const reload = () => mountList($('#list'), (o, n) => fetchPosts(F, o, n), '没有符合条件的内容', filter);
  $('#ftoggle').onclick = () => $('#fpanel').classList.toggle('hide');
  const bind = (id, key) => $(id).addEventListener('change', e => { F[key] = e.target.value; reload(); });
  bind('#fq', 'q'); bind('#fscope', 'scope'); bind('#fauthor', 'author'); bind('#fkind', 'kind'); bind('#fseen', 'seen');
  bind('#ffrom', 'from'); bind('#fto', 'to'); bind('#forder', 'order'); bind('#fmode', 'mode');
  const tagInput = (sel, key) => $(sel).addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const t = S.tags.find(x => x.name.toLowerCase() === e.target.value.trim().replace(/^#/, '').toLowerCase());
    if (!t) return toast('标签库里没有这个标签');
    if (!F[key].includes(t.id)) F[key].push(t.id); viewFeed();
  });
  tagInput('#ftagin', 'tags'); tagInput('#fextagin', 'exTags');
  $('#freset').onclick = () => { F = F0(); viewFeed(); };
  reload();
}

// ----- 首页侧栏：待办 + 我设置的提醒 -----
function drawSide() {
  const el = $('#side'); if (!el) return;
  const open = S.todos.filter(t => !t.done), done = S.todos.filter(t => t.done);
  const mineRem = S.reminders.filter(r => r.creator_id === S.me.id);
  el.innerHTML = `<button class="side-toggle" onclick="this.parentNode.classList.toggle('open')">☑ 待办 ${open.length} · ⏰ 提醒 ${mineRem.length}<span></span></button>
    <h3>☑ 待办 <small>${open.length}</small></h3>
    ${open.map(t => `<div class="todo"><input type="checkbox" data-act="todone" data-id="${t.id}"><div class="grow">${t.post_id ? `<a href="#/post/${t.post_id}">${esc(t.text || '查看内容')}</a>` : esc(t.text)}</div>
      <a href="javascript:void 0" class="muted" data-act="tododel" data-id="${t.id}" title="删除">×</a></div>`).join('') || '<small>没有待办。点帖子上的 ☑ 可以加进来。</small>'}
    <input type="text" id="todonew" placeholder="＋ 添加待办，回车" style="margin-top:8px">
    ${done.length ? `<small><a href="javascript:void 0" data-act="todoclear">清除已完成（${done.length}）</a></small>` : ''}
    <h3 style="margin-top:16px">⏰ 我设置的提醒</h3>
    ${mineRem.map(r => `<div class="todo"><div class="grow"><b>${fmtTime(r.remind_at)}</b> → ${r.target_id === S.me.id ? '自己' : esc(nameOf(r.target_id))}<br>
      ${r.post_id ? `<a href="#/post/${r.post_id}">${esc(r.note || '查看内容')}</a>` : esc(r.note)}</div>
      <a href="javascript:void 0" class="muted" data-act="rmrem" data-id="${r.id}" title="取消">×</a></div>`).join('') || '<small>没有待生效的提醒</small>'}
    <p style="margin:8px 0 0"><button class="btn sm" data-act="remind" data-id="">＋ 新提醒</button></p>`;
  $('#todonew').addEventListener('keydown', async e => {
    if (e.key !== 'Enter' || !e.target.value.trim()) return;
    const { error } = await sb.from('todos').insert({ text: e.target.value.trim() }); if (error) return fail(error);
    await reloadTodos(); drawSide();
  });
}

// ================= 帖子详情 + 评论 =================
let replyTo = null;
async function viewPost(id) {
  const p = await fetchPost(id);
  if (!p) { $('#view').innerHTML = '<div class="card">这条内容不存在，或者你没有查看权限。</div>'; return; }
  replyTo = null;
  if (S.prefs.auto_seen && !S.seen.has(id) && p.author_id !== S.me.id && !(p.warning && !S.revealed.has(id))) await markSeen(id, true);
  $('#view').innerHTML = `<p><a href="javascript:history.back()">← 返回</a></p>${postCard(p, { detail: true })}
    <div id="seenwho"></div><div class="card" id="cmts"></div>`;
  loadSeenWho(id);
  await loadComments(id);
}
async function loadSeenWho(pid) {
  const { data } = await sb.from('post_seen').select('user_id,seen_at').eq('post_id', pid).neq('user_id', S.me.id);
  if (!data?.length) return;
  $('#seenwho').innerHTML = `<div class="seen-list">👁 看过：${data.map(x => `<a href="#/u/${encodeURIComponent(S.pById.get(x.user_id)?.username || '')}" title="${esc(nameOf(x.user_id))} · ${timeAgo(x.seen_at)}">${avatarHtml(S.pById.get(x.user_id), 22)}</a>`).join('')}
    <small>（只显示选择公开给你的人）</small></div>`;
}
async function loadComments(pid) {
  const { data, error } = await sb.from('comments').select('*').eq('post_id', pid).order('created_at');
  if (error) return fail(error);
  const post = await fetchPost(pid);
  const top = data.filter(c => !c.parent_id), byId = new Map(data.map(c => [c.id, c]));
  const rootOf = c => { let x = c; while (x.parent_id && byId.has(x.parent_id)) x = byId.get(x.parent_id); return x.id; };
  const kids = new Map(); data.filter(c => c.parent_id).forEach(c => { const r = rootOf(c); (kids.get(r) || kids.set(r, []).get(r)).push(c); });
  const one = c => {
    if (S.mutes.user.has(c.author_id) && !S.revealed.has(c.id)) return `<div class="cmt ph">🙈 ${MUTE_TXT.user} · <a href="javascript:void 0" data-act="revealc" data-id="${c.id}">显示</a></div>`;
    const a = S.pById.get(c.author_id), par = c.parent_id && byId.get(c.parent_id);
    const canDel = c.author_id === S.me.id || post?.author_id === S.me.id || S.scope.has(c.author_id);
    return `<div class="cmt" data-cid="${c.id}">${avatarHtml(a, 32)}<div class="grow">
      <b>${esc(nameOf(c.author_id))}</b> ${roleBadges(c.author_id)} <small>${timeAgo(c.created_at)}</small>
      <div class="post-body">${par && par.parent_id ? `<span class="muted">回复 ${esc(nameOf(par.author_id))}：</span>` : ''}${renderBody(c.body, usernames())}</div>
      <small><a href="javascript:void 0" data-act="reply" data-id="${c.id}">回复</a>
      ${canDel ? ` · <a href="javascript:void 0" data-act="delcmt" data-id="${c.id}">删除</a>` : ''}</small></div></div>`;
  };
  $('#cmts').innerHTML = `<h3>评论 ${data.length}</h3>
    ${top.map(c => one(c) + (kids.get(c.id) ? `<div class="cmt-sub">${kids.get(c.id).map(one).join('')}</div>` : '')).join('') || '<p class="muted">还没有评论</p>'}
    <div style="margin-top:12px"><div id="replying" class="muted hide"></div>
    <div id="cbodyw"></div>
    <p><button class="btn primary" id="csend">发送</button></p></div>`;
  const ed = createEditor($('#cbodyw'), { id: 'cbody', compact: true, usernames: usernames(), placeholder: '写评论…（可以 @用户名 提醒对方）' });
  $('#csend').onclick = async () => {
    const body = ed.getValue(); if (!body) return;
    $('#csend').disabled = true;
    const { error } = await sb.from('comments').insert({ post_id: pid, body, parent_id: replyTo });
    if (error) { $('#csend').disabled = false; return fail(error, '发送失败'); }
    replyTo = null; await loadComments(pid); replaceCard(pid);
  };
  window.__cmap = byId;
  if (replyTo) setReply(replyTo);
}
function setReply(id) {
  replyTo = id; const c = window.__cmap?.get(id), r = $('#replying'); if (!r || !c) return;
  r.classList.remove('hide'); r.innerHTML = `回复 ${esc(nameOf(c.author_id))} <a href="javascript:void 0" data-act="unreply">取消</a>`;
  $('#cbody').focus();
}

// ================= 选人 / 选组 小组件 =================
const pickUsers = (name, sel = []) => {
  const others = S.profiles.filter(p => p.id !== S.me.id);
  return `<div class="pick">${others.map(p => `<label><input type="checkbox" name="${name}" value="${p.id}" ${sel.includes(p.id) ? 'checked' : ''}> ${esc(p.display_name || p.username)} <small>@${esc(p.username)}</small></label>`).join('') || '<small>还没有别人</small>'}</div>`;
};
const pickGroups = (name, sel = []) => {
  const mine = S.groups.filter(g => g.owner_id === S.me.id);
  return `<div class="pick">${mine.map(g => `<label><input type="checkbox" name="${name}" value="${g.id}" ${sel.includes(g.id) ? 'checked' : ''}> <span class="chip role" style="background:${esc(g.color)}">${esc(g.name)}</span></label>`).join('') || '<small>你还没有创建身份组（在「好友」页创建）</small>'}</div>`;
};
const checked = (root, n) => $$(`input[name=${n}]:checked`, root).map(x => x.value);

// ================= 发布 / 编辑 =================
function openComposer(post) {
  const editing = !!post, pf = S.prefs;
  const st = { kind: post?.kind || 'short', color: post?.color || NOTE_COLORS[0],
    tags: (post?.post_tags || []).map(x => S.tById.get(x.tag_id)?.name).filter(Boolean) };
  const vis0 = post?.visibility || pf.def_vis || 'public';
  const au0 = post ? post.audience_users : pf.def_users, ag0 = post ? post.audience_groups : pf.def_groups;
  const m = modal(`
    <h3>${editing ? '编辑内容' : '发布'}</h3>
    <div class="seg" id="ckind">${Object.entries(KIND).map(([v, l]) => `<label><input type="radio" name="k" value="${v}" ${st.kind === v ? 'checked' : ''}>${l}</label>`).join('')}</div>
    <div id="ctitlew"><label class="f">标题</label><input type="text" id="ctitle" maxlength="100" value="${esc(post?.title || '')}"></div>
    <label class="f">内容 <small>（选中文字后点工具栏改样式；直接贴 B站/Steam/YouTube/图片链接会自动出预览；@用户名 会通知对方）</small></label>
    <div id="cbody2w"></div>
    <div id="ccolorw"><label class="f">便利贴颜色</label><div class="swatches">${NOTE_COLORS.map(c => `<span class="sw ${c === st.color ? 'on' : ''}" data-c="${c}" style="background:${c}"></span>`).join('')}</div></div>
    <label class="f">图片和文件（最多 ${MAX_FILES} 个，单个不超过 ${sizeText(MAX_SIZE)}；也可以拖进来或直接粘贴截图）</label>
    <small>想让图片/文件出现在正文中间：把光标放到那个位置，点文件旁的“插入正文”（会插入一行 #配图1）。没插入的显示在末尾。</small>
    <div id="cfiles"></div>
    <div class="row"><label class="btn sm">＋ 添加图片/文件<input type="file" id="cfilein" multiple hidden></label>
      <label><input type="checkbox" id="corig"> 图片保留原图（默认压缩，并去掉拍摄地点等信息）</label></div>
    <details ${post?.html ? 'open' : ''}><summary>🎨 自定义 HTML / CSS（可选）</summary>
      <small>样式只在这一条内容里生效。可以写 &lt;style&gt;；脚本（JavaScript）和表单不会运行。<br>用 <code>{{标题}}</code> <code>{{正文}}</code> <code>{{配图1}}</code> 把帖子内容放进你的版式里（放进去的部分不会在上面重复显示）；不写占位符则代码显示在正文下方。</small>
      <textarea id="chtml" class="code-input" spellcheck="false" maxlength="100000" placeholder="<style>\n  .card { padding: 12px; border: 2px dashed tomato; }\n</style>\n<div class=&quot;card&quot;>你好</div>">${esc(post?.html || '')}</textarea>
      <small>预览：</small><div id="chtmlprev"></div></details>
    <label class="f">标签（回车添加；没有的标签会自动新建，同义标签会自动归到主标签）</label>
    <div class="chips" id="ctags"></div>
    <input type="text" id="ctagin" list="taglist" placeholder="例如：星露谷物语" style="margin-top:6px">
    <label class="f">谁能看</label>
    <select id="cvis">${Object.entries(VIS).map(([v, l]) => `<option value="${v}" ${vis0 === v ? 'selected' : ''}>${l}${v === 'friends' ? '（你标记为“好友”的人）' : ''}</option>`).join('')}</select>
    <div id="ccustom" class="hide"><label class="f">指定的人</label>${pickUsers('au', au0)}<label class="f">指定的身份组</label>${pickGroups('ag', ag0)}</div>
    <label class="f">⚠ 内容提示（可选）：填写后，别人需要点击“我已了解”才会展开内容。适合放敏感话题、剧透、争议观点。</label>
    <input type="text" id="cwarn" maxlength="80" placeholder="例如：含剧透 / 涉及政治话题 / 血腥描写" value="${esc(post?.warning || '')}">
    <details><summary>🔔 额外提醒（对方必须有权限看到才会收到）</summary>
      <label class="f">提醒这些人</label>${pickUsers('nu', post?.notify_users)}<label class="f">提醒这些身份组</label>${pickGroups('ng', post?.notify_groups)}
      ${editing ? '<small>注：编辑已发布的内容不会重新发送提醒。</small>' : ''}</details>
    <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" id="ccancel">取消</button><button class="btn primary" id="csave">${editing ? '保存' : '发布'}</button></div>`);
  const ed = createEditor($('#cbody2w', m), { value: post?.body || '', usernames: usernames(), placeholder: '想说点什么…' });
  let prevTimer, preview = () => {};
  function schedulePreview() { clearTimeout(prevTimer); prevTimer = setTimeout(() => preview(), 400); }
  const oldFiles = Array.isArray(post?.files) ? post.files : [];
  let kept = [...oldFiles], added = [];
  // 第 i 个文件叫“配图几”还是“附件几”
  const labelOf = i => {
    const all = [...kept, ...added], img = isImage(all[i]);
    return [img ? '配图' : '附件', all.slice(0, i + 1).filter(f => isImage(f) === img).length];
  };
  const drawFiles = () => {
    $('#cfiles', m).innerHTML = [...kept, ...added].map((f, i) => `<div class="file-row"><span class="file-ico">${isImage(f) ? '🖼' : '📎'}</span>
      <span class="grow"><b>${labelOf(i).join('')} · ${esc(f.name)}</b><small>${sizeText(f.size)}${i >= kept.length ? ' · 待上传' : ''}</small></span>
      <button type="button" class="btn sm" data-ins="${i}">插入正文</button><button type="button" class="btn sm" data-rm="${i}">移除</button></div>`).join('');
  };
  const addFiles = list => {
    for (const f of list) {
      if (kept.length + added.length >= MAX_FILES) { toast(`最多 ${MAX_FILES} 个文件`); break; }
      if (f.size > MAX_SIZE) { toast(`「${f.name}」超过 ${sizeText(MAX_SIZE)}，传不了`, 4000); continue; }
      added.push(f);
    }
    drawFiles(); schedulePreview();
  };
  $('#cfiles', m).onmousedown = e => { if (e.target.closest('button')) e.preventDefault(); };   // 保住正文里的光标
  $('#cfiles', m).onclick = e => {
    const ins = e.target.closest('[data-ins]');
    if (ins) { ed.insertLine('#' + labelOf(+ins.dataset.ins).join('')); return schedulePreview(); }
    const b = e.target.closest('[data-rm]'); if (!b) return;
    const i = +b.dataset.rm, [kind, num] = labelOf(i);
    i < kept.length ? kept.splice(i, 1) : added.splice(i - kept.length, 1);
    const next = renumber(ed.getValue(), $('#chtml', m).value, kind, num);
    ed.setValue(next.body); $('#chtml', m).value = next.html;
    drawFiles(); schedulePreview();
  };
  $('#cfilein', m).onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  m.addEventListener('dragover', e => e.preventDefault());
  m.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });
  m.addEventListener('paste', e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } }, true);
  drawFiles();
  const localUrls = new Map();
  preview = () => {
    const v = $('#chtml', m).value;
    if (!v.trim()) { $('#chtmlprev', m).innerHTML = ''; return; }
    const files = [...kept, ...added.map(f => {
      if (!localUrls.has(f)) localUrls.set(f, URL.createObjectURL(f));
      return { name: f.name, type: f.type, url: localUrls.get(f) };
    })];
    const draft = { title: $('#ctitle', m).value, body: ed.getValue(), html: v, files };
    $('#chtmlprev', m).innerHTML = htmlFrame(layoutPost(draft, usernames()).frameCode, { full: true });
  };
  m.addEventListener('input', schedulePreview);
  $('#chtml', m).closest('details').addEventListener('toggle', () => preview());
  preview();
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
  $('#csave', m).onclick = async () => {
    addTag(tin.value); tin.value = '';
    const body = ed.getValue(), title = $('#ctitle', m).value.trim(), vis = $('#cvis', m).value;
    const html = $('#chtml', m).value.trim();
    if (!body && !title && !html && !kept.length && !added.length) return toast('写点什么吧');
    const row = { kind: st.kind, title: st.kind === 'post' ? (title || null) : null, body, color: st.kind === 'note' ? st.color : null,
      warning: $('#cwarn', m).value.trim() || null,
      visibility: vis, audience_users: vis === 'custom' ? checked(m, 'au') : [], audience_groups: vis === 'custom' ? checked(m, 'ag') : [],
      notify_users: checked(m, 'nu'), notify_groups: checked(m, 'ng') };
    if (html || post?.html) row.html = html || null;
    if (vis === 'custom' && !row.audience_users.length && !row.audience_groups.length) return toast('请至少选一个可见的人或身份组');
    $('#csave', m).disabled = true;
    const uploaded = [];
    let saved = false;
    try {
      const id = post?.id || crypto.randomUUID();          // 先定好编号，附件按编号归档
      for (const [i, f] of added.entries()) {
        $('#csave', m).textContent = `上传中 ${i + 1}/${added.length}…`;
        uploaded.push(await uploadFile(S.me.id, id, await prepare(f, $('#corig', m).checked)));
      }
      if (uploaded.length || oldFiles.length) row.files = [...kept, ...uploaded];
      if (editing) { const { error } = await sb.from('posts').update({ ...row, updated_at: new Date().toISOString() }).eq('id', id); if (error) throw error; }
      else { const { error } = await sb.from('posts').insert({ ...row, id }); if (error) throw error; }
      saved = true;
      await removeFiles(oldFiles.filter(f => !kept.includes(f)).map(f => f.path));
      const want = await resolveTags(st.tags), have = (post?.post_tags || []).map(x => x.tag_id);
      const add = want.filter(t => !have.includes(t)), del = have.filter(t => !want.includes(t));
      if (del.length) { const { error } = await sb.from('post_tags').delete().eq('post_id', id).in('tag_id', del); if (error) throw error; }
      if (add.length) { const { error } = await sb.from('post_tags').insert(add.map(tag_id => ({ post_id: id, tag_id }))); if (error) throw error; }
      m.close(); toast(editing ? '已保存' : '已发布'); route();
    } catch (e) {
      if (saved) { m.close(); route(); return fail(e, '内容已发布，但标签或附件清理没有完成'); }
      await removeFiles(uploaded.map(f => f.path));
      $('#csave', m).disabled = false; $('#csave', m).textContent = editing ? '保存' : '发布'; fail(e, '保存失败');
    }
  };
}

// ================= 看过 / 提醒 / 更多菜单 =================
async function markSeen(id, silent) {
  const row = { post_id: id, share: S.prefs.seen_share || 'none', share_users: S.prefs.seen_share === 'users' ? (S.prefs.seen_users || []) : [] };
  const { data, error } = await sb.from('post_seen').upsert({ ...row, user_id: S.me.id }, { onConflict: 'user_id,post_id' }).select().single();
  if (error) return silent ? console.warn(error) : fail(error);
  S.seen.set(id, data);
  if (S.todos.some(t => t.post_id === id && !t.done)) { await sb.from('todos').update({ done: true }).eq('post_id', id).eq('user_id', S.me.id); await reloadTodos(); }
}
function openSeenShare(pid) {
  const cur = S.seen.get(pid); if (!cur) return;
  const m = modal(`<h3>这次“看过”标记给谁看？</h3><p class="muted">别人在这条内容下会看到你的头像（你选的范围内的人才看得到）。</p>
    ${[['none', '仅自己（默认）'], ['all', '所有能看到这条内容的人'], ['friends', '我的好友'], ['users', '指定的人']].map(([v, l]) => `<label style="display:block"><input type="radio" name="sh" value="${v}" ${cur.share === v ? 'checked' : ''}> ${l}</label>`).join('')}
    <div id="shu" class="${cur.share === 'users' ? '' : 'hide'}">${pickUsers('shu', cur.share_users)}</div>
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn" id="x">取消</button><button class="btn primary" id="ok">保存</button></div>`);
  $$('input[name=sh]', m).forEach(r => r.onchange = () => $('#shu', m).classList.toggle('hide', $('input[name=sh]:checked', m).value !== 'users'));
  $('#x', m).onclick = () => m.close();
  $('#ok', m).onclick = async () => {
    const share = $('input[name=sh]:checked', m).value;
    const { data, error } = await sb.from('post_seen').update({ share, share_users: share === 'users' ? checked(m, 'shu') : [] }).eq('post_id', pid).eq('user_id', S.me.id).select().single();
    if (error) return fail(error); S.seen.set(pid, data); m.close(); toast('已更新'); replaceCard(pid);
  };
}
function openReminder(pid) {
  const others = S.profiles.filter(p => p.id !== S.me.id);
  const m = modal(`<h3>⏰ 定时提醒</h3>
    <label class="f">什么时候提醒</label><input type="datetime-local" id="rwhen">
    <div class="row" style="margin-top:6px">${[['1 小时后', 1], ['今晚 20:00', 'tonight'], ['明早 9:00', 'tomorrow'], ['3 天后', 72], ['一周后', 168]].map(([l, v]) => `<button class="btn sm" data-q="${v}">${l}</button>`).join('')}</div>
    <label class="f">提醒谁</label>
    <label style="display:block"><input type="checkbox" id="rself" checked> 我自己</label>
    ${pid ? `<details><summary>也提醒别人…</summary><div class="pick">${others.map(p => `<label><input type="checkbox" name="rt" value="${p.id}"> ${esc(p.display_name || p.username)}</label>`).join('')}</div>
      <small>对方必须有权限看这条内容。</small></details>` : ''}
    <label class="f">备注${pid ? '（可选）' : ''}</label><input type="text" id="rnote" maxlength="80" placeholder="${pid ? '例如：记得回复' : '提醒内容'}">
    ${pid ? '<p class="muted" style="font-size:.88em">到时间时，如果对方<b>已经把这条内容标记为“看过”</b>，就不会再打扰；还没看才会发通知（站内 + 你设置的 QQ/微信推送）。</p>' : ''}
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn" id="x">取消</button><button class="btn primary" id="ok">设置提醒</button></div>`);
  const setWhen = d => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); $('#rwhen', m).value = z.toISOString().slice(0, 16); };
  setWhen(new Date(Date.now() + 3600e3));
  $$('[data-q]', m).forEach(b => b.onclick = () => {
    const v = b.dataset.q, d = new Date();
    if (v === 'tonight') { d.setHours(20, 0, 0, 0); if (d < new Date()) d.setDate(d.getDate() + 1); }
    else if (v === 'tomorrow') { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
    else d.setTime(d.getTime() + (+v) * 3600e3);
    setWhen(d);
  });
  $('#x', m).onclick = () => m.close();
  $('#ok', m).onclick = async () => {
    const when = new Date($('#rwhen', m).value); if (isNaN(when) || when < new Date(Date.now() - 60000)) return toast('请选择一个未来的时间');
    const note = $('#rnote', m).value.trim(); if (!pid && !note) return toast('请写下提醒内容');
    const targets = [...($('#rself', m).checked ? [S.me.id] : []), ...checked(m, 'rt')];
    if (!targets.length) return toast('至少选一个提醒对象');
    let bad = 0;
    for (const t of targets) {
      const { error } = await sb.from('reminders').insert({ post_id: pid || null, target_id: t, remind_at: when.toISOString(), note });
      if (error) bad++;
    }
    await reloadReminders(); drawSide();
    m.close(); toast(bad ? `已设置，但有 ${bad} 人没成功（可能看不到这条内容）` : '提醒已设置');
  };
}
async function openMenu(id) {
  const p = await fetchPost(id); if (!p) return;
  const mine = p.author_id === S.me.id, canDel = mine || S.scope.has(p.author_id);
  const m = modal(`<h3>更多操作</h3><div class="menu-list">
    ${mine ? `<button class="btn" data-act="edit" data-id="${id}" data-close="1">✎ 编辑</button>
      <button class="btn" data-act="pin" data-id="${id}" data-close="1">${p.pinned ? '取消置顶' : '📌 置顶'}</button>` : ''}
    ${S.seen.has(id) ? `<button class="btn" data-act="seenshare" data-id="${id}" data-close="1">👁 设置“看过”标记的公开范围</button>` : ''}
    <button class="btn" data-act="copylink" data-id="${id}" data-close="1">🔗 复制链接</button>
    ${!mine ? `<button class="btn" data-act="mutepost" data-id="${id}" data-close="1">🙈 屏蔽这条内容</button>
      <button class="btn" data-act="muteuser" data-id="${p.author_id}" data-close="1">🚫 屏蔽 ${esc(nameOf(p.author_id))}（${S.mutes.user.has(p.author_id) ? '已屏蔽，点击取消' : '不再看到 ta 的内容'}）</button>` : ''}
    ${canDel ? `<button class="btn danger" data-act="del" data-id="${id}" data-close="1">🗑 删除${mine ? '' : '（管理员）'}</button>` : ''}
    </div><p style="text-align:right"><button class="btn" onclick="this.closest('.modal-bg').remove()">关闭</button></p>`);
  return m;
}

// ================= 用户主页 =================
async function viewProfile(username) {
  const p = S.pByName.get((username || S.me.username).toLowerCase());
  if (!p) { $('#view').innerHTML = '<div class="card">找不到这个用户</div>'; return; }
  const mine = p.id === S.me.id, rel = S.rel.get(p.id), muted = S.mutes.user.has(p.id);
  $('#view').innerHTML = `
  <div class="card"><div class="row" style="align-items:flex-start">${avatarHtml(p, 84)}
    <div class="grow"><h2 style="margin:0">${esc(p.display_name || p.username)} ${roleBadges(p.id)}</h2>
      <div class="muted">@${esc(p.username)} · 加入于 ${new Date(p.created_at).toLocaleDateString('zh-CN')}${p.invited_by && S.pById.get(p.invited_by) ? ` · 由 ${esc(nameOf(p.invited_by))} 邀请` : ''}</div>
      ${p.signature ? `<p style="margin:.5em 0">✎ ${renderInline(p.signature)}</p>` : ''}
    </div></div>
    ${p.bio ? `<div class="post-body" style="margin-top:8px">${renderBody(p.bio, usernames())}</div>` : ''}
    <div class="row" style="margin-top:10px">${mine ? '<a class="btn" href="#/settings">编辑资料</a>' : `
      <small>我对 ta 的关系：</small>
      ${[['', '无'], ['follow', '关注'], ['friend', '好友']].map(([k, l]) => `<button class="btn sm ${(rel?.kind || '') === k ? 'on' : ''}" data-act="setrel" data-id="${p.id}" data-k="${k}">${l}</button>`).join('')}
      ${rel?.note ? `<small>备注：${esc(rel.note)}</small>` : ''}
      <span class="grow"></span><button class="btn sm ${muted ? 'on' : ''}" data-act="muteuser" data-id="${p.id}">${muted ? '🚫 已屏蔽（点击取消）' : '🚫 屏蔽'}</button>`}</div></div>
  <div id="list"></div>`;
  await mountList($('#list'), (o, n) => fetchPosts({ ...F0(), author: p.id }, o, n), mine ? '你还没发过内容' : '没有你能看到的内容', () => true);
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
  const node = (t, depth = 0) => `<li>${tagChip(t, ` <small>${cnt.get(t.id) || 0}</small>`)}${S.mutes.tag.has(t.id) ? ' 🚫' : ''}
    ${(syns.get(t.id) || []).map(s => `<span class="syn">≈ ${esc(s.name)}</span>`).join(' ')}
    <a href="javascript:void 0" data-act="edittag" data-id="${t.id}" class="syn">编辑</a>
    <a href="javascript:void 0" data-act="mutetag" data-id="${t.id}" class="syn">${S.mutes.tag.has(t.id) ? '取消屏蔽' : '屏蔽'}</a>
    ${kids.get(t.id) && depth < 8 ? `<ul>${kids.get(t.id).map(k => node(k, depth + 1)).join('')}</ul>` : ''}</li>`;
  $('#view').innerHTML = `<div class="card"><div class="row"><h2 class="grow" style="margin:0">标签库</h2><button class="btn primary" data-act="edittag">＋ 新建标签</button></div>
    <p class="muted">标签由大家共同维护。<b>父子</b>：给标签设置“属于”的大类（如 星露谷物语 → 游戏），筛选大类时会包含所有子类。<b>同义</b>：把写法不同但意思一样的标签指向主标签（如 弹丸论破 ≈ 枪弹辩驳），发布时自动归并，筛选时互通。点标签名即可按它筛选；“屏蔽”后，带这个标签（及其子标签、同义标签）的内容会被折叠。</p>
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
  <div class="card"><h2>成员与好友</h2><p class="muted">下面是站里的所有成员。<b>想加好友：在那个人右边的下拉框里选“好友”</b>，立即生效，不需要对方同意。点头像或名字可以进 ta 的主页。这里设置的关系只有你自己看得到。“好友”决定了你发的“仅好友”内容谁能看；“关注”用于首页筛选。备注只有你能看到。</p>
    ${others.map(p => { const r = S.rel.get(p.id); return `<div class="member">
      <a href="#/u/${encodeURIComponent(p.username)}">${avatarHtml(p, 38)}</a>
      <div class="member-info"><a href="#/u/${encodeURIComponent(p.username)}"><b>${esc(p.display_name || p.username)}</b></a> ${roleBadges(p.id)}${S.mutes.user.has(p.id) ? ' 🚫' : ''}<br><small>${esc(p.signature || '@' + p.username)}</small></div>
      <div class="member-ctl"><input type="text" placeholder="备注" value="${esc(r?.note || '')}" data-note="${p.id}">
      <select class="inline" data-relsel="${p.id}"><option value="">无关系</option><option value="follow" ${r?.kind === 'follow' ? 'selected' : ''}>关注</option><option value="friend" ${r?.kind === 'friend' ? 'selected' : ''}>好友</option></select></div></div>`; }).join('') || '<p class="muted">还没有其他人，把网址和邀请链接发给朋友吧</p>'}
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
      ${avatarHtml(S.pById.get(n.from_id), 36)}<div class="grow">${esc(notifText(n))}
      ${n.snippet ? `<div class="muted" style="font-size:.9em">${esc(n.snippet)}</div>` : ''}</div><small>${timeAgo(n.created_at)}</small></div>`).join('') || '<div class="card muted">暂时没有通知</div>'}`;
  $$('.notif').forEach(el => el.onclick = async () => {
    await sb.from('notifications').update({ read: true }).eq('id', el.dataset.nid); refreshUnread();
    if (el.dataset.post) location.hash = '#/post/' + el.dataset.post; else el.classList.remove('unread');
  });
  $('#nall').onclick = async () => { await sb.from('notifications').update({ read: true }).eq('read', false); refreshUnread(); viewNotifications(); };
  $('#nperm').onclick = async () => { if (!('Notification' in window)) return toast('此浏览器不支持'); toast((await Notification.requestPermission()) === 'granted' ? '已开启（页面在后台时会弹窗）' : '未授权'); };
}

// ================= 头像裁剪 =================
function openCropper(file, onDone) {
  const url = URL.createObjectURL(file), img = new Image();
  img.onerror = () => { URL.revokeObjectURL(url); toast('这个文件读不出来，请换一张 PNG / JPG / WebP 图片'); };
  img.onload = () => {
    const N = 256, base = Math.max(N / img.width, N / img.height);
    const st = { z: 1, ox: 0, oy: 0, bgOn: false, bg: '#ffffff', bw: 0, bc: '#ffffff' };
    const m = modal(`<h3>调整头像</h3>
      <p class="muted" style="margin:0">拖动图片移动位置，滚轮或滑块缩放。亮的圆形区域就是最终显示的范围。</p>
      <div class="crop-wrap"><div style="position:relative;width:${N}px;height:${N}px;overflow:hidden;border-radius:12px">
        <canvas id="cropcv" width="${N}" height="${N}"></canvas>
        <div style="position:absolute;inset:0;border-radius:50%;box-shadow:0 0 0 400px rgba(0,0,0,.38);pointer-events:none"></div></div></div>
      <div class="range-row"><span>缩放</span><input type="range" id="crz" min="0.2" max="5" step="0.01" value="1"><button class="btn sm" id="crfit">完整显示</button><button class="btn sm" id="crfill">填满</button></div>
      <div class="range-row"><label><input type="checkbox" id="crbgon"> 填充背景色</label><input type="color" id="crbg" value="#ffffff"><small>不勾选 = 透明（PNG 的透明部分会保留）</small></div>
      <div class="range-row"><span>边框</span><input type="range" id="crbw" min="0" max="24" step="1" value="0"><input type="color" id="crbc" value="#ffffff"></div>
      <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn" id="crx">取消</button><button class="btn primary" id="crok">使用这个头像</button></div>`);
    const cv = $('#cropcv', m);
    const draw = (c, size) => {
      const ctx = c.getContext('2d'), k = size / N; c.width = c.height = size; ctx.clearRect(0, 0, size, size);
      if (st.bgOn) { ctx.fillStyle = st.bg; ctx.fillRect(0, 0, size, size); }
      const s = base * st.z * k, w = img.width * s, h = img.height * s;
      ctx.drawImage(img, size / 2 + st.ox * k - w / 2, size / 2 + st.oy * k - h / 2, w, h);
      if (st.bw > 0) { ctx.strokeStyle = st.bc; ctx.lineWidth = st.bw * 2 * k; ctx.strokeRect(0, 0, size, size); }
    };
    const redraw = () => draw(cv, N);
    redraw();
    let drag = null;
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy }; });
    cv.addEventListener('pointermove', e => { if (!drag) return; st.ox = drag.ox + e.clientX - drag.x; st.oy = drag.oy + e.clientY - drag.y; redraw(); });
    cv.addEventListener('pointerup', () => { drag = null; });
    const setZ = z => { st.z = Math.min(5, Math.max(.2, z)); $('#crz', m).value = st.z; redraw(); };
    cv.addEventListener('wheel', e => { e.preventDefault(); setZ(st.z * Math.exp(-e.deltaY * .0015)); }, { passive: false });
    $('#crz', m).oninput = e => setZ(+e.target.value);
    $('#crfill', m).onclick = () => { st.ox = st.oy = 0; setZ(1); };
    $('#crfit', m).onclick = () => { st.ox = st.oy = 0; setZ(Math.min(N / img.width, N / img.height) / base); };
    $('#crbgon', m).onchange = e => { st.bgOn = e.target.checked; redraw(); };
    $('#crbg', m).oninput = e => { st.bg = e.target.value; st.bgOn = true; $('#crbgon', m).checked = true; redraw(); };
    $('#crbw', m).oninput = e => { st.bw = +e.target.value; redraw(); };
    $('#crbc', m).oninput = e => { st.bc = e.target.value; redraw(); };
    $('#crx', m).onclick = () => { URL.revokeObjectURL(url); m.close(); };
    $('#crok', m).onclick = () => {
      const out = document.createElement('canvas'); draw(out, 160);
      onDone(out.toDataURL('image/webp', .92)); URL.revokeObjectURL(url); m.close();
    };
  };
  img.src = url;
}

// ================= 设置 =================
async function viewSettings() {
  await loadPeople(); const me = S.me;
  let av = { style: 'thumbs', seed: me.username, bg: '', ...(me.avatar || {}) };
  let th = { name: 'cream', accent: '', ...(me.theme || {}) };
  let { data: ps } = await sb.from('private_settings').select('push_kind,push_url,push_types').eq('user_id', me.id).maybeSingle();
  const types = ps?.push_types || ['mention', 'remind', 'comment', 'reply'];
  const pf = S.prefs;
  const mutedList = [
    ...[...S.mutes.user].map(id => ['user', id, `用户：${esc(nameOf(id))}`]),
    ...[...S.mutes.tag].map(id => ['tag', id, `标签：#${esc(S.tById.get(id)?.name || '（已删除）')}`]),
    ...[...S.mutes.post].map(id => ['post', id, `内容：<a href="#/post/${id}">查看</a>`]),
  ];
  $('#view').innerHTML = `
  <div class="card"><h3>个人资料</h3>
    <label class="f">昵称</label><input type="text" id="sdn" maxlength="30" value="${esc(me.display_name || '')}">
    <label class="f">个性签名</label><input type="text" id="ssig" maxlength="80" value="${esc(me.signature || '')}">
    <label class="f">自我介绍</label><div id="sbiow"></div>
    <p><button class="btn primary" id="ssaveprof">保存资料</button></p></div>

  <div class="card"><h3>头像</h3><div class="row" style="align-items:flex-start"><div id="avprev"></div><div class="grow">
    <label class="f">风格（来自 DiceBear 开源库，全部是手工设计的矢量素材）</label><div class="av-styles" id="avstyles"></div>
    <div class="row" style="margin-top:8px"><div class="grow"><label class="f">种子（同样的文字永远生成同一个头像，随便写）</label><input type="text" id="avseed"></div>
      <button class="btn" id="avrand">🎲 随机</button></div>
    <div class="row" style="margin-top:8px"><label>背景色 <input type="color" id="avbg"></label><label><input type="checkbox" id="avbgn"> 透明/默认</label><label><input type="checkbox" id="avflip"> 左右翻转</label></div>
    <div class="row" style="margin-top:8px"><label class="btn">上传自己的图片并调整…<input type="file" id="avfile" accept="image/*" hidden></label><small>上传后可以缩放、移动、设背景色和边框</small></div>
  </div></div><p><button class="btn primary" id="savatar">保存头像</button></p></div>

  <div class="card"><h3>外观</h3><div class="chips">${THEMES.map(([v, l]) => `<button class="btn sm ${th.name === v ? 'on' : ''}" data-theme="${v}">${l}</button>`).join('')}</div>
    <div class="row" style="margin-top:10px"><label>强调色 <input type="color" id="thacc" value="${th.accent || '#e0884f'}"></label><button class="btn sm" id="thaccreset">恢复主题默认色</button></div>
    <small>主题会跟着你的账号走，换设备登录也一样。</small></div>

  <div class="card"><h3>发布与阅读偏好</h3>
    <label class="f">我发的内容，默认谁能看</label>
    <select id="pdvis">${Object.entries(VIS).map(([v, l]) => `<option value="${v}" ${pf.def_vis === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <div id="pdcustom" class="${pf.def_vis === 'custom' ? '' : 'hide'}"><label class="f">默认指定的人</label>${pickUsers('pdu', pf.def_users)}<label class="f">默认指定的身份组</label>${pickGroups('pdg', pf.def_groups)}</div>
    <small>每次发布时仍然可以单独修改。</small>
    <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
    <label><input type="checkbox" id="pauto" ${pf.auto_seen ? 'checked' : ''}> 打开一条内容的详情页时，自动标记为“看过”</label>
    <label class="f">“看过”标记默认公开给</label>
    <select id="pshare">${[['none', '仅自己'], ['all', '所有能看到这条内容的人'], ['friends', '我的好友'], ['users', '指定的人']].map(([v, l]) => `<option value="${v}" ${pf.seen_share === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <div id="pshu" class="${pf.seen_share === 'users' ? '' : 'hide'}">${pickUsers('psu', pf.seen_users)}</div>
    <small>“看过”公开后，别人能在那条内容下看到你的头像；每次标记后也可以在 ⋯ 菜单里单独改。你也会用“看过”来避免被重复提醒。</small>
    <p><button class="btn primary" id="psaveprefs">保存偏好</button></p></div>

  <div class="card"><h3>屏蔽管理</h3>
    <p class="muted">被屏蔽的用户的内容和评论不会出现在你的页面里，他们的 @ 和评论也不会通知你。被屏蔽的内容/标签会折叠，需要时可以手动展开。对方不会知道你屏蔽了 ta。</p>
    ${mutedList.map(([k, id, txt]) => `<div class="row" style="padding:4px 0;border-top:1px solid var(--line)"><span class="grow">${txt}</span><button class="btn sm" data-unmute="${k}:${id}">取消屏蔽</button></div>`).join('') || '<small>你还没有屏蔽任何东西。可以在内容右下角的 ⋯ 菜单、用户主页或标签页里屏蔽。</small>'}</div>

  <div class="card"><h3>外部推送（被 @ / 被提醒时通知到 QQ、微信、手机）</h3>
    <p class="muted">网站本身没法直接给 QQ / 微信发消息，要借助一个“推送服务”。选一个你用得顺手的，照着下面的步骤做就行，不需要懂代码。</p>
    <label class="f">选择推送方式</label><select id="pkind">${PUSH_KINDS.map(([v, l]) => `<option value="${v}" ${(ps?.push_kind || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <div id="pguide"></div>
    <div id="pextra" class="hide"><label class="f">哪些事件要推送</label><div class="row">${[['mention', '被 @'], ['remind', '被提醒'], ['comment', '有人评论'], ['reply', '有人回复'], ['like', '有人点赞']].map(([k, l]) => `<label><input type="checkbox" name="pt" value="${k}" ${types.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
      <small>定时提醒到时间了，一定会推送。</small></div></div>

  <div class="card"><h3>邀请朋友</h3>
    <p class="muted">生成一个邀请链接发给朋友，对方点开就能注册。每个人都可以生成自己的邀请链接，朋友的朋友也可以继续邀请。</p>
    <div class="row"><label>最多可用 <select id="imax" class="inline"><option value="1">1 次</option><option value="5">5 次</option><option value="20" selected>20 次</option><option value="1000">不限</option></select></label>
      <button class="btn primary" id="inew">生成邀请链接</button></div><div id="ilist" style="margin-top:10px"></div></div>

  <div class="card"><h3>账号</h3><div class="row"><input type="password" id="npw" placeholder="新密码（至少 6 位）" class="grow"><button class="btn" id="pwsave">修改密码</button></div>
    <p><button class="btn danger" id="logout">退出登录</button></p></div>`;

  // --- 资料
  const bio = createEditor($('#sbiow'), { value: me.bio || '', usernames: usernames(), placeholder: '介绍一下自己…' });
  $('#ssaveprof').onclick = async () => {
    const { error } = await sb.from('profiles').update({ display_name: $('#sdn').value.trim() || me.username, signature: $('#ssig').value.trim(), bio: bio.getValue() }).eq('id', me.id);
    if (error) return fail(error); await loadPeople(); toast('已保存');
  };
  // --- 头像
  const drawAv = () => {
    $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96);
    $('#avstyles').innerHTML = AVATAR_STYLES.map(([s, l]) => `<button data-s="${s}" class="${av.type !== 'img' && av.style === s ? 'on' : ''}"><img src="${esc(avatarUrl({ ...av, type: 'dicebear', style: s }))}" width="44" height="44" loading="lazy"><br>${l}</button>`).join('');
    $('#avseed').value = av.seed || ''; $('#avbg').value = av.bg || '#ffffff'; $('#avbgn').checked = !av.bg; $('#avflip').checked = !!av.flip;
  };
  drawAv();
  $('#avstyles').onclick = e => { const b = e.target.closest('button'); if (b) { av = { ...av, type: 'dicebear', style: b.dataset.s }; delete av.data; drawAv(); } };
  $('#avseed').oninput = e => { av = { ...av, type: 'dicebear', seed: e.target.value }; delete av.data; $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96); };
  $('#avseed').onchange = drawAv;
  $('#avrand').onclick = () => { av = { ...av, type: 'dicebear', seed: Math.random().toString(36).slice(2, 9) }; delete av.data; drawAv(); };
  $('#avbg').oninput = e => { av = { ...av, type: 'dicebear', bg: e.target.value }; delete av.data; $('#avbgn').checked = false; $('#avprev').innerHTML = avatarHtml({ ...me, avatar: av }, 96); };
  $('#avbg').onchange = drawAv;
  $('#avbgn').onchange = e => { av = { ...av, type: 'dicebear', bg: e.target.checked ? '' : $('#avbg').value }; delete av.data; drawAv(); };
  $('#avflip').onchange = e => { av = { ...av, type: 'dicebear', flip: e.target.checked }; delete av.data; drawAv(); };
  $('#avfile').onchange = e => {
    const f = e.target.files[0]; e.target.value = '';       // 清空，这样再选同一个文件也会触发
    if (f) openCropper(f, data => { av = { type: 'img', data }; drawAv(); toast('效果满意的话，记得点“保存头像”'); });
  };
  $('#savatar').onclick = async () => {
    const { error } = await sb.from('profiles').update({ avatar: av }).eq('id', me.id);
    if (error) return fail(error, '保存失败'); await loadPeople(); toast('头像已保存');
  };
  // --- 主题
  const saveTheme = async () => {
    applyTheme(th); localStorage.setItem('bbs_theme', JSON.stringify(th));
    await sb.from('profiles').update({ theme: th }).eq('id', me.id); S.me.theme = th;
  };
  $$('[data-theme]').forEach(b => b.onclick = async () => { th.name = b.dataset.theme; await saveTheme(); $$('[data-theme]').forEach(x => x.classList.toggle('on', x === b)); });
  $('#thacc').onchange = async e => { th.accent = e.target.value; await saveTheme(); };
  $('#thaccreset').onclick = async () => { th.accent = ''; await saveTheme(); };
  // --- 偏好
  $('#pdvis').onchange = e => $('#pdcustom').classList.toggle('hide', e.target.value !== 'custom');
  $('#pshare').onchange = e => $('#pshu').classList.toggle('hide', e.target.value !== 'users');
  $('#psaveprefs').onclick = async () => {
    const prefs = { ...S.prefs, def_vis: $('#pdvis').value, def_users: checked(document, 'pdu'), def_groups: checked(document, 'pdg'),
      auto_seen: $('#pauto').checked, seen_share: $('#pshare').value, seen_users: checked(document, 'psu') };
    const { error } = await sb.from('private_settings').upsert({ user_id: me.id, prefs }); if (error) return fail(error);
    S.prefs = prefs; toast('偏好已保存');
  };
  // --- 屏蔽
  $$('[data-unmute]').forEach(b => b.onclick = () => { const [k, id] = b.dataset.unmute.split(':'); setMute(k, id, false); });
  // --- 推送（分步引导）
  const kindSel = $('#pkind');
  const drawGuide = () => {
    const k = kindSel.value, g = GUIDES[k], box = $('#pguide');
    $('#pextra').classList.toggle('hide', !k);
    if (!g) { box.innerHTML = '<p class="muted">不启用外部推送。你仍然可以在网站里看到通知，页面开着时会弹窗提示。</p>'; return; }
    const saved = ps?.push_kind === k && ps?.push_url ? g.extract(ps.push_url) : '';
    box.innerHTML = `<div class="guide-box"><p style="margin:0">${g.intro}</p>
      <ol class="steps">${g.steps.map(s => `<li>${s}</li>`).join('')}</ol>
      <label class="f">${g.label}</label>
      <div class="row"><input type="text" id="pkey" class="grow" placeholder="${esc(g.placeholder)}" value="${esc(saved)}">${g.dice ? '<button class="btn" id="pdice">🎲 生成主题名</button>' : ''}</div>
      <div class="url-preview" id="purlprev"></div>
      <p class="row"><button class="btn primary" id="psave">保存并发送测试</button></p></div>`;
    const upd = () => { const v = $('#pkey').value.trim(); $('#purlprev').textContent = v ? '将使用的完整地址：' + g.build(v).replace(/(\/send\/|\.day\.app\/|ftqq\.com\/)([^/.]{4})[^/.]*/, '$1$2…') : ''; };
    $('#pkey').oninput = upd; upd();
    $('#pdice')?.addEventListener('click', () => { $('#pkey').value = randomTopic(); upd(); });
    $('#psave').onclick = async () => {
      const v = $('#pkey').value.trim(); if (!v) return toast('请先填写' + g.label);
      const url = g.build(v); if (!/^https:\/\//.test(url)) return toast('地址必须以 https:// 开头');
      const { error } = await sb.from('private_settings').upsert({ user_id: me.id, push_kind: k, push_url: url, push_types: [...checked(document, 'pt'), 'timer'] });
      if (error) return fail(error);
      ps = { push_kind: k, push_url: url, push_types: [] };
      const r = await sb.rpc('send_test_push'); r.error ? fail(r.error, '已保存，但测试发送失败') : toast('已保存，测试消息已发出，几秒后看看手机/QQ 有没有收到');
    };
  };
  kindSel.onchange = async () => {
    if (!kindSel.value) await sb.from('private_settings').upsert({ user_id: me.id, push_kind: null, push_url: null });
    drawGuide();
  };
  drawGuide();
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
  // --- 账号
  $('#pwsave').onclick = async () => { const { error } = await sb.auth.updateUser({ password: $('#npw').value }); error ? fail(error) : (toast('密码已修改'), $('#npw').value = ''); };
  $('#logout').onclick = async () => { clearInterval(S.timer); await sb.auth.signOut(); location.hash = ''; S.me = null; showAuth(); };
}

// ================= 管理员入口 =================
let adminTab = 'members';
const LOG_TXT = { view_post: '查看了内容', delete_post: '删除了内容', delete_comment: '删除了评论', remove_user: '移除了成员', reset_password: '重置了密码', set_role: '修改了身份' };
async function viewAdmin() {
  if (!isAdmin()) { $('#view').innerHTML = '<div class="card">你没有管理员权限。</div>'; return; }
  const tabs = [['members', '成员'], ['content', '内容'], ['log', '操作日志'], ...(isOwner() ? [['site', '站点']] : [])];
  $('#view').innerHTML = `<div class="card"><h2 style="margin-top:0">🛡 管理入口 <span class="chip role role-${S.me.role}">${ROLE_TXT[S.me.role]}</span></h2>
    <p class="muted" style="margin:0">${isOwner()
      ? '你是站长，可以管理所有成员，并任命副管理。平时你和普通成员一样，看不到别人没开放给你的内容；只有在这里“查看”时才能看到，并且<b>每一次查看和删除都会被记录</b>。'
      : '你是副管理，可以管理“你邀请的人，以及他们邀请的人”中的普通成员。你的权限不会高于站长，也管理不了其他副管理。每一次查看和删除都会被记录。'}</p></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="btn ${adminTab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div><div id="atab"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => { adminTab = b.dataset.tab; viewAdmin(); });
  const box = $('#atab');
  if (adminTab === 'members') {
    const rows = S.profiles.filter(p => S.scope.has(p.id));
    box.innerHTML = `<div class="card"><table class="tbl"><tr><th>成员</th><th>身份</th><th>邀请人</th><th>加入</th><th></th></tr>
      ${rows.map(p => `<tr><td>${avatarHtml(p, 28)} <a href="#/u/${encodeURIComponent(p.username)}">${esc(p.display_name || p.username)}</a> <small>@${esc(p.username)}</small></td>
        <td>${ROLE_TXT[p.role] || '成员'}</td><td>${p.invited_by ? esc(nameOf(p.invited_by)) : '—'}</td><td>${new Date(p.created_at).toLocaleDateString('zh-CN')}</td>
        <td style="text-align:right;white-space:nowrap">
          ${isOwner() ? `<button class="btn sm" data-act="setrole" data-id="${p.id}" data-r="${p.role === 'admin' ? 'user' : 'admin'}">${p.role === 'admin' ? '撤销副管理' : '设为副管理'}</button>` : ''}
          <button class="btn sm" data-act="resetpw" data-id="${p.id}">重置密码</button>
          <button class="btn sm danger" data-act="rmuser" data-id="${p.id}">移除</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">你的管辖范围内还没有成员。用“设置 → 邀请朋友”邀请的人会出现在这里。</td></tr>'}</table></div>`;
  } else if (adminTab === 'content') {
    const rows = S.profiles.filter(p => S.scope.has(p.id));
    box.innerHTML = `<div class="card"><div class="row"><select id="auser" class="inline"><option value="">所有管辖成员</option>${rows.map(p => `<option value="${p.id}">${esc(p.display_name || p.username)}</option>`).join('')}</select>
      <small>这里只列出元数据；点“查看”才会显示正文，并记入日志。</small></div><div id="aposts"></div></div>`;
    let off = 0;
    const load = async (reset) => {
      if (reset) { off = 0; $('#aposts').innerHTML = ''; }
      const { data, error } = await sb.rpc('admin_posts', { p_user: $('#auser').value || null, p_limit: 30, p_offset: off });
      if (error) return fail(error);
      if (reset) $('#aposts').innerHTML = '<table class="tbl"><tbody></tbody></table><p class="more"></p>';
      $('#aposts tbody').insertAdjacentHTML('beforeend', data.map(r => `<tr><td>${esc(nameOf(r.author_id))}</td><td>${KIND[r.kind]}</td><td>${VIS[r.visibility]}${r.visible ? '' : ' <small>（未对你开放）</small>'}</td>
        <td><small>${fmtTime(r.created_at)} · ${r.chars} 字</small></td>
        <td style="text-align:right;white-space:nowrap"><button class="btn sm" data-act="aview" data-id="${r.id}">查看</button> <button class="btn sm danger" data-act="adelpost" data-id="${r.id}" data-author="${r.author_id}">删除</button></td></tr>`).join(''));
      off += data.length;
      $('#aposts .more').innerHTML = data.length === 30 ? '<button class="btn" id="amore">加载更多</button>' : (off ? '' : '<span class="muted">没有内容</span>');
      $('#amore')?.addEventListener('click', () => load(false));
    };
    $('#auser').onchange = () => load(true); load(true);
  } else if (adminTab === 'log') {
    const { data, error } = await sb.from('admin_log').select('*').order('created_at', { ascending: false }).limit(100);
    if (error) return fail(error);
    box.innerHTML = `<div class="card">${isOwner() ? '' : '<p class="muted">这里只显示你自己的操作记录。</p>'}<table class="tbl"><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th></tr>
      ${data.map(l => `<tr><td><small>${fmtTime(l.created_at)}</small></td><td>${esc(nameOf(l.actor_id))}</td><td>${LOG_TXT[l.action] || esc(l.action)}${l.action === 'set_role' ? '：' + (l.note === 'admin' ? '副管理' : '普通成员') : ''}</td>
      <td>${l.target_user ? esc(nameOf(l.target_user)) + (S.pById.has(l.target_user) ? '' : `（${esc(l.note || '已移除')}）`) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">暂无记录</td></tr>'}</table></div>`;
  } else if (adminTab === 'site' && isOwner()) {
    const { data: mode } = await sb.rpc('registration_mode');
    box.innerHTML = `<div class="card"><label class="f">注册方式</label>
      <select id="rmode"><option value="invite">需要邀请链接（成员都能生成）</option><option value="open">完全开放（任何拿到网址的人都能注册）</option></select></div>`;
    $('#rmode').value = mode || 'invite';
    $('#rmode').onchange = async e => { const { error } = await sb.rpc('set_registration_mode', { m: e.target.value }); error ? fail(error) : toast('已更新'); };
  }
}
async function adminView(pid) {
  const { data, error } = await sb.rpc('admin_view_post', { pid }); if (error) return fail(error);
  const p = data.post, cs = data.comments || [];
  const lay = layoutPost(p, usernames());
  const m = modal(`<div class="chip" style="background:#fde8c8;color:#7a4a00">🛡 管理员查看 · 这次查看已记入日志</div>
    <h3 style="margin-top:8px">${esc(nameOf(p.author_id))} · ${KIND[p.kind]} · ${VIS[p.visibility]}</h3>
    ${p.warning ? `<p>⚠ 内容提示：${esc(p.warning)}</p>` : ''}${p.title ? `<h3>${esc(p.title)}</h3>` : ''}
    <div class="post-body">${lay.bodyHtml}</div>${p.html ? htmlFrame(lay.frameCode, { full: true }) : ''}${filesHtml(lay.rest)}
    <h3 style="margin-top:14px">评论 ${cs.length}</h3>
    ${cs.map(c => `<div class="row" style="padding:4px 0;border-top:1px solid var(--line)"><div class="grow"><b>${esc(nameOf(c.author_id))}</b> <small>${fmtTime(c.created_at)}</small><div class="post-body">${renderBody(c.body, usernames())}</div></div>
      <button class="btn sm danger" data-act="adelcmt" data-id="${c.id}">删除</button></div>`).join('') || '<small>没有评论</small>'}
    <div class="row" style="margin-top:14px"><button class="btn danger" data-act="adelpost" data-id="${p.id}" data-author="${p.author_id}">删除这条内容</button><span class="grow"></span><button class="btn" onclick="this.closest('.modal-bg').remove()">关闭</button></div>`);
  return m;
}

// ================= 全局点击事件 =================
const ACT = {
  compose: () => openComposer(),
  download: el => downloadFile(el.dataset.path, el.dataset.name),
  zoom(el) {
    if (!el.src) return;
    const m = modal(`<img class="zoomed" src="${esc(el.src)}" alt=""><div class="row" style="margin-top:10px"><span class="grow">${esc(el.dataset.name)}</span>
      <button class="btn sm" data-act="download" data-path="${esc(el.dataset.path)}" data-name="${esc(el.dataset.name)}">下载</button>
      <button class="btn sm" onclick="this.closest('.modal-bg').remove()">关闭</button></div>`);
    m.querySelector('.modal').classList.add('wide-modal');
  },
  async like(el) {
    const id = el.dataset.id, on = el.classList.contains('on');
    const { error } = on ? await sb.from('likes').delete().eq('post_id', id).eq('user_id', S.me.id) : await sb.from('likes').insert({ post_id: id });
    if (error) return fail(error); replaceCard(id);
  },
  async edit(el) { openComposer(await fetchPost(el.dataset.id)); },
  async del(el) {
    if (!confirm('确定删除？不能恢复。')) return;
    const p = await fetchPost(el.dataset.id);
    const { error } = await sb.from('posts').delete().eq('id', el.dataset.id); if (error) return fail(error);
    if (p?.files?.length) await removePostFiles(p.author_id, p.id);
    if (location.hash.startsWith('#/post/')) location.hash = '#/'; else $(`[data-pid="${el.dataset.id}"]`)?.remove();
  },
  async pin(el) {
    const p = await fetchPost(el.dataset.id);
    const { error } = await sb.from('posts').update({ pinned: !p.pinned }).eq('id', p.id); if (error) return fail(error); route();
  },
  tagfilter(el) { F = F0(); F.tags = [el.dataset.id]; location.hash === '#/' ? viewFeed() : (location.hash = '#/'); },
  untag(el) { F.tags = F.tags.filter(x => x !== el.dataset.id); viewFeed(); },
  untagex(el) { F.exTags = F.exTags.filter(x => x !== el.dataset.id); viewFeed(); },
  reply(el) { setReply(el.dataset.id); },
  unreply() { replyTo = null; $('#replying').classList.add('hide'); },
  async delcmt(el) {
    if (!confirm('删除这条评论？')) return;
    const { error } = await sb.from('comments').delete().eq('id', el.dataset.id); if (error) return fail(error);
    const pid = location.hash.split('/')[2]; await loadComments(pid); replaceCard(pid);
  },
  setrel(el) { setRel(el.dataset.id, el.dataset.k, S.rel.get(el.dataset.id)?.note); },
  edittag(el) { openTagEditor(el.dataset.id); },
  mutetag(el) { setMute('tag', el.dataset.id, !S.mutes.tag.has(el.dataset.id)); },
  async rmmember(el) {
    const { error } = await sb.from('group_members').delete().eq('group_id', el.dataset.g).eq('user_id', el.dataset.u);
    if (error) return fail(error); await loadPeople(); viewPeople();
  },
  async delgroup(el) {
    if (!confirm('删除这个身份组？（已经设为“指定身份组可见”的内容将不再对这个组开放）')) return;
    const { error } = await sb.from('groups').delete().eq('id', el.dataset.id); if (error) return fail(error); await loadPeople(); viewPeople();
  },
  // --- 屏蔽 / 内容提示
  reveal(el) { S.revealed.add(el.dataset.id); replaceCard(el.dataset.id); },
  revealc(el) { S.revealed.add(el.dataset.id); loadComments(location.hash.split('/')[2]); },
  mutepost(el) { setMute('post', el.dataset.id, true); },
  muteuser(el) { setMute('user', el.dataset.id, !S.mutes.user.has(el.dataset.id)); },
  // --- 收藏 / 待办 / 看过 / 提醒
  async bm(el) {
    const id = el.dataset.id, on = S.bm.has(id);
    const { error } = on ? await sb.from('bookmarks').delete().eq('post_id', id) : await sb.from('bookmarks').insert({ post_id: id });
    if (error) return fail(error); on ? S.bm.delete(id) : S.bm.add(id); replaceCard(id); toast(on ? '已取消收藏' : '已收藏（首页筛选 → 我的收藏）');
  },
  async todo(el) {
    const id = el.dataset.id, ex = S.todos.find(t => t.post_id === id && !t.done);
    if (ex) await sb.from('todos').delete().eq('id', ex.id);
    else { const p = await fetchPost(id); const { error } = await sb.from('todos').insert({ post_id: id, text: snippetOf(p) }); if (error) return fail(error); }
    await reloadTodos(); replaceCard(id); drawSide(); toast(ex ? '已移出待办' : '已加入待办（首页右侧）');
  },
  async seen(el) {
    const id = el.dataset.id;
    if (S.seen.has(id)) { await sb.from('post_seen').delete().eq('post_id', id).eq('user_id', S.me.id); S.seen.delete(id); }
    else await markSeen(id);
    replaceCard(id); drawSide();
  },
  seenshare(el) { openSeenShare(el.dataset.id); },
  remind(el) { openReminder(el.dataset.id || null); },
  async menu(el) { await openMenu(el.dataset.id); },
  copylink(el) { navigator.clipboard.writeText(`${location.origin}${location.pathname}#/post/${el.dataset.id}`).then(() => toast('链接已复制'), () => toast('复制失败')); },
  async todone(el) { await sb.from('todos').update({ done: true }).eq('id', el.dataset.id); await reloadTodos(); drawSide(); },
  async tododel(el) { await sb.from('todos').delete().eq('id', el.dataset.id); await reloadTodos(); drawSide(); },
  async todoclear() { await sb.from('todos').delete().eq('done', true); await reloadTodos(); drawSide(); },
  async rmrem(el) { await sb.from('reminders').delete().eq('id', el.dataset.id); await reloadReminders(); drawSide(); },
  // --- 管理员
  async setrole(el) {
    if (!confirm(el.dataset.r === 'admin' ? '把 ta 设为副管理？ta 将能管理 ta 邀请的人。' : '撤销 ta 的副管理身份？')) return;
    const { error } = await sb.rpc('admin_set_role', { uid: el.dataset.id, r: el.dataset.r }); if (error) return fail(error);
    await loadPeople(); await loadPersonal(); viewAdmin();
  },
  async resetpw(el) {
    const pw = prompt(`给 ${nameOf(el.dataset.id)} 设一个新密码（至少 6 位），然后把它私下告诉 ta：`); if (!pw) return;
    const { error } = await sb.rpc('admin_reset_password', { uid: el.dataset.id, pw }); error ? fail(error) : toast('密码已重置');
  },
  async rmuser(el) {
    if (!confirm(`确定移除 ${nameOf(el.dataset.id)}？ta 的所有内容都会被删除，不能恢复。`)) return;
    const { error } = await sb.rpc('admin_remove_user', { uid: el.dataset.id }); if (error) return fail(error);
    await removeUserFiles(el.dataset.id);
    await loadPeople(); await loadPersonal(); viewAdmin();
  },
  aview(el) { return adminView(el.dataset.id); },
  async adelpost(el) {
    if (!confirm('确定删除这条内容？不能恢复。')) return;
    const { error } = await sb.rpc('admin_delete_post', { pid: el.dataset.id }); if (error) return fail(error);
    await removePostFiles(el.dataset.author, el.dataset.id);
    $$('.modal-bg').forEach(x => x.remove()); toast('已删除'); viewAdmin();
  },
  async adelcmt(el) {
    if (!confirm('删除这条评论？')) return;
    const { error } = await sb.rpc('admin_delete_comment', { cid: el.dataset.id }); if (error) return fail(error);
    el.closest('.row').remove(); toast('已删除');
  },
};
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el || !ACT[el.dataset.act]) return;
  e.preventDefault();
  if (el.dataset.close) el.closest('.modal-bg')?.remove();
  try { await ACT[el.dataset.act](el); } catch (err) { fail(err); }
});

// 黑块遮挡：点击显示，再点一次盖回去（里面的链接要显示后才能点）
function toggleSpoiler(e) {
  const sp = e.target.closest?.('.spoiler'); if (!sp) return;
  if (sp.classList.contains('open') && e.target.closest('a')) return;
  e.preventDefault();
  sp.classList.toggle('open');
}
document.addEventListener('click', toggleSpoiler);
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList?.contains('spoiler')) toggleSpoiler(e); });

// 自定义 HTML 的隔离框加载完后调整高度（load 不冒泡，用捕获阶段）
document.addEventListener('load', e => { if (e.target.classList?.contains('custom-html')) { fitFrame(e.target); hydrate(e.target.contentDocument); } }, true);

// ================= go =================
sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') { clearInterval(S.timer); S.me = null; showAuth(); } });
start();
