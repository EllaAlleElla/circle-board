# 小圈子 · 私人留言板

纯静态前端（放 GitHub Pages）+ Supabase 免费版做后端（登录、数据库、实时通知）。
"谁能看什么"由数据库的行级安全（RLS）在服务器端强制执行，不是前端藏起来而已。

## 部署（约 15 分钟）

### 1. 建后端
1. 到 <https://supabase.com> 注册，New project（区域选 Singapore / Tokyo 离国内近些）。
2. 左侧 **Authentication → Providers → Email**：把 **Confirm email 关掉**（我们用"用户名"登录，没有真邮箱）。
3. 左侧 **SQL Editor** → New query → 把 `supabase/schema.sql` 全部粘贴 → Run。
   运行前改文件里的 `site_url`：你最终的 GitHub Pages 网址（推送消息里的链接用）。
   （已经运行过旧版的，把新版整个文件再运行一遍即可，不会丢数据。）
4. **Project Settings → API**：复制 `Project URL` 和 `anon public` key，填进 `js/config.js`。

### 2. 放到 GitHub Pages
1. 新建仓库，把本文件夹所有内容推上去。
2. 仓库 **Settings → Pages** → Source 选 `main` 分支根目录。
3. 访问 `https://用户名.github.io/仓库名/`，**第一个注册的人自动成为管理员**，先用你自己注册。

> 仓库公开没问题：里面只有网页代码和本来就可公开的 anon key，
> **所有帖子数据都在 Supabase，没登录读不到任何东西**。

### 3. 邀请朋友
默认是"邀请制"：每个成员都能在 **设置 → 邀请朋友** 生成自己的邀请链接（可限次数、可随时停用），
朋友点链接，自己选用户名和密码注册；链接会记录是谁邀请的。
想完全放开，管理员在设置页把"注册方式"改成"完全开放"，之后注册不需要任何邀请码。
忘记密码需要你在 Supabase 后台
Authentication → Users 里帮忙重置（用户名对应的内部邮箱形如 `u…@example.com`）。

> Supabase 免费项目 **7 天没有任何访问会被暂停**，登进去点 Restore 即可恢复，数据不丢。

## 功能说明

| 功能 | 说明 |
|---|---|
| 三种内容 | 帖子（带标题）、短发言、便利贴（彩色便签） |
| 可见范围 | 所有人 / 仅好友 / 指定的人和身份组 / 仅自己，数据库层强制 |
| 关系 | 你给每个人标"关注 / 好友"+私人备注，只有你自己看得到 |
| 身份组 | 自建分组，可作为可见范围、批量提醒对象，也可设为"头衔"徽章显示在名字旁 |
| 提醒 | 正文里 `@用户名`，或发布时额外勾选要提醒的人/组；对方没权限看的内容不会通知他 |
| 标签 | 全员共建标签库。**父子**（星露谷物语 → 游戏）：选父标签会包含所有子标签；**同义**（弹丸论破 ≈ 枪弹辩驳）：发布时自动归并到主标签，筛选互通 |
| 筛选 | 标签（同时/任一）、发布人、类型、日期范围、关键词、范围（关注/好友/我发的/@我的）、排序 |
| 外链预览 | B站视频、Steam 商店页、YouTube、网易云单曲、图片直接内嵌；其它链接显示卡片 |
| 头像 | DiceBear 开源头像库 16 种手绘/像素风格 + 种子/背景色/翻转，或上传自己的图。无 AI 生图 |
| 主题 | 奶油/夜间/薄荷/樱花/海盐/纸本/终端 + 自选强调色，跟随账号 |

## 通知到 QQ / 微信 / 手机

网站没办法直接给 QQ 发消息，需要借助"推送服务"。在 **设置 → 外部推送** 选一种、贴上地址即可，
被 @ / 提醒 / 评论 / 回复时数据库会自动请求该地址（用 Supabase 的 pg_net，无需另建服务器）。

| 方式 | 到达哪里 | 地址格式 |
|---|---|---|
| Qmsg 酱 | QQ（由机器人号推送给你） | `https://qmsg.zendee.cn/send/你的KEY` |
| Server 酱 Turbo | 微信 | `https://sctapi.ftqq.com/你的SendKey.send` |
| Bark | iPhone | `https://api.day.app/你的KEY` |
| ntfy | 手机/电脑 App | `https://ntfy.sh/你自己起的一长串随机主题名` |
| 通用 Webhook | 自建 QQ 机器人（NapCat/OneBot 等） | 你的 https 接口，会收到 POST JSON：`title/text/url/msg` |

各服务的注册和 KEY 获取方式以其官网为准（这些第三方服务的政策可能变动，请自行确认可用）。
设置页有"发送测试推送"按钮。另外在"通知"页可开启浏览器弹窗，页面开着时会实时弹出提示。

## 以后可以加的东西
- 头像更细的自定义（DiceBear 每种风格有几十个可选部件，可在 `render.js` 的 `avatarUrl` 里加参数）
- 图片上传（Supabase Storage 免费 1GB）
- 把 B站 `b23.tv` 短链解析成视频（需要一个 Edge Function 做跳转解析）

## 文件结构
```
index.html         入口
css/style.css      样式 + 7 套主题变量
js/config.js       ← 填 Supabase 地址和 key
js/app.js          路由、所有页面、发布框
js/render.js       文本渲染、外链预览、头像
supabase/schema.sql  数据库表、权限策略、通知触发器
```
