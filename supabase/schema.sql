-- =====================================================================
-- 小圈子留言板 · 数据库结构
-- 用法：Supabase 控制台 → SQL Editor → 新建查询 → 整段粘贴 → Run
-- 可重复执行的部分已用 if not exists / or replace 处理；
-- 若要全部推倒重来，先 drop schema public cascade; create schema public; 再重新执行（会清空数据！）
-- =====================================================================

create extension if not exists pg_net;      -- 用于向 QQ/微信等推送服务发请求
create extension if not exists pgcrypto;

-- ---------- 站点设置（普通用户完全读不到，只有触发器能读） ----------
create table if not exists app_settings (
  key   text primary key,
  value text not null
);
alter table app_settings enable row level security;   -- 不加任何 policy = 无人可访问

insert into app_settings(key, value) values
  ('registration', 'invite'),   -- invite = 需要成员发的邀请码；open = 任何拿到网址的人都能注册
  ('site_url',    'https://你的用户名.github.io/仓库名/')
on conflict (key) do nothing;

-- ---------- 用户资料 ----------
create table if not exists profiles (
  id           uuid primary key references auth.users on delete cascade,
  username     text not null check (username !~ '[\s@]' and char_length(username) between 1 and 20),
  display_name text,
  signature    text default '',
  bio          text default '',
  avatar       jsonb default '{}'::jsonb,
  theme        jsonb default '{}'::jsonb,
  is_admin     boolean default false,
  created_at   timestamptz default now()
);
create unique index if not exists profiles_username_key on profiles (lower(username));

alter table profiles add column if not exists invited_by uuid references profiles on delete set null;

-- 成员自己生成的邀请码
create table if not exists invites (
  code       text primary key default substr(md5(random()::text || clock_timestamp()::text), 1, 10),
  created_by uuid not null references profiles on delete cascade default auth.uid(),
  max_uses   int  not null default 10,
  uses       int  not null default 0,
  disabled   boolean not null default false,
  created_at timestamptz default now()
);

-- 推送设置单独放，别人读不到
create table if not exists private_settings (
  user_id    uuid primary key references profiles on delete cascade,
  push_kind  text,
  push_url   text,
  push_types text[] default '{mention,remind,comment,reply}'
);

-- 我对别人的关系（单向、私人）
create table if not exists relations (
  owner_id  uuid not null references profiles on delete cascade default auth.uid(),
  target_id uuid not null references profiles on delete cascade,
  kind      text not null check (kind in ('follow','friend')),
  note      text default '',
  primary key (owner_id, target_id)
);

-- 身份组 / 分组
create table if not exists groups (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references profiles on delete cascade default auth.uid(),
  name       text not null,
  color      text default '#8fbf9f',
  badge      boolean default false,          -- true = 在成员资料/帖子旁显示为头衔
  created_at timestamptz default now()
);
create table if not exists group_members (
  group_id uuid not null references groups on delete cascade,
  user_id  uuid not null references profiles on delete cascade,
  primary key (group_id, user_id)
);

-- ---------- 内容 ----------
create table if not exists posts (
  id              uuid primary key default gen_random_uuid(),
  author_id       uuid not null references profiles on delete cascade default auth.uid(),
  kind            text not null default 'post' check (kind in ('post','short','note')),
  title           text,
  body            text not null default '',
  color           text,
  visibility      text not null default 'public' check (visibility in ('public','friends','custom','private')),
  audience_users  uuid[] not null default '{}',
  audience_groups uuid[] not null default '{}',
  notify_users    uuid[] not null default '{}',
  notify_groups   uuid[] not null default '{}',
  pinned          boolean default false,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);
create index if not exists posts_created_idx on posts (created_at desc);
create index if not exists posts_author_idx  on posts (author_id);

create table if not exists comments (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid not null references posts on delete cascade,
  author_id  uuid not null references profiles on delete cascade default auth.uid(),
  parent_id  uuid references comments on delete cascade,
  body       text not null,
  created_at timestamptz default now()
);
create index if not exists comments_post_idx on comments (post_id);

