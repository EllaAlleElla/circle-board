-- =====================================================================
-- 小圈子留言板 · 数据库结构（v3）
-- 用法：Supabase 控制台 → SQL Editor → 新建查询 → 整段粘贴 → Run
-- 可以重复运行：旧版升级到这一版时，直接把整个文件再运行一遍即可，数据不会丢。
--   （你现有的“管理员”会自动变成“站长”。）
-- 若要全部推倒重来，先 drop schema public cascade; create schema public; 再重新执行（会清空数据！）
-- =====================================================================

create extension if not exists pg_net;      -- 用于向 QQ/微信等推送服务发请求
create extension if not exists pgcrypto;    -- 管理员重置密码要用

-- ---------- 站点设置（普通用户完全读不到，只有数据库函数能读） ----------
create table if not exists app_settings (
  key   text primary key,
  value text not null
);
alter table app_settings enable row level security;   -- 不加任何 policy = 无人可访问

insert into app_settings(key, value) values
  ('registration', 'invite'),   -- invite = 需要成员发的邀请链接；open = 任何拿到网址的人都能注册
  ('site_url',    'https://ellaallela.github.io/circle-board/')
on conflict (key) do nothing;

-- ---------- 用户资料 ----------
-- role: owner 站长（只有一个，最高权限）/ admin 副管理 / user 普通成员
create table if not exists profiles (
  id           uuid primary key references auth.users on delete cascade,
  username     text not null check (username !~ '[\s@]' and char_length(username) between 1 and 20),
  display_name text,
  signature    text default '',
  bio          text default '',
  avatar       jsonb default '{}'::jsonb,
  theme        jsonb default '{}'::jsonb,
  role         text not null default 'user' check (role in ('owner','admin','user')),
  created_at   timestamptz default now()
);
create unique index if not exists profiles_username_key on profiles (lower(username));
alter table profiles add column if not exists invited_by uuid references profiles on delete set null;
alter table profiles add column if not exists role text not null default 'user' check (role in ('owner','admin','user'));

-- 从旧版（is_admin 布尔值）迁移
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_admin') then
    perform set_config('app.role_change', '1', true);
    update profiles set role = 'owner' where is_admin;
    alter table profiles drop column is_admin;
  end if;
end $$;

-- 成员自己生成的邀请码
create table if not exists invites (
  code       text primary key default substr(md5(random()::text || clock_timestamp()::text), 1, 10),
  created_by uuid not null references profiles on delete cascade default auth.uid(),
  max_uses   int  not null default 10,
  uses       int  not null default 0,
  disabled   boolean not null default false,
  created_at timestamptz default now()
);

-- 私人设置（推送地址、偏好）：别人读不到
create table if not exists private_settings (
  user_id    uuid primary key references profiles on delete cascade,
  push_kind  text,
  push_url   text,
  push_types text[] default '{mention,remind,comment,reply,timer}'
);
alter table private_settings add column if not exists prefs jsonb not null default '{}'::jsonb;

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
alter table posts add column if not exists warning text;     -- 内容提示：填写后，别人需点击同意才会展开
alter table posts add column if not exists html text check (char_length(html) <= 100000);   -- 自定义 HTML/CSS（前端隔离显示）
alter table posts add column if not exists files jsonb not null default '[]'::jsonb;   -- 附件清单（文件本体在 Storage）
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

-- 论坛楼层：回帖和主楼一样能带附件、自定义样式、内容提示；楼主可标注
alter table posts    add column if not exists last_floor int not null default 1;   -- 发到第几楼了（首楼 = 1）
alter table comments add column if not exists floor     int;
alter table comments add column if not exists html      text check (char_length(html) <= 100000);
alter table comments add column if not exists files     jsonb not null default '[]'::jsonb;
alter table comments add column if not exists warning   text;
alter table comments add column if not exists edited_at timestamptz;
alter table comments add column if not exists mark      text;                       -- 楼主标注
alter table comments alter column body set default '';
-- 删掉某一层时，回复它的楼保留下来（旧版会连带删除）
alter table comments drop constraint if exists comments_parent_id_fkey;
alter table comments add constraint comments_parent_id_fkey foreign key (parent_id) references comments (id) on delete set null;
-- 给旧评论补楼号
with n as (
  select c.id, p.last_floor + row_number() over (partition by c.post_id order by c.created_at, c.id) as f
  from comments c join posts p on p.id = c.post_id where c.floor is null)
