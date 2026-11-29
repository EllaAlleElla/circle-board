// 外部推送：每种服务的图文引导 + 把用户填的 KEY 自动拼成完整地址
// 各服务的注册页面可能会改版，步骤里的按钮名称以对方官网当前显示为准。
const A = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const lastSeg = s => s.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop();

export const PUSH_KINDS = [
  ['', '不启用'],
  ['qmsg', '💬 QQ（Qmsg 酱）'],
  ['serverchan', '🟢 微信（Server 酱）'],
  ['bark', '🍎 iPhone（Bark）'],
  ['ntfy', '📱 手机 / 电脑 App（ntfy，不用注册）'],
  ['webhook', '🔧 自建机器人（高级）'],
];

export const GUIDES = {
  qmsg: {
    intro: '消息会由「Qmsg 酱」机器人 QQ 号私聊发给你。免费、需要用 QQ 登录。',
    steps: [
      `用电脑或手机浏览器打开 ${A('https://qmsg.zendee.cn', 'qmsg.zendee.cn')}，点「登录」，用 QQ 扫码或授权登录。`,
      '登录后进入「控制台」，页面上会显示一串叫 <b>KEY</b> 的字母数字，点复制。',
      '按页面提示，<b>添加 Qmsg 酱的机器人 QQ 为好友</b>（页面上有机器人 QQ 号 / 二维码），必要时把 KEY 发给它完成绑定。',
      '回到这里，把 KEY 粘贴到下面的输入框。',
      '点「保存并发送测试」，几秒钟后 QQ 收到测试消息就成功了。',
    ],
    label: '你的 KEY', placeholder: '例如 a1b2c3d4e5f6…（也可以直接粘贴完整链接）',
    build: v => v.startsWith('https://') ? v : `https://qmsg.zendee.cn/send/${v}`,
    extract: u => u.startsWith('https://qmsg.zendee.cn/send/') ? lastSeg(u) : u,
  },
  serverchan: {
    intro: '消息会通过「方糖」服务号推送到你的微信。需要用微信扫码登录。免费版每天推送条数有限，以官网为准。',
    steps: [
      `打开 ${A('https://sct.ftqq.com', 'sct.ftqq.com')}，点右上角「登录」，用微信扫码。`,
      '登录后进入「SendKey」页面，复制那串以 <b>SCT</b> 开头的 SendKey。',
      '进入「通道配置」，选择「方糖服务号」，按提示关注服务号（这样消息才会出现在微信里）。',
      '回到这里，把 SendKey 粘贴到下面的输入框。',
      '点「保存并发送测试」，微信收到消息即成功。',
    ],
    label: '你的 SendKey', placeholder: 'SCT 开头的一串字符',
    build: v => v.startsWith('https://') ? v : `https://sctapi.ftqq.com/${v}.send`,
    extract: u => /sctapi\.ftqq\.com\//.test(u) ? lastSeg(u).replace(/\.send$/, '') : u,
  },
  bark: {
    intro: '仅限 iPhone / iPad。消息会以系统通知的形式弹出，不用注册账号。',
    steps: [
      '在 App Store 搜索 <b>Bark</b>（图标是一个小狗/黑色背景的通知 App）并安装。',
      '打开 Bark，<b>允许通知</b>。',
      '首页会显示一条示例链接，长得像 <code>https://api.day.app/AbCdEfGh/这里改成你自己的推送内容</code>。其中 <b>AbCdEfGh</b> 那一段就是你的 KEY。',
      '点链接复制整条示例链接，直接粘贴到下面的输入框就行（我会自动取出 KEY）。',
      '点「保存并发送测试」，手机弹出通知即成功。',
    ],
    label: '示例链接或 KEY', placeholder: 'https://api.day.app/AbCdEfGh/…',
    build: v => { if (!v.startsWith('https://')) return `https://api.day.app/${v}`; const m = v.match(/^(https:\/\/[^/]+)\/([^/?#]+)/); return m ? `${m[1]}/${m[2]}` : v; },
    extract: u => u,
  },
  ntfy: {
    intro: '免费、不用注册账号，支持安卓 / iPhone / 电脑浏览器。原理是你和服务器约定一个只有你知道的「主题名」。',
    steps: [
      `安装 ntfy App：安卓在 Google Play 或 F-Droid 搜 <b>ntfy</b>，iPhone 在 App Store 搜 <b>ntfy</b>；没有手机 App 也可以用电脑打开 ${A('https://ntfy.sh/app', 'ntfy.sh/app')}。`,
      '点下面的「🎲 生成主题名」，得到一串随机的、别人猜不到的名字（别用简单的名字，不然别人也能订阅你的消息）。',
      '在 ntfy App 里点「＋」订阅主题，<b>服务器保持默认的 ntfy.sh</b>，主题名填刚才生成的那一串。',
      '点「保存并发送测试」，App 弹出通知即成功。',
    ],
    label: '主题名', placeholder: '点右边的骰子生成', dice: true,
    build: v => v.startsWith('https://') ? v : `https://ntfy.sh/${v}`,
    extract: u => u.startsWith('https://ntfy.sh/') ? lastSeg(u) : u,
  },
  webhook: {
    intro: '给会自己搭 QQ 机器人（如 NapCat / OneBot）或有自己服务器的人用。每次通知会向你的地址发一个 POST 请求，内容是 JSON：<code>{title, text, url, msg}</code>。',
    steps: ['填写你的接口完整地址（必须以 https:// 开头）。', '点「保存并发送测试」。'],
    label: '接口地址', placeholder: 'https://…',
    build: v => v, extract: u => u,
  },
};

export function randomTopic() {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  return 'quan-' + Array.from(crypto.getRandomValues(new Uint8Array(14)), b => a[b % a.length]).join('');
}