create table if not exists likes (
  post_id uuid not null references posts on delete cascade,
  user_id uuid not null references profiles on delete cascade default auth.uid(),
  primary key (post_id, user_id)
);

-- ---------- 标签库（类似 AO3：父子 + 同义） ----------
create table if not exists tags (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  description  text default '',
  color        text,
  parent_id    uuid references tags on delete set null,     -- 子标签 → 父标签（如 星露谷物语 → 游戏）
  canonical_id uuid references tags on delete set null,     -- 同义标签 → 主标签（如 弹丸论破 → 枪弹辩驳）
  created_by   uuid references profiles on delete set null default auth.uid(),
  created_at   timestamptz default now()
);
create unique index if not exists tags_name_key on tags (lower(name));

create table if not exists post_tags (
  post_id uuid not null references posts on delete cascade,
  tag_id  uuid not null references tags on delete cascade,
  primary key (post_id, tag_id)
);
create index if not exists post_tags_tag_idx on post_tags (tag_id);

-- ---------- 通知 ----------
create table if not exists notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references profiles on delete cascade,
  type       text not null,       -- mention / remind / comment / reply / like
  from_id    uuid references profiles on delete cascade,
  post_id    uuid references posts on delete cascade,
  comment_id uuid references comments on delete cascade,
  snippet    text,
  read       boolean not null default false,
  created_at timestamptz default now()
);
create index if not exists notif_user_idx on notifications (user_id, created_at desc);

-- =====================================================================
-- 辅助函数
-- =====================================================================
create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false)
$$;