update comments c set floor = n.f from n where c.id = n.id;
update posts p set last_floor = x.m from (select post_id, max(floor) as m from comments group by post_id) x
  where x.post_id = p.id and p.last_floor < x.m;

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
  type       text not null,       -- mention / remind / comment / reply / like / timer
  from_id    uuid references profiles on delete cascade,
  post_id    uuid references posts on delete cascade,
  comment_id uuid references comments on delete cascade,
  snippet    text,
  read       boolean not null default false,
  created_at timestamptz default now()
);
create index if not exists notif_user_idx on notifications (user_id, created_at desc);

-- ---------- 个人整理：屏蔽 / 收藏 / 待办 / 看过 / 定时提醒 ----------
create table if not exists mutes (
  owner_id  uuid not null references profiles on delete cascade default auth.uid(),
  kind      text not null check (kind in ('user','tag','post')),
  target_id uuid not null,
  primary key (owner_id, kind, target_id)
);

create table if not exists bookmarks (
  user_id    uuid not null references profiles on delete cascade default auth.uid(),
  post_id    uuid not null references posts on delete cascade,
  created_at timestamptz default now(),
  primary key (user_id, post_id)
);

create table if not exists todos (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references profiles on delete cascade default auth.uid(),
  post_id    uuid references posts on delete cascade,     -- 可选：关联某条内容
  text       text not null default '',
  done       boolean not null default false,
  created_at timestamptz default now()
);

create table if not exists post_seen (
  user_id     uuid not null references profiles on delete cascade default auth.uid(),
  post_id     uuid not null references posts on delete cascade,
  seen_at     timestamptz default now(),
  share       text not null default 'none' check (share in ('none','all','friends','users')),
  share_users uuid[] not null default '{}',
  primary key (user_id, post_id)
);

create table if not exists reminders (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid references posts on delete cascade,
  creator_id uuid not null references profiles on delete cascade default auth.uid(),
  target_id  uuid not null references profiles on delete cascade,
  remind_at  timestamptz not null,
  note       text default '',
  sent       boolean not null default false,
  created_at timestamptz default now()
);
create index if not exists reminders_due_idx on reminders (remind_at) where not sent;

-- ---------- 管理员操作日志 ----------
create table if not exists admin_log (
  id          bigint generated always as identity primary key,
  actor_id    uuid references profiles on delete set null,
  action      text not null,
  target_user uuid,
  target_post uuid,
  note        text,
  created_at  timestamptz default now()
);

-- =====================================================================
-- 权限辅助函数
-- =====================================================================
create or replace function my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid()
$$;

create or replace function is_admin() returns boolean       -- 站长或副管理
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() in ('owner', 'admin'), false)
$$;

create or replace function is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() = 'owner', false)
$$;