-- 核心：某用户能不能看某条内容
create or replace function can_see(a uuid, vis text, au uuid[], ag uuid[], u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and (
    a = u or case vis
      when 'public'  then true
      when 'friends' then exists (select 1 from relations r where r.owner_id = a and r.target_id = u and r.kind = 'friend')
      when 'custom'  then u = any(au) or exists (select 1 from group_members gm where gm.user_id = u and gm.group_id = any(ag))
      else false
    end)
$$;

create or replace function can_see_for(pid uuid, u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from posts p where p.id = pid
                 and can_see(p.author_id, p.visibility, p.audience_users, p.audience_groups, u))
$$;

create or replace function can_see_post(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select can_see_for(pid, auth.uid())
$$;

create or replace function post_author(pid uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select author_id from posts where id = pid
$$;

create or replace function can_see_group(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select is_admin() or exists (select 1 from groups g where g.id = gid and (
      g.owner_id = auth.uid() or g.badge
      or exists (select 1 from group_members m where m.group_id = g.id and m.user_id = auth.uid())))
$$;

create or replace function owns_group(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select is_admin() or exists (select 1 from groups g where g.id = gid and g.owner_id = auth.uid())
$$;

-- =====================================================================
-- 注册：校验邀请码并自动建资料；第一个注册的人自动成为管理员
-- =====================================================================
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare mode text; inv invites%rowtype; uname text; inviter uuid;
begin
  if exists (select 1 from profiles) then            -- 第一个注册的人（管理员）不需要邀请码
    select value into mode from app_settings where key = 'registration';
    if coalesce(mode, 'invite') = 'invite' then
      select * into inv from invites
        where code = coalesce(new.raw_user_meta_data->>'invite', '') and not disabled and uses < max_uses
        for update;
      if not found then raise exception '邀请码无效或已用完'; end if;
      update invites set uses = uses + 1 where code = inv.code;
      inviter := inv.created_by;
    end if;
  end if;
  uname := trim(coalesce(new.raw_user_meta_data->>'username', ''));
  insert into profiles (id, username, display_name, is_admin, invited_by)
  values (new.id, uname, uname, not exists (select 1 from profiles), inviter);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- 普通用户不能给自己提权
create or replace function guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_admin is distinct from old.is_admin and not is_admin() then
    new.is_admin := old.is_admin;
  end if;
  return new;
end $$;
drop trigger if exists guard_profile_t on profiles;
create trigger guard_profile_t before update on profiles for each row execute function guard_profile();

-- =====================================================================
-- 通知：@ / 提醒 / 评论 / 回复 / 点赞
-- =====================================================================
create or replace function notify_on_post() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select distinct on (uid) uid, typ from (
      select p.id as uid, 'mention' as typ from profiles p
        where position('@' || lower(p.username) in lower(coalesce(new.title, '') || ' ' || new.body)) > 0
      union all select unnest(new.notify_users), 'remind'
      union all select gm.user_id, 'remind' from group_members gm where gm.group_id = any(new.notify_groups)
    ) s where uid <> new.author_id order by uid, typ desc
  loop
    if can_see_for(new.id, r.uid) then
      insert into notifications (user_id, type, from_id, post_id, snippet)
      values (r.uid, r.typ, new.author_id, new.id, left(coalesce(new.title, '') || ' ' || new.body, 80));
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists notify_on_post_t on posts;
create trigger notify_on_post_t after insert on posts for each row execute function notify_on_post();

create or replace function notify_on_comment() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select distinct on (uid) uid, typ from (
      select p.author_id as uid, 'comment' as typ from posts p where p.id = new.post_id
      union all select c.author_id, 'reply' from comments c where c.id = new.parent_id
      union all select pr.id, 'mention' from profiles pr
        where position('@' || lower(pr.username) in lower(new.body)) > 0
    ) s where uid <> new.author_id order by uid, typ desc
  loop
    if can_see_for(new.post_id, r.uid) then
      insert into notifications (user_id, type, from_id, post_id, comment_id, snippet)
      values (r.uid, r.typ, new.author_id, new.post_id, new.id, left(new.body, 80));
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists notify_on_comment_t on comments;
create trigger notify_on_comment_t after insert on comments for each row execute function notify_on_comment();

create or replace function notify_on_like() returns trigger
language plpgsql security definer set search_path = public as $$
declare a uuid;
begin
  select author_id into a from posts where id = new.post_id;
  if a is not null and a <> new.user_id then
    insert into notifications (user_id, type, from_id, post_id) values (a, 'like', new.user_id, new.post_id);
  end if;
  return new;
end $$;
drop trigger if exists notify_on_like_t on likes;
create trigger notify_on_like_t after insert on likes for each row execute function notify_on_like();

-- ---------- 外部推送（QQ / 微信 / 手机） ----------
create or replace function send_push(kind text, url text, ttl text, txt text, link text) returns void
language plpgsql security definer set search_path = public, extensions, net as $$
begin
  if url is null or url !~ '^https://' then return; end if;
  if kind = 'webhook' then
    perform net.http_post(url, jsonb_build_object('title', ttl, 'text', txt, 'url', link,
                                                   'msg', ttl || E'\n' || txt || E'\n' || link));
  elsif kind = 'qmsg' then
    perform net.http_get(url, params := jsonb_build_object('msg', ttl || E'\n' || txt || E'\n' || link));
  elsif kind = 'serverchan' then
    perform net.http_get(url, params := jsonb_build_object('title', ttl, 'desp', txt || E'\n\n' || link));
  elsif kind = 'bark' then
    perform net.http_get(url, params := jsonb_build_object('title', ttl, 'body', txt, 'url', link));
  elsif kind = 'ntfy' then
    perform net.http_get(rtrim(url, '/') || '/publish',
                         params := jsonb_build_object('title', ttl, 'message', txt || E'\n' || link, 'click', link));
  end if;
end $$;

create or replace function push_on_notification() returns trigger
language plpgsql security definer set search_path = public as $$
declare s record; who text; ttl text; site text;
begin
  select * into s from private_settings where user_id = new.user_id;
  if s.push_url is null or s.push_url = '' or not (new.type = any (s.push_types)) then return new; end if;
  select coalesce(display_name, username) into who from profiles where id = new.from_id;
  ttl := case new.type
    when 'mention' then who || ' 在内容里 @ 了你'
    when 'remind'  then who || ' 提醒你看一条内容'
    when 'comment' then who || ' 评论了你'
    when 'reply'   then who || ' 回复了你'
    when 'like'    then who || ' 赞了你'
    else '新通知' end;
  select value into site from app_settings where key = 'site_url';
  perform send_push(s.push_kind, s.push_url, ttl, coalesce(new.snippet, ''),
                    coalesce(site, '') || '#/post/' || coalesce(new.post_id::text, ''));
  return new;
exception when others then
  return new;      -- 推送失败绝不能影响发帖
end $$;
drop trigger if exists push_on_notification_t on notifications;
create trigger push_on_notification_t after insert on notifications
  for each row execute function push_on_notification();

-- 设置页的“发送测试推送”按钮
create or replace function send_test_push() returns void
language plpgsql security definer set search_path = public as $$
declare s record; site text;
begin
  select * into s from private_settings where user_id = auth.uid();
  select value into site from app_settings where key = 'site_url';
  if s.push_url is null then raise exception '还没有填写推送地址'; end if;
  perform send_push(s.push_kind, s.push_url, '测试推送', '看到这条说明推送配置成功了 ✔', coalesce(site, ''));
end $$;

-- 内部函数不允许被前端直接调用（否则可被滥用来发请求）
revoke execute on function send_push(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function push_on_notification() from public, anon, authenticated;
revoke execute on function notify_on_post() from public, anon, authenticated;
revoke execute on function notify_on_comment() from public, anon, authenticated;
revoke execute on function notify_on_like() from public, anon, authenticated;
revoke execute on function handle_new_user() from public, anon, authenticated;
revoke execute on function guard_profile() from public, anon, authenticated;
revoke execute on function send_test_push() from public, anon;

-- 注册模式：未登录也能查（登录页据此决定是否显示邀请码输入框）
drop function if exists get_invite_code();
drop function if exists set_invite_code(text);
create or replace function registration_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select value from app_settings where key = 'registration'), 'invite')
$$;
create or replace function set_registration_mode(m text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception '需要管理员权限'; end if;
  if m not in ('open', 'invite') then raise exception '无效模式'; end if;
  update app_settings set value = m where key = 'registration';
end $$;
revoke execute on function set_registration_mode(text) from public, anon;

-- =====================================================================
-- 行级安全策略（RLS）—— 真正的“谁能看什么”都在这里
-- =====================================================================
alter table profiles        enable row level security;
alter table private_settings enable row level security;
alter table relations       enable row level security;
alter table invites         enable row level security;
alter table groups          enable row level security;
alter table group_members   enable row level security;
alter table posts           enable row level security;
alter table comments        enable row level security;
alter table likes           enable row level security;
alter table tags            enable row level security;
alter table post_tags       enable row level security;
alter table notifications   enable row level security;

-- profiles
drop policy if exists p_sel on profiles; drop policy if exists p_upd on profiles;
create policy p_sel on profiles for select to authenticated using (true);
create policy p_upd on profiles for update to authenticated using (id = auth.uid() or is_admin());

-- private_settings
drop policy if exists ps_all on private_settings;
create policy ps_all on private_settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- invites（自己的码自己管；管理员可看全部）
drop policy if exists inv_sel on invites; drop policy if exists inv_ins on invites; drop policy if exists inv_upd on invites;
create policy inv_sel on invites for select to authenticated using (created_by = auth.uid() or is_admin());
create policy inv_ins on invites for insert to authenticated with check (created_by = auth.uid() and max_uses between 1 and 1000);
create policy inv_upd on invites for update to authenticated using (created_by = auth.uid() or is_admin());

-- relations（只有自己看得到自己设的关系）
drop policy if exists r_all on relations;
create policy r_all on relations for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- groups
drop policy if exists g_sel on groups; drop policy if exists g_ins on groups;
drop policy if exists g_upd on groups; drop policy if exists g_del on groups;
create policy g_sel on groups for select to authenticated using (can_see_group(id));
create policy g_ins on groups for insert to authenticated with check (owner_id = auth.uid());
create policy g_upd on groups for update to authenticated using (owns_group(id));
create policy g_del on groups for delete to authenticated using (owns_group(id));

drop policy if exists gm_sel on group_members; drop policy if exists gm_ins on group_members;
drop policy if exists gm_del on group_members;
create policy gm_sel on group_members for select to authenticated using (can_see_group(group_id));
create policy gm_ins on group_members for insert to authenticated with check (owns_group(group_id));
create policy gm_del on group_members for delete to authenticated using (owns_group(group_id) or user_id = auth.uid());

-- posts
drop policy if exists po_sel on posts; drop policy if exists po_ins on posts;
drop policy if exists po_upd on posts; drop policy if exists po_del on posts;
create policy po_sel on posts for select to authenticated
  using (can_see(author_id, visibility, audience_users, audience_groups, auth.uid()));
create policy po_ins on posts for insert to authenticated with check (author_id = auth.uid());
create policy po_upd on posts for update to authenticated using (author_id = auth.uid() or is_admin());
create policy po_del on posts for delete to authenticated using (author_id = auth.uid() or is_admin());

-- comments
drop policy if exists c_sel on comments; drop policy if exists c_ins on comments; drop policy if exists c_del on comments;
create policy c_sel on comments for select to authenticated using (can_see_post(post_id));
create policy c_ins on comments for insert to authenticated with check (author_id = auth.uid() and can_see_post(post_id));
create policy c_del on comments for delete to authenticated
  using (author_id = auth.uid() or post_author(post_id) = auth.uid() or is_admin());

-- likes
drop policy if exists l_sel on likes; drop policy if exists l_ins on likes; drop policy if exists l_del on likes;
create policy l_sel on likes for select to authenticated using (can_see_post(post_id));
create policy l_ins on likes for insert to authenticated with check (user_id = auth.uid() and can_see_post(post_id));
create policy l_del on likes for delete to authenticated using (user_id = auth.uid());

-- tags（全员可建、可整理；删除仅创建者/管理员）
drop policy if exists t_sel on tags; drop policy if exists t_ins on tags;
drop policy if exists t_upd on tags; drop policy if exists t_del on tags;
create policy t_sel on tags for select to authenticated using (true);
create policy t_ins on tags for insert to authenticated with check (true);
create policy t_upd on tags for update to authenticated using (true);
create policy t_del on tags for delete to authenticated using (created_by = auth.uid() or is_admin());

drop policy if exists pt_sel on post_tags; drop policy if exists pt_ins on post_tags; drop policy if exists pt_del on post_tags;
create policy pt_sel on post_tags for select to authenticated using (can_see_post(post_id));
create policy pt_ins on post_tags for insert to authenticated with check (post_author(post_id) = auth.uid());
create policy pt_del on post_tags for delete to authenticated using (post_author(post_id) = auth.uid() or is_admin());

-- notifications（只能读/改/删自己的；插入只能由触发器完成）
drop policy if exists n_sel on notifications; drop policy if exists n_upd on notifications; drop policy if exists n_del on notifications;
create policy n_sel on notifications for select to authenticated using (user_id = auth.uid());
create policy n_upd on notifications for update to authenticated using (user_id = auth.uid());
create policy n_del on notifications for delete to authenticated using (user_id = auth.uid());

-- 实时推送（网页内的新通知提示）
do $$ begin
  alter publication supabase_realtime add table notifications;
exception when duplicate_object then null; end $$;

-- 显式授权：即使创建项目时没勾“自动授权新表给 API”，这里也能正常工作
-- （数据能不能读写，最终仍由上面的 RLS 策略决定）
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- 匿名访客一律不给任何表权限（双保险）
revoke all on all tables in schema public from anon;