-- 我（管理员）有没有权限管理 t 这个人？
--   站长：管理所有人（除自己）
--   副管理：只能管理“自己邀请的人，以及他们邀请的人……”（邀请树），且对方必须是普通成员；
--           管不了站长，也管不了其他副管理 —— 副管理的权限永远不会高于站长
create or replace function can_admin_user(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select case my_role()
    when 'owner' then t is distinct from auth.uid()
    when 'admin' then t is distinct from auth.uid()
      and exists (select 1 from profiles x where x.id = t and x.role = 'user')
      and exists (
        with recursive d(id) as (
          select id from profiles where invited_by = auth.uid()
          union
          select p.id from profiles p join d on p.invited_by = d.id
        ) select 1 from d where d.id = t)
    else false end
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

-- 管理员也看不到别人的私人身份组（只有自己的 / 自己所在的 / 设为头衔的）
create or replace function can_see_group(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from groups g where g.id = gid and (
      g.owner_id = auth.uid() or g.badge
      or exists (select 1 from group_members m where m.group_id = g.id and m.user_id = auth.uid())))
$$;

create or replace function owns_group(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from groups g where g.id = gid and g.owner_id = auth.uid())
$$;

-- “看过”标记别人能不能看
create or replace function seen_visible(o uuid, sh text, su uuid[], viewer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select o = viewer or case sh
    when 'all'     then true
    when 'friends' then exists (select 1 from relations r where r.owner_id = o and r.target_id = viewer and r.kind = 'friend')
    when 'users'   then viewer = any(su)
    else false end
$$;

-- =====================================================================
-- 注册：校验邀请码并自动建资料；第一个注册的人自动成为站长
-- =====================================================================
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare mode text; inv invites%rowtype; uname text; inviter uuid;
begin
  if exists (select 1 from profiles) then            -- 第一个注册的人（站长）不需要邀请码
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
  insert into profiles (id, username, display_name, role, invited_by)
  values (new.id, uname, uname, case when exists (select 1 from profiles) then 'user' else 'owner' end, inviter);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- 谁也不能通过普通更新改 role / invited_by（改 role 只能走 admin_set_role）
create or replace function guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and coalesce(current_setting('app.role_change', true), '') <> '1' then
    new.role := old.role;
  end if;
  new.invited_by := old.invited_by;
  return new;
end $$;
drop trigger if exists guard_profile_t on profiles;
create trigger guard_profile_t before update on profiles for each row execute function guard_profile();

-- =====================================================================
-- 通知：@ / 提醒 / 评论 / 回复 / 点赞 / 定时提醒
-- =====================================================================
-- 摘要：遮挡内容换成方块、去掉格式记号；带内容提示的只显示提示语
create or replace function plain_snippet(t text) returns text
language sql immutable as $$
  select regexp_replace(regexp_replace(regexp_replace(coalesce(t, ''), '\[([^\]]+)\]\([^)\s]*\)', '\1', 'g'), '\|\|[^\n]+?\|\|', '▇▇▇', 'g'), '\*+|__|~~|`|\\(?=.)', '', 'g')
$$;

create or replace function post_snippet(title text, body text, warning text) returns text
language sql immutable as $$
  select left(case when coalesce(warning, '') <> '' then '⚠ ' || warning
                   else trim(coalesce(title, '') || ' ' || plain_snippet(body)) end, 80)
$$;

-- 楼号由数据库分配；删掉的楼号不会被重新使用
create or replace function assign_floor() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update posts set last_floor = last_floor + 1 where id = new.post_id returning last_floor into new.floor;
  new.mark := null;
  new.edited_at := null;
  return new;
end $$;
drop trigger if exists assign_floor_t on comments;
create trigger assign_floor_t before insert on comments for each row execute function assign_floor();

-- 编辑回帖时不能改楼号、归属；标注只能走 set_floor_mark
create or replace function guard_comment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.floor := old.floor; new.post_id := old.post_id; new.author_id := old.author_id; new.created_at := old.created_at;
  if coalesce(current_setting('app.floor_mark', true), '') <> '1' then new.mark := old.mark; end if;
  return new;
end $$;
drop trigger if exists guard_comment_t on comments;
create trigger guard_comment_t before update on comments for each row execute function guard_comment();

create or replace function set_floor_mark(cid uuid, label text) returns void
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  select post_id into pid from comments where id = cid;
  if pid is null or post_author(pid) is distinct from auth.uid() then raise exception '只有楼主能标注楼层'; end if;
  perform set_config('app.floor_mark', '1', true);
  update comments set mark = nullif(left(trim(label), 20), '') where id = cid;
  perform set_config('app.floor_mark', '', true);
end $$;
revoke execute on function assign_floor() from public, anon, authenticated;
revoke execute on function guard_comment() from public, anon, authenticated;
revoke execute on function set_floor_mark(uuid, text) from public, anon;
grant execute on function set_floor_mark(uuid, text) to authenticated;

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
      values (r.uid, r.typ, new.author_id, new.id, post_snippet(new.title, new.body, new.warning));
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
      values (r.uid, r.typ, new.author_id, new.post_id, new.id, post_snippet(null, new.body, new.warning));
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

-- 我屏蔽的人发来的通知（@/评论/点赞…）直接丢弃，也不会推送
create or replace function drop_muted_notification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.from_id is not null and new.from_id <> new.user_id and exists (
       select 1 from mutes m where m.owner_id = new.user_id and m.kind = 'user' and m.target_id = new.from_id) then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists drop_muted_notification_t on notifications;
create trigger drop_muted_notification_t before insert on notifications
  for each row execute function drop_muted_notification();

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
  if s.push_url is null or s.push_url = '' then return new; end if;
  if new.type <> 'timer' and not (new.type = any (coalesce(s.push_types, '{}'))) then return new; end if;
  select coalesce(display_name, username) into who from profiles where id = new.from_id;
  ttl := case new.type
    when 'mention' then who || ' 在内容里 @ 了你'
    when 'remind'  then who || ' 提醒你看一条内容'
    when 'comment' then who || ' 评论了你'
    when 'reply'   then who || ' 回复了你'
    when 'like'    then who || ' 赞了你'
    when 'timer'   then case when new.from_id = new.user_id then '⏰ 你设置的提醒到时间了' else '⏰ ' || who || ' 设置的提醒到时间了' end
    else '新通知' end;
  select value into site from app_settings where key = 'site_url';
  perform send_push(s.push_kind, s.push_url, ttl, coalesce(new.snippet, ''),
                    coalesce(site, '') || '#/post/' || coalesce(new.post_id::text, '') || coalesce('/c-' || new.comment_id::text, ''));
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

-- ---------- 定时提醒 ----------
-- 到点后：目标还没有把这条内容标记为“看过”才通知。
create or replace function fire_reminders() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select * from reminders where not sent and remind_at <= now() order by remind_at limit 200 for update skip locked
  loop
    update reminders set sent = true where id = r.id;
    if r.post_id is null
       or (not exists (select 1 from post_seen s where s.user_id = r.target_id and s.post_id = r.post_id)
           and can_see_for(r.post_id, r.target_id)) then
      insert into notifications (user_id, type, from_id, post_id, snippet)
      values (r.target_id, 'timer', r.creator_id, r.post_id,
              left(coalesce(nullif(r.note, ''),
                   (select post_snippet(title, body, warning) from posts where id = r.post_id), '提醒'), 80));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- 每分钟检查一次（需要 pg_cron；若下面这段报错，去 控制台 → Database → Extensions 手动启用 pg_cron 后再运行一次）
-- 就算没有 pg_cron，只要有人开着网页，网页也会每分钟触发一次检查。
do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('fire-reminders', '* * * * *', 'select public.fire_reminders()');
exception when others then
  raise notice 'pg_cron 未能自动启用：%。定时提醒将只在有人打开网页时触发。', sqlerrm;
end $$;

-- ---------- 注册模式 ----------
drop function if exists get_invite_code();
drop function if exists set_invite_code(text);
create or replace function registration_mode() returns text      -- 未登录也能查（登录页要用）
language sql stable security definer set search_path = public as $$
  select coalesce((select value from app_settings where key = 'registration'), 'invite')
$$;
create or replace function set_registration_mode(m text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception '需要站长权限'; end if;
  if m not in ('open', 'invite') then raise exception '无效模式'; end if;
  update app_settings set value = m where key = 'registration';
end $$;

-- =====================================================================
-- 管理员入口（唯一能看到“别人没开放给你的内容”的地方，每次查看都会写入日志）
-- =====================================================================
create or replace function log_admin(act text, tu uuid, tp uuid, nt text) returns void
language sql security definer set search_path = public as $$
  insert into admin_log (actor_id, action, target_user, target_post, note) values (auth.uid(), act, tu, tp, nt)
$$;

-- 我能管理的成员 id
create or replace function admin_scope() returns table (id uuid)
language sql stable security definer set search_path = public as $$
  select p.id from profiles p where can_admin_user(p.id)
$$;

-- 内容清单：只返回元数据（谁、什么类型、什么可见范围、多长），不含正文
create or replace function admin_posts(p_user uuid default null, p_limit int default 30, p_offset int default 0)
returns table (id uuid, author_id uuid, kind text, visibility text, created_at timestamptz, chars int, visible boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.author_id, p.kind, p.visibility, p.created_at, char_length(p.body),
         can_see(p.author_id, p.visibility, p.audience_users, p.audience_groups, auth.uid())
  from posts p
  where can_admin_user(p.author_id) and (p_user is null or p.author_id = p_user)
  order by p.created_at desc limit p_limit offset p_offset
$$;

create or replace function admin_view_post(pid uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p posts%rowtype;
begin
  select * into p from posts where id = pid;
  if not found or not can_admin_user(p.author_id) then raise exception '没有权限或内容不存在'; end if;
  perform log_admin('view_post', p.author_id, pid, null);
  return jsonb_build_object('post', to_jsonb(p),
    'comments', coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at) from comments c where c.post_id = pid), '[]'::jsonb));
end $$;

create or replace function admin_delete_post(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a uuid;
begin
  select author_id into a from posts where id = pid;
  if a is null or not can_admin_user(a) then raise exception '没有权限'; end if;
  perform log_admin('delete_post', a, pid, null);
  delete from posts where id = pid;
end $$;

create or replace function admin_delete_comment(cid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c comments%rowtype; pa uuid;
begin
  select * into c from comments where id = cid;
  select author_id into pa from posts where id = c.post_id;
  if not found or not (can_admin_user(c.author_id) or can_admin_user(pa)) then raise exception '没有权限'; end if;
  perform log_admin('delete_comment', c.author_id, c.post_id, null);
  delete from comments where id = cid;
end $$;

create or replace function admin_remove_user(uid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare nm text; up uuid;
begin
  if not can_admin_user(uid) then raise exception '没有权限'; end if;
  select username, invited_by into nm, up from profiles where id = uid;
  perform log_admin('remove_user', uid, null, nm);
  update profiles set invited_by = up where invited_by = uid;      -- 被移除者邀请的人，归到被移除者的邀请人名下
  delete from auth.users where id = uid;                           -- 级联删除其资料与内容
end $$;

create or replace function admin_reset_password(uid uuid, pw text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not can_admin_user(uid) then raise exception '没有权限'; end if;
  if char_length(pw) < 6 then raise exception '密码至少 6 位'; end if;
  update auth.users set encrypted_password = crypt(pw, gen_salt('bf')), updated_at = now() where id = uid;
  perform log_admin('reset_password', uid, null, null);
end $$;

-- 任命 / 撤销副管理：只有站长能做；站长自己的身份无法被改动
create or replace function admin_set_role(uid uuid, r text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception '只有站长能任命副管理'; end if;
  if r not in ('admin', 'user') then raise exception '无效身份'; end if;
  if coalesce((select role from profiles where id = uid), 'owner') = 'owner' then
    raise exception '不能修改站长（或用户不存在）';
  end if;
  perform set_config('app.role_change', '1', true);
  update profiles set role = r where id = uid and role <> 'owner';
  perform log_admin('set_role', uid, null, r);
end $$;

-- 内部函数不允许被前端直接调用；前端能调的明确授权给已登录用户
revoke execute on function send_push(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function push_on_notification() from public, anon, authenticated;
revoke execute on function drop_muted_notification() from public, anon, authenticated;
revoke execute on function notify_on_post() from public, anon, authenticated;
revoke execute on function notify_on_comment() from public, anon, authenticated;
revoke execute on function notify_on_like() from public, anon, authenticated;
revoke execute on function handle_new_user() from public, anon, authenticated;
revoke execute on function guard_profile() from public, anon, authenticated;
revoke execute on function log_admin(text, uuid, uuid, text) from public, anon, authenticated;

revoke execute on function send_test_push() from public, anon;
revoke execute on function fire_reminders() from public, anon;
revoke execute on function set_registration_mode(text) from public, anon;
revoke execute on function admin_scope() from public, anon;
revoke execute on function admin_posts(uuid, int, int) from public, anon;
revoke execute on function admin_view_post(uuid) from public, anon;
revoke execute on function admin_delete_post(uuid) from public, anon;
revoke execute on function admin_delete_comment(uuid) from public, anon;
revoke execute on function admin_remove_user(uuid) from public, anon;
revoke execute on function admin_reset_password(uuid, text) from public, anon;
revoke execute on function admin_set_role(uuid, text) from public, anon;
grant execute on function send_test_push() to authenticated;
grant execute on function fire_reminders() to authenticated;
grant execute on function set_registration_mode(text) to authenticated;
grant execute on function admin_scope() to authenticated;
grant execute on function admin_posts(uuid, int, int) to authenticated;
grant execute on function admin_view_post(uuid) to authenticated;
grant execute on function admin_delete_post(uuid) to authenticated;
grant execute on function admin_delete_comment(uuid) to authenticated;
grant execute on function admin_remove_user(uuid) to authenticated;
grant execute on function admin_reset_password(uuid, text) to authenticated;
grant execute on function admin_set_role(uuid, text) to authenticated;

-- =====================================================================
-- 行级安全策略（RLS）—— 真正的“谁能看什么”都在这里
-- =====================================================================
alter table profiles         enable row level security;
alter table private_settings enable row level security;
alter table relations        enable row level security;
alter table invites          enable row level security;
alter table groups           enable row level security;
alter table group_members    enable row level security;
alter table posts            enable row level security;
alter table comments         enable row level security;
alter table likes            enable row level security;
alter table tags             enable row level security;
alter table post_tags        enable row level security;
alter table notifications    enable row level security;
alter table mutes            enable row level security;
alter table bookmarks        enable row level security;
alter table todos            enable row level security;
alter table post_seen        enable row level security;
alter table reminders        enable row level security;
alter table admin_log        enable row level security;

-- profiles（管理员只能改自己管辖范围内成员的资料，例如处理不当昵称/头像）
drop policy if exists p_sel on profiles; drop policy if exists p_upd on profiles;
create policy p_sel on profiles for select to authenticated using (true);
create policy p_upd on profiles for update to authenticated using (id = auth.uid() or can_admin_user(id));

-- private_settings
drop policy if exists ps_all on private_settings;
create policy ps_all on private_settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- invites（只有自己看得到自己的邀请码）
drop policy if exists inv_sel on invites; drop policy if exists inv_ins on invites; drop policy if exists inv_upd on invites;
create policy inv_sel on invites for select to authenticated using (created_by = auth.uid());
create policy inv_ins on invites for insert to authenticated with check (created_by = auth.uid() and max_uses between 1 and 1000);
create policy inv_upd on invites for update to authenticated using (created_by = auth.uid());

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

-- posts（管理员在普通界面里和普通成员一样：看不到没开放给自己的内容；要管理请走“管理员入口”）
drop policy if exists po_sel on posts; drop policy if exists po_ins on posts;
drop policy if exists po_upd on posts; drop policy if exists po_del on posts;
create policy po_sel on posts for select to authenticated
  using (can_see(author_id, visibility, audience_users, audience_groups, auth.uid()));
create policy po_ins on posts for insert to authenticated with check (author_id = auth.uid());
create policy po_upd on posts for update to authenticated using (author_id = auth.uid());
create policy po_del on posts for delete to authenticated using (author_id = auth.uid() or can_admin_user(author_id));

-- comments
drop policy if exists c_sel on comments; drop policy if exists c_ins on comments; drop policy if exists c_del on comments;
drop policy if exists c_upd on comments;
create policy c_upd on comments for update to authenticated using (author_id = auth.uid() and can_see_post(post_id));
create policy c_sel on comments for select to authenticated using (can_see_post(post_id));
create policy c_ins on comments for insert to authenticated with check (author_id = auth.uid() and can_see_post(post_id));
create policy c_del on comments for delete to authenticated
  using (author_id = auth.uid() or post_author(post_id) = auth.uid() or can_admin_user(author_id));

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
create policy pt_del on post_tags for delete to authenticated using (post_author(post_id) = auth.uid());

-- notifications（只能读/改/删自己的；插入只能由触发器完成）
drop policy if exists n_sel on notifications; drop policy if exists n_upd on notifications; drop policy if exists n_del on notifications;
create policy n_sel on notifications for select to authenticated using (user_id = auth.uid());
create policy n_upd on notifications for update to authenticated using (user_id = auth.uid());
create policy n_del on notifications for delete to authenticated using (user_id = auth.uid());

-- 屏蔽 / 收藏 / 待办：纯私人
drop policy if exists mu_all on mutes;
create policy mu_all on mutes for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists bm_all on bookmarks;
create policy bm_all on bookmarks for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists td_all on todos;
create policy td_all on todos for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 看过：自己的永远可见；别人的按其设置的“公开给谁”
drop policy if exists ss_sel on post_seen; drop policy if exists ss_ins on post_seen;
drop policy if exists ss_upd on post_seen; drop policy if exists ss_del on post_seen;
create policy ss_sel on post_seen for select to authenticated
  using (user_id = auth.uid() or (can_see_post(post_id) and seen_visible(user_id, share, share_users, auth.uid())));
create policy ss_ins on post_seen for insert to authenticated with check (user_id = auth.uid() and can_see_post(post_id));
create policy ss_upd on post_seen for update to authenticated using (user_id = auth.uid());
create policy ss_del on post_seen for delete to authenticated using (user_id = auth.uid());

-- 定时提醒：创建者和被提醒者能看到；只有创建者能改/删；被提醒的人必须有权限看那条内容
drop policy if exists rm_sel on reminders; drop policy if exists rm_ins on reminders;
drop policy if exists rm_upd on reminders; drop policy if exists rm_del on reminders;
create policy rm_sel on reminders for select to authenticated using (creator_id = auth.uid() or target_id = auth.uid());
create policy rm_ins on reminders for insert to authenticated
  with check (creator_id = auth.uid() and (post_id is null or can_see_for(post_id, target_id)));
create policy rm_upd on reminders for update to authenticated using (creator_id = auth.uid() and not sent);
create policy rm_del on reminders for delete to authenticated using (creator_id = auth.uid());

-- 管理日志：站长看全部；副管理只看自己的操作
drop policy if exists al_sel on admin_log;
create policy al_sel on admin_log for select to authenticated using (actor_id = auth.uid() or is_owner());

-- =====================================================================
-- 图片与附件（Storage 私有桶）。路径固定为：上传者id/帖子id/随机名
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit) values ('files', 'files', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create or replace function to_uuid(t text) returns uuid
language sql immutable as $$
  select case when t ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t::uuid end
$$;

-- 能读的人：①上传者本人 ②看得到那条帖子的人 ③管理员——仅限帖子已删除，或一小时内在管理入口查看过它（有日志）
create or replace function can_read_file(path text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    u = auth.uid()
    or (can_see_post(p) and (post_author(p) = u               -- 楼主或回过帖的人上传的
          or exists (select 1 from comments c where c.post_id = p and c.author_id = u)))
    or (can_admin_user(u) and (post_author(p) is null or exists (
          select 1 from admin_log l where l.actor_id = auth.uid() and l.action = 'view_post'
            and l.target_post = p and l.created_at > now() - interval '1 hour'))),
    false)
  from (select to_uuid(split_part(path, '/', 1)) as u, to_uuid(split_part(path, '/', 2)) as p) x
$$;

drop policy if exists files_read on storage.objects;
drop policy if exists files_add on storage.objects;
drop policy if exists files_del on storage.objects;
create policy files_read on storage.objects for select to authenticated
  using (bucket_id = 'files' and public.can_read_file(name));
create policy files_add on storage.objects for insert to authenticated
  with check (bucket_id = 'files' and split_part(name, '/', 1) = auth.uid()::text);
create policy files_del on storage.objects for delete to authenticated
  using (bucket_id = 'files' and (split_part(name, '/', 1) = auth.uid()::text
         or public.post_author(public.to_uuid(split_part(name, '/', 2))) = auth.uid()    -- 楼主删帖/删楼时清理
         or public.can_admin_user(public.to_uuid(split_part(name, '/', 1)))));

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
