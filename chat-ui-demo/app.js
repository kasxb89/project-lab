/* ============================================================
   聊聊演示电脑版 UI 复刻 · 纯前端演示
   所有数据均为本地示例，无后端。
   ============================================================ */

'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const escapeHTML = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));

const icon = (name, size = 18) =>
  `<svg class="icon" style="width:${size}px;height:${size}px"><use href="#i-${name}"/></svg>`;

const ME_NAME = '林小满';

/* ---------------- 头像 ---------------- */

const AVATAR_COLORS = [
  ['#F0AE7A', '#D98255'],
  ['#8CC9A8', '#59A47F'],
  ['#8FB0E8', '#5F7FC4'],
  ['#E9A0B8', '#C96F8C'],
  ['#B7A3E0', '#8C72C6'],
  ['#F2C46B', '#D9A43D'],
  ['#8BCBD8', '#56A6B8'],
  ['#C9A58C', '#A17B60'],
  ['#9FB6C9', '#7A93A8'],
  ['#D7A9D0', '#B479AC'],
];

function hashCode(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function colorFor(name) {
  const [c1, c2] = AVATAR_COLORS[hashCode(name) % AVATAR_COLORS.length];
  return `linear-gradient(135deg, ${c1}, ${c2})`;
}

const AVATAR_IMAGES = {
  林小满: 'assets/avatars/me.svg',
  林: 'assets/avatars/me.svg',
  张伟: 'assets/avatars/zhangwei.svg',
  李娜: 'assets/avatars/lina.svg',
  妈妈: 'assets/avatars/mama.svg',
  表姐: 'assets/avatars/biaojie.svg',
  老王: 'assets/avatars/laowang.svg',
  阿杰: 'assets/avatars/ajie.svg',
  徐静: 'assets/avatars/xujing.svg',
  何雨: 'assets/avatars/heyu.svg',
  刘洋: 'assets/avatars/liuyang.svg',
  高磊: 'assets/avatars/gaolei.svg',
  孙悦: 'assets/avatars/sunyue.svg',
  白露: 'assets/avatars/bailu.svg',
  陈晨: 'assets/avatars/chenchen.svg',
  陈一鸣: 'assets/avatars/chenyiming.svg',
  冯晓: 'assets/avatars/fengxiao.svg',
  王芳: 'assets/avatars/wangfang.svg',
  赵敏: 'assets/avatars/zhaomin.svg',
  周杰: 'assets/avatars/zhoujie.svg',
  小乔: 'assets/avatars/xiaoqiao.svg',
  王工: 'assets/avatars/wanggong.svg',
};

const CUSTOM_AVATARS = {};
try {
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith('chatDemoAvatar:')) {
      CUSTOM_AVATARS[key.slice('chatDemoAvatar:'.length)] = localStorage.getItem(key);
    }
  }
} catch (err) {
  /* ignore */
}

function fileTransferSVG(size = 26) {
  return `<svg viewBox="0 0 40 40" style="width:${size}px;height:${size}px;display:block" aria-hidden="true">
    <path d="M5 10.5A3.5 3.5 0 0 1 8.5 7h7.2l3 3.5H31a3.5 3.5 0 0 1 3.5 3.5V29a3.5 3.5 0 0 1-3.5 3.5H8.5A3.5 3.5 0 0 1 5 29z" fill="#ffffff"/>
    <path d="M11.5 20h12M19 15.5 23.5 20 19 24.5" fill="none" stroke="#2bb673" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function avatarHTML(name, size = 40, opts = {}) {
  if (CUSTOM_AVATARS[name]) {
    return `<div class="avatar" style="width:${size}px;height:${size}px;background-image:url('${CUSTOM_AVATARS[name]}');background-size:cover;background-position:center"></div>`;
  }

  if (opts.group) {
    const members = (opts.members || []).slice(0, 4);
    const font = Math.max(7, Math.round(size * 0.2));
    return `<div class="avatar avatar-group" style="width:${size}px;height:${size}px">${members
      .map((m) => {
        const src = AVATAR_IMAGES[m];
        if (src) {
          return `<span style="background-image:url('${src}')"></span>`;
        }
        return `<span style="background:${colorFor(m)};font-size:${font}px">${escapeHTML((m || '')[0] || '')}</span>`;
      })
      .join('')}</div>`;
  }

  if (opts.special === 'file') {
    return `<div class="avatar avatar-file" style="width:${size}px;height:${size}px">${fileTransferSVG(Math.round(size * 0.62))}</div>`;
  }

  if (opts.special === 'official') {
    return `<div class="avatar avatar-official" style="width:${size}px;height:${size}px">${icon('chat', Math.round(size * 0.48))}</div>`;
  }

  if (opts.special === 'subscription') {
    return `<div class="avatar avatar-sub" style="width:${size}px;height:${size}px">${icon('article', Math.round(size * 0.46))}</div>`;
  }

  const photo = opts.photo || AVATAR_IMAGES[name];
  if (photo) {
    return `<div class="avatar" style="width:${size}px;height:${size}px;background-image:url('${photo}');background-size:cover;background-position:center"></div>`;
  }

  return `<div class="avatar" style="width:${size}px;height:${size}px;background:${colorFor(name)};font-size:${Math.round(size * 0.42)}px">${escapeHTML(name[0])}</div>`;
}

/* ---------------- 示例图片 ---------------- */

const IMG = {
  food: 'radial-gradient(circle at 28% 22%, #ffe3b8 0%, rgba(255,227,184,0) 45%), linear-gradient(140deg, #f3b87f 0%, #dd8a5f 46%, #a94f3d 100%)',
  food2: 'radial-gradient(circle at 72% 26%, #ffd9a0 0%, rgba(255,217,160,0) 42%), linear-gradient(150deg, #e8a75f, #b8563f)',
  chart: 'linear-gradient(135deg, #e3edf6, #b0c7db 58%, #7f9bb3)',
  sky: 'linear-gradient(165deg, #9ec5e2 0%, #d9ebf5 52%, #f2dcb7 100%)',
  coffee: 'radial-gradient(circle at 35% 30%, #e8c9a0 0%, rgba(232,201,160,0) 40%), linear-gradient(140deg, #b98a63, #6f4a34)',
  flower: 'radial-gradient(circle at 60% 35%, #ffe9df 0%, rgba(255,233,223,0) 42%), linear-gradient(140deg, #f0bfa9, #cf8a77)',
  art: 'linear-gradient(140deg, #e6d7ee, #aebfe4 55%, #f3dfc5)',
  night: 'radial-gradient(circle at 70% 24%, #ffe9b0 0%, rgba(255,233,176,0) 28%), linear-gradient(160deg, #23314a, #4b6282 55%, #1b2434)',
  screenshot: 'linear-gradient(150deg, #dce6f0, #b9c8da 45%, #8fa3bb)',
};

/* ---------------- 会话数据 ---------------- */

const chats = [
  {
    id: 'zhangwei',
    name: '张伟',
    preview: '不见不散哈',
    time: '15:24',
    unread: 2,
    replies: ['好呀，三点见', '我已经到啦，靠窗的位置', '这家的拉花真的很不错'],
    messages: [
      { from: 'in', kind: 'text', text: '下午去新开的那家咖啡馆吗？' },
      { from: 'in', kind: 'image', src: 'assets/images/coffee1.svg' },
      { from: 'out', kind: 'text', text: '好啊，几点？' },
      { from: 'out', kind: 'sticker', src: 'assets/stickers/hamster.svg' },
      { from: 'in', kind: 'text', text: '三点吧，我先去占座 ☕' },
      { type: 'time', text: '15:24' },
      { from: 'in', kind: 'text', text: '不见不散哈' },
    ],
  },
  {
    id: 'product',
    name: '产品体验群',
    title: '产品体验群 (8)',
    group: true,
    members: ['阿杰', '小乔', '林', '王工'],
    replySender: '小乔',
    preview: '小乔：评审定在明早十点，可以吗？',
    time: '14:10',
    unread: 2,
    replies: ['收到，我晚点看', '好的，评审几点开始？', '没问题，我来准备一下'],
    messages: [
      { type: 'time', text: '下午 1:46' },
      { from: 'in', sender: '阿杰', kind: 'text', text: '新版原型我传到群文件了，大家有空看看' },
      { from: 'in', sender: '小乔', kind: 'text', text: '这个交互我赞同，比上一版顺手很多' },
      { from: 'out', kind: 'text', text: '今晚我把评审材料整理一下' },
      { from: 'in', sender: '阿杰', kind: 'text', text: '辛苦啦 🙏' },
      { from: 'in', sender: '王工', kind: 'image', src: 'assets/images/desk.svg' },
      { type: 'time', text: '下午 2:10' },
      { from: 'in', sender: '小乔', kind: 'text', text: '评审定在明早十点，可以吗？' },
    ],
  },
  {
    id: 'mama',
    name: '妈妈',
    preview: '路上慢点',
    time: '13:05',
    unread: 0,
    replies: ['好，路上注意安全', '那我多包点你爱吃的', '周六见～'],
    messages: [
      { type: 'time', text: '下午 12:58' },
      { from: 'in', kind: 'text', text: '周末回家吃饭吗？' },
      { from: 'out', kind: 'text', text: '回，想吃什么？' },
      { from: 'in', kind: 'text', text: '给你包饺子' },
      { from: 'in', kind: 'voice', duration: 4 },
      { from: 'out', kind: 'text', text: '好呀，周六上午到' },
      { type: 'time', text: '下午 1:05' },
      { from: 'in', kind: 'text', text: '路上慢点' },
    ],
  },
  {
    id: 'lina',
    name: '李娜',
    preview: '好的，明天见～',
    time: '11:36',
    unread: 0,
    replies: ['好呀，明天见', '别忘了带伞，明天有雨'],
    messages: [
      { type: 'time', text: '上午 11:30' },
      { from: 'in', kind: 'text', text: '明天下午的咖啡还约吗？' },
      { from: 'out', kind: 'text', text: '约！老时间' },
      { type: 'time', text: '上午 11:36' },
      { from: 'in', kind: 'text', text: '好的，明天见～' },
    ],
  },
  {
    id: 'file',
    name: '文件传输助手',
    special: 'file',
    pinned: true,
    preview: '聊聊演示电脑版文件传输助手',
    unread: 1,
    time: '9:41',
    messages: [
      { type: 'time', text: '上午 9:41' },
      { from: 'in', kind: 'text', text: '文件传输助手已连接，可以在这里发消息给自己，快速传文件。' },
    ],
  },
  {
    id: 'wechatteam',
    name: '聊聊演示团队',
    special: 'official',
    preview: '演示指南',
    time: '昨天',
    unread: 1,
    replies: ['如需帮助，可在「我 - 设置 - 帮助与反馈」中联系我们。'],
    messages: [
      { type: 'time', text: '昨天 下午 6:20' },
      {
        from: 'in',
        kind: 'text',
        text: '欢迎体验本地演示，消息仅在当前页面显示。',
      },
      { from: 'in', kind: 'text', text: '演示指南' },
    ],
  },
  {
    id: 'biaojie',
    name: '表姐',
    preview: '[图片]',
    time: '昨天',
    unread: 0,
    replies: ['哈哈，等你回来赏花', '记得带点你爱吃的点心'],
    messages: [
      { type: 'time', text: '昨天 下午 2:40' },
      { from: 'in', kind: 'image', src: 'assets/images/flower3.svg' },
      { from: 'in', kind: 'text', text: '你看，阳台上的月季开了' },
    ],
  },
  {
    id: 'sub',
    name: '订阅号消息',
    special: 'subscription',
    preview: '36氪：今日早报 · 昨夜今晨的 10 件大事',
    time: '周二',
    unread: 0,
    messages: [
      { type: 'time', text: '星期二 上午 8:02' },
      { from: 'in', kind: 'text', text: '36氪：今日早报 · 昨夜今晨的 10 件大事' },
      { from: 'in', kind: 'text', text: '早报｜AI 应用层迎来新一轮融资热潮' },
    ],
  },
  {
    id: 'laowang',
    name: '老王',
    preview: '收到',
    time: '周一',
    unread: 0,
    replies: ['好的，有问题随时说', '辛苦，明天同步'],
    messages: [
      { type: 'time', text: '星期一 下午 7:12' },
      { from: 'in', kind: 'text', text: '方案我改好了，发你邮箱了' },
      { from: 'out', kind: 'text', text: '收到，我看下' },
    ],
  },
  {
    id: 'gaolei',
    name: '高磊',
    preview: '收到，明天见',
    time: '12/08',
    unread: 0,
    replies: ['好嘞，明天见', '图纸没问题'],
    messages: [
      { type: 'time', text: '12/08 下午 5:20' },
      { from: 'in', kind: 'text', text: '图纸我发你邮箱了，明天能确认吗？' },
      { from: 'out', kind: 'text', text: '收到，明天见' },
    ],
  },
  {
    id: 'sunyue',
    name: '孙悦',
    preview: '[语音] 3″',
    time: '12/06',
    unread: 0,
    replies: ['好的呀', '我看看'],
    messages: [
      { type: 'time', text: '12/06 上午 10:02' },
      { from: 'in', kind: 'voice', duration: 3 },
      { from: 'out', kind: 'text', text: '好的，我稍后回复你' },
    ],
  },
  {
    id: 'fe',
    name: '前端开发交流群',
    title: '前端开发交流群 (36)',
    group: true,
    members: ['阿杰', '徐静', '何雨', '刘洋'],
    replySender: '阿杰',
    muted: true,
    preview: '阿杰：这个需求今天能上吗？',
    time: '周一',
    unread: 0,
    replies: ['今天能上，我盯着', '收到，我下午提测'],
    messages: [
      { type: 'time', text: '星期一 上午 10:20' },
      { from: 'in', sender: '阿杰', kind: 'text', text: '这个需求今天能上吗？' },
      { from: 'in', sender: '徐静', kind: 'text', text: '接口已经联调完了' },
      { from: 'out', kind: 'text', text: '我下午提测' },
    ],
  },
];

/* ---------------- 通讯录数据 ---------------- */

const contactGroups = [
  { letter: 'A', names: ['阿杰'] },
  { letter: 'B', names: ['白露', '表姐'] },
  { letter: 'C', names: ['陈晨', '陈一鸣'] },
  { letter: 'F', names: ['冯晓'] },
  { letter: 'G', names: ['高磊'] },
  { letter: 'H', names: ['何雨'] },
  { letter: 'L', names: ['李娜', '刘洋', '老王'] },
  { letter: 'M', names: ['妈妈'] },
  { letter: 'S', names: ['孙悦'] },
  { letter: 'W', names: ['王芳'] },
  { letter: 'X', names: ['徐静'] },
  { letter: 'Z', names: ['张伟', '赵敏', '周杰'] },
];

const contactFunctions = [
  { label: '新的朋友', icon: 'person-add', tile: 'fn-orange' },
  { label: '群聊', icon: 'group', tile: 'fn-green' },
  { label: '标签', icon: 'tag', tile: 'fn-blue' },
  { label: '公众号', icon: 'article', tile: 'fn-blue' },
];

const CONTACT_META = {
  张伟: {
    wxid: 'demo-contact',
    region: '上海',
    signature: '认真生活，好好吃饭。',
    source: '通过手机号添加',
    groups: '产品体验群、前端开发交流群',
  },
  李娜: {
    wxid: 'demo-contact',
    region: '杭州',
    signature: '看展、咖啡、发呆。',
    source: '通过群聊添加',
    groups: '产品体验群',
  },
  妈妈: {
    wxid: 'demo-contact',
    region: '苏州',
    signature: '平平安安就是福。',
    source: '通过手机号添加',
    groups: '家人群',
  },
  表姐: {
    wxid: 'demo-contact',
    region: '成都',
    signature: '种花使人快乐。',
    source: '通过手机号添加',
    groups: '家人群',
  },
  老王: {
    wxid: 'demo-contact',
    region: '北京',
    signature: '把复杂的事做简单。',
    source: '通过群聊添加',
    groups: '前端开发交流群',
  },
  阿杰: {
    wxid: 'demo-contact',
    region: '深圳',
    signature: '代码即诗。',
    source: '通过群聊添加',
    groups: '前端开发交流群、产品体验群',
  },
  徐静: {
    wxid: 'demo-contact',
    region: '上海',
    signature: '细节控，交互控。',
    source: '通过群聊添加',
    groups: '前端开发交流群',
  },
  何雨: {
    wxid: 'demo-contact',
    region: '南京',
    signature: '下雨天适合写代码。',
    source: '通过群聊添加',
    groups: '前端开发交流群',
  },
};

function getContactMeta(name) {
  if (CONTACT_META[name]) return CONTACT_META[name];
  return {
    wxid: `wxid_${hashCode(name).toString(36).slice(0, 8)}`,
    region: '上海',
    signature: '这个人很懒，什么都没有写。',
    source: '通过群聊添加',
    groups: '前端开发交流群',
  };
}

/* ---------------- 收藏数据 ---------------- */

const favorites = [
  {
    type: 'article',
    label: '文章',
    icon: 'article',
    title: '我们如何用三个月重构一个千万级产品',
    time: '昨天',
    meta: '产品复盘 · 阅读 2.3 万',
    img: 'assets/images/desk.svg',
    body:
      '三个月前，我们决定对核心产品做一次彻底的重构。\n\n'
      + '这次重构没有新增功能，目标只有一个：让每一次操作都更顺手。我们从用户访谈开始，重新梳理了信息层级，把原本散落在五个入口的能力收拢到两个。\n\n'
      + '最大的收获不是代码，而是共识。设计、研发和业务第一次在同一个白板前，把「为什么」讨论清楚。',
  },
  {
    type: 'image',
    label: '图片',
    icon: 'image',
    title: '新开的咖啡馆',
    time: '1小时前',
    meta: '来自与张伟的聊天',
    img: 'assets/images/coffee1.svg',
  },
  {
    type: 'chat',
    label: '聊天记录',
    icon: 'chat',
    title: '张伟：下午去新开的咖啡馆吗？',
    time: '3天前',
    meta: '来自与张伟的聊天',
    log: [
      { name: '张伟', text: '下午去新开的那家咖啡馆吗？' },
      { name: '我', text: '好啊，几点？' },
      { name: '张伟', text: '三点吧，我先去占座 ☕' },
      { name: '我', text: '好呀，不见不散' },
    ],
  },
];

/* ---------------- 朋友圈数据 ---------------- */

const momentPosts = [
  {
    name: '张伟',
    text: '新店的第一杯拿铁，拉花还在 ☕',
    images: [
      { src: 'assets/images/coffee1.svg' },
      { src: 'assets/images/food2.svg' },
    ],
    place: '· 梧桐区咖啡馆',
    time: '1小时前',
    likes: ['李娜', '妈妈', '阿杰'],
    comments: [
      { name: '李娜', text: '看着好香！' },
      { name: '张伟', text: '下次一起呀' },
    ],
  },
  {
    name: '李娜',
    text: '路过花店，买了一束春天。',
    images: [
      { src: 'assets/images/flower2.svg' },
      { src: 'assets/images/flower3.svg' },
    ],
    place: '· 街角花店',
    time: '3小时前',
    likes: ['张伟'],
    comments: [],
  },
  {
    name: '妈妈',
    text: '家里的月季开了，香了一整条街。',
    images: [
      { src: 'assets/images/flower4.svg' },
      { src: 'assets/images/flower1.svg' },
      { src: 'assets/images/cat1.svg' },
    ],
    time: '昨天',
    likes: ['表姐', '李娜'],
    comments: [{ name: '表姐', text: '隔着屏幕都闻到啦' }],
  },
  {
    name: '老王',
    text: '新项目终于上线，感谢每一位并肩作战的伙伴。',
    link: {
      title: '我们如何用三个月重构一个千万级产品',
      desc: '产品复盘 · 阅读 2.3 万',
      img: 'assets/images/desk.svg',
    },
    time: '昨天',
    likes: [],
    comments: [],
  },
];

const EMOJIS = [
  '😀', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂',
  '😉', '😊', '😍', '🥰', '😘', '😋', '😜', '🤪',
  '😝', '🤗', '🤭', '🤫', '🤔', '🤨', '😐', '😑',
  '😶', '😏', '😒', '🙄', '😬', '😌', '😔', '😪',
  '😴', '😷', '🤒', '🤢', '🤧', '🥵', '🥶', '😵',
  '🤯', '🤠', '🥳', '😎', '🤓', '🧐', '😕', '😟',
  '🙁', '😮', '😯', '😲', '😳', '🥺', '😨', '😰',
  '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓',
  '😩', '😫', '😤', '😡', '😠', '🤬', '😈', '💀',
  '💩', '🤡', '👻', '👽', '🤖', '😺', '😸', '😹',
  '😻', '😼', '😽', '🙀', '😿', '😾', '❤️', '👍',
  '👏', '🙏', '🎉', '🌹', '🍺', '🍲', '☕', '🌤️',
];

const MORE_ITEMS = [
  { label: '位置', icon: 'location' },
  { label: '名片', icon: 'card' },
  { label: '文件', icon: 'folder' },
  { label: '音乐', icon: 'music' },
  { label: '卡券', icon: 'ticket' },
  { label: '收藏', icon: 'star' },
];

/* ---------------- 状态 / DOM ---------------- */

const state = {
  tab: 'chats',
  chatId: 'zhangwei',
  contactName: '张伟',
  favoriteIndex: 0,
  search: '',
  pinsCollapsed: false,
  replyTimer: null,
  typingTimer: null,
  toastTimer: null,
};

const sidebarHead = $('#sidebarHead');
const sidebarSearchField = $('#sidebarSearchField');
const avatarPicker = $('#avatarPicker');
const chatInfoOverlay = $('#chatInfoOverlay');
const chatInfoAvatarEl = $('#chatInfoAvatar');
const chatInfoPresetsEl = $('#chatInfoPresets');
const chatInfoRemark = $('#chatInfoRemark');
const chatInfoTime = $('#chatInfoTime');
const chatInfoMessage = $('#chatInfoMessage');
const chatInfoChooseAvatar = $('#chatInfoChooseAvatar');
const chatInfoSave = $('#chatInfoSave');
const chatInfoClose = $('#chatInfoClose');
const chatInfoBtn = $('#chatInfoBtn');
const chatInfoBtnTop = $('#chatInfoBtnTop');
const sidebarSearch = $('#sidebarSearch');
const searchClear = $('#searchClear');
const sidebarFooter = $('#sidebarFooter');
const collapsePins = $('#collapsePins');
const sidebarList = $('#sidebarList');
const newChatBtn = $('#newChatBtn');
const newChatPopover = $('#newChatPopover');
const railBadge = $('#railBadge');

const chatView = $('#chatView');
const contactsView = $('#contactsView');
const favoritesView = $('#favoritesView');
const chatTitle = $('#chatTitle');
const chatSub = $('#chatSub');
const chatHeadAvatar = $('#chatHeadAvatar');
const messagesEl = $('#messages');
const composerInput = $('#composerInput');
const sendBtn = $('#sendBtn');
const emojiBtn = $('#emojiBtn');
const emojiPop = $('#emojiPop');
const emojiGrid = $('#emojiGrid');
const moreBtn = $('#moreBtn');
const morePop = $('#morePop');
const moreGrid = $('#moreGrid');

const contactProfile = $('#contactProfile');
const favoriteDetail = $('#favoriteDetail');

const momentsOverlay = $('#momentsOverlay');
const momentsFeed = $('#momentsFeed');
const momentsScroll = $('#momentsScroll');

const imageOverlay = $('#imageOverlay');
const lightboxImage = $('#lightboxImage');

const toastEl = $('#toast');
const contextMenuEl = $('#contextMenu');
const sidebarResizer = $('#sidebarResizer');

/* ---------------- 工具函数 ---------------- */

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1600);
}

/* ---------------- 原生窗口顶部拖动热区 ---------------- */

let titlebarReportFrame = 0;

function reportTitlebarHitAreas() {
  const bridge =
    window.webkit &&
    window.webkit.messageHandlers &&
    window.webkit.messageHandlers.titlebarHoles;
  if (!bridge) return;
  const win = document.querySelector('#wechatWindow');
  if (!win) return;
  const base = win.getBoundingClientRect();
  const holes = [];
  const nodes = document.querySelectorAll(
    '.sidebar-search-field, #chatTitle, button, input, textarea, [role="button"]'
  );
  nodes.forEach((el) => {
    if (el.hidden) return;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = rect.left - base.left;
    const y = rect.top - base.top;
    if (y >= 40 || y + rect.height <= 0) return;
    if (x + rect.width <= 0 || x >= base.width) return;
    const top = Math.max(0, y);
    const bottom = Math.min(40, y + rect.height);
    holes.push({
      x: Math.max(0, x),
      y: top,
      w: Math.min(rect.width, base.width - Math.max(0, x)),
      h: bottom - top,
    });
  });
  bridge.postMessage(holes);
}

function scheduleTitlebarReport() {
  if (titlebarReportFrame) return;
  titlebarReportFrame = requestAnimationFrame(() => {
    titlebarReportFrame = 0;
    reportTitlebarHitAreas();
  });
}

/* ---------------- 聊聊演示风格右键菜单 ---------------- */

let contextMenuActions = [];

function closeContextMenu() {
  contextMenuEl.hidden = true;
  contextMenuEl.innerHTML = '';
  contextMenuActions = [];
  scheduleTitlebarReport();
}

function showContextMenu(clientX, clientY, items) {
  if (!items || !items.length) return;
  const win = $('#wechatWindow');
  const rect = win.getBoundingClientRect();
  contextMenuActions = items;
  contextMenuEl.innerHTML = items
    .map(
      (item, index) =>
        `<button type="button" data-menu-index="${index}" class="${item.danger ? 'danger' : ''}">${escapeHTML(item.label)}</button>`
    )
    .join('');
  contextMenuEl.hidden = false;
  const menuWidth = contextMenuEl.offsetWidth;
  const menuHeight = contextMenuEl.offsetHeight;
  let left = clientX - rect.left;
  let top = clientY - rect.top;
  left = Math.max(8, Math.min(left, rect.width - menuWidth - 8));
  top = Math.max(8, Math.min(top, rect.height - menuHeight - 8));
  contextMenuEl.style.left = `${left}px`;
  contextMenuEl.style.top = `${top}px`;
  scheduleTitlebarReport();
}

function copyMessageText(text) {
  if (!text) return;
  const done = () => showToast('已复制');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => {
      fallbackCopy(text);
      done();
    });
  } else {
    fallbackCopy(text);
    done();
  }

  function fallbackCopy(value) {
    const area = document.createElement('textarea');
    area.value = value;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
    } catch (err) {
      /* ignore */
    }
    area.remove();
  }
}

function highlight(text, query) {
  if (!query) return escapeHTML(text);
  const index = text.indexOf(query);
  if (index < 0) return escapeHTML(text);
  return `${escapeHTML(text.slice(0, index))}<em>${escapeHTML(
    text.slice(index, index + query.length)
  )}</em>${escapeHTML(text.slice(index + query.length))}`;
}

function getChat(chatId) {
  return chats.find((chat) => chat.id === chatId);
}

function currentChat() {
  return getChat(state.chatId);
}

function bumpChat(chat) {
  const index = chats.indexOf(chat);
  if (index > 0) {
    chats.splice(index, 1);
    chats.unshift(chat);
  }
}

function updateRailBadge() {
  const total = chats.reduce((sum, chat) => sum + (chat.unread || 0), 0);
  if (total <= 0) {
    railBadge.hidden = true;
  } else {
    railBadge.hidden = false;
    railBadge.textContent = total > 99 ? '99+' : String(total);
  }
}

function updateRailActive() {
  $$('.rail-btn[data-tab]').forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === state.tab);
  });
}

function showView(view) {
  chatView.hidden = view !== 'chats';
  contactsView.hidden = view !== 'contacts';
  favoritesView.hidden = view !== 'favorites';
}

function resetChatSub() {
  chatSub.textContent = '';
  chatSub.classList.remove('visible');
}

function setChatSub(text) {
  if (!text) {
    resetChatSub();
    return;
  }
  chatSub.textContent = text;
  chatSub.classList.add('visible');
}

function clearReplyTimers() {
  clearTimeout(state.replyTimer);
  clearTimeout(state.typingTimer);
  state.replyTimer = null;
  state.typingTimer = null;
}

function openSearchMode() {
  sidebarSearch.focus();
  scheduleTitlebarReport();
}

function closeSearchMode() {
  sidebarSearch.value = '';
  state.search = '';
  if (searchClear) searchClear.hidden = true;
  sidebarSearch.blur();
  scheduleTitlebarReport();
}

function updatePinsControl() {
  if (!collapsePins) return;
  const label = collapsePins.querySelector('span');
  if (label) {
    label.textContent = state.pinsCollapsed ? '展开置顶聊天' : '折叠置顶聊天';
  }
  collapsePins.classList.toggle('collapsed', state.pinsCollapsed);
}

/* ---------------- 会话列表 ---------------- */

function matchesChat(chat, query) {
  if (chat.name.includes(query)) return true;
  if ((chat.preview || '').includes(query)) return true;
  return chat.messages.some(
    (message) => message.kind === 'text' && message.text.includes(query)
  );
}

function previewFor(chat, query) {
  if (!query) return chat.preview || '';
  if ((chat.preview || '').includes(query) || chat.name.includes(query)) {
    return chat.preview || '';
  }
  const message = chat.messages.find(
    (item) => item.kind === 'text' && item.text.includes(query)
  );
  if (!message) return chat.preview || '';
  return `${message.sender ? `${message.sender}：` : ''}${message.text}`;
}

function chatAvatarHTML(chat, sender, size = 40) {
  if (sender) return avatarHTML(sender, size);
  if (chat.avatar) {
    return avatarHTML(chat.name, size, { photo: chat.avatar });
  }
  if (chat.group) {
    return avatarHTML(chat.name, size, {
      group: true,
      members: chat.members,
    });
  }
  return avatarHTML(chat.name, size, { special: chat.special });
}

function chatRowHTML(chat, query) {
  const active = chat.id === state.chatId && state.tab === 'chats';
  const avatar = chatAvatarHTML(chat, null, 40);
  const muted = chat.muted
    ? `<svg class="icon mute-ic"><use href="#i-mute"/></svg>`
    : '';

  let badge = '';
  if (chat.unread > 0) {
    badge = chat.muted
      ? '<span class="avatar-badge dot"></span>'
      : `<span class="avatar-badge">${chat.unread}</span>`;
  }

  return `<button class="chat-item ${active ? 'active' : ''}" data-chat-id="${chat.id}">
    <span class="chat-avatar-wrap">${avatar}${badge}</span>
    <span class="ci-main">
      <span class="ci-top">
        <span class="ci-name">${highlight(chat.name, query)}</span>
        ${muted}
        <span class="ci-time">${escapeHTML(chat.time)}</span>
      </span>
      <span class="ci-bottom">
        <span class="ci-preview">${highlight(previewFor(chat, query), query)}</span>
      </span>
    </span>
  </button>`;
}

function renderChatList() {
  sidebarList.className = 'sidebar-list chats';
  const query = state.search.trim();
  let list = query ? chats.filter((chat) => matchesChat(chat, query)) : chats.slice();

  if (!query) {
    const pinned = list.filter((chat) => chat.pinned);
    const rest = list.filter((chat) => !chat.pinned);
    list = state.pinsCollapsed ? rest : [...pinned, ...rest];
  }

  updatePinsControl();

  if (!list.length) {
    sidebarList.innerHTML = '<div class="sidebar-empty">未找到相关聊天</div>';
    return;
  }

  sidebarList.innerHTML = list.map((chat) => chatRowHTML(chat, query)).join('');
}

/* ---------------- 通讯录列表 ---------------- */

function contactRowHTML(name, query) {
  const active = name === state.contactName;
  return `<button class="contact-item ${active ? 'active' : ''}" data-contact="${escapeHTML(name)}">
    <span class="contact-name">${highlight(name, query)}</span>
  </button>`;
}

function renderContactList() {
  sidebarList.className = 'sidebar-list contacts';
  const query = state.search.trim();
  let html = '';

  if (!query) {
    html += contactFunctions
      .map(
        (item) => `<button class="contact-fn-row" data-action="${item.label}">
          <span class="fn-tile ${item.tile}">${icon(item.icon, 17)}</span>
          <span class="contact-fn-label">${item.label}</span>
        </button>`
      )
      .join('');
  }

  contactGroups.forEach((group) => {
    const names = query
      ? group.names.filter((name) => name.includes(query))
      : group.names;
    if (!names.length) return;
    html += `<div class="letter-label">${group.letter}</div>`;
    html += names.map((name) => contactRowHTML(name, query)).join('');
  });

  sidebarList.innerHTML = html || '<div class="sidebar-empty">未找到相关联系人</div>';
}

/* ---------------- 收藏列表 ---------------- */

function renderFavoriteList() {
  sidebarList.className = 'sidebar-list favorites';
  const query = state.search.trim();
  const list = favorites
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !query || item.title.includes(query));

  if (!list.length) {
    sidebarList.innerHTML = '<div class="sidebar-empty">未找到相关收藏</div>';
    return;
  }

  sidebarList.innerHTML = list
    .map(
      ({ item, index }) => `<button class="fav-item ${index === state.favoriteIndex ? 'active' : ''}" data-fav="${index}">
        <span class="fav-tile">${icon(item.icon, 18)}</span>
        <span class="fav-main">
          <span class="fav-title">${highlight(item.title, query)}</span>
          <span class="fav-time">${escapeHTML(item.label)} · ${escapeHTML(item.time)}</span>
        </span>
      </button>`
    )
    .join('');
}

function renderSidebar() {
  if (state.tab === 'chats') renderChatList();
  else if (state.tab === 'contacts') renderContactList();
  else renderFavoriteList();
}

/* ---------------- 聊天渲染 ---------------- */

function messageHTML(message, chat, index) {
  if (message.type === 'time') {
    return `<div class="time-divider" data-msg-index="${index}" title="双击修改时间">${escapeHTML(message.text)}</div>`;
  }

  const outgoing = message.from === 'out';
  const avatar = outgoing
    ? avatarHTML(ME_NAME, 34)
    : chatAvatarHTML(chat, chat.group ? message.sender : null, 34);

  let content = '';
  if (message.kind === 'voice') {
    const width = Math.min(210, 80 + message.duration * 8);
    content = `<div class="bubble voice-bubble" style="width:${width}px">
      <span class="v-bars"><i></i><i></i><i></i></span>
      <span class="v-dur">${message.duration}″</span>
    </div>`;
  } else if (message.kind === 'image') {
    content = `<div class="bubble image">
      <div class="msg-image"><img src="${message.src}" alt="" loading="lazy"></div>
    </div>`;
  } else if (message.kind === 'sticker') {
    content = `<div class="sticker-message"><img src="${message.src}" alt="" loading="lazy"></div>`;
  } else {
    content = `<div class="bubble editable">${escapeHTML(message.text)}<button type="button" class="bubble-edit" data-edit-message="${index}" title="编辑这条消息">${icon('edit', 12)}</button></div>`;
  }

  const sender =
    !outgoing && chat.group && message.sender
      ? `<div class="msg-sender">${escapeHTML(message.sender)}</div>`
      : '';

  return `<div class="msg-row ${outgoing ? 'out' : ''}" data-msg-index="${index}">
    ${avatar}
    <div class="msg-wrap">${sender}${content}</div>
  </div>`;
}

function renderMessages(chat) {
  if (!chat.messages.length) {
    messagesEl.innerHTML =
      '<div class="chat-empty">你们已经是好友了<br>发条消息打个招呼吧</div>';
    return;
  }
  messagesEl.innerHTML = chat.messages.map((message, index) => messageHTML(message, chat, index)).join('');

  messagesEl.querySelectorAll('img').forEach((img) => {
    if (!img.complete) {
      img.addEventListener(
        'load',
        () => {
          if (state.tab === 'chats' && state.chatId === chat.id) scrollMessages(false);
        },
        { once: true }
      );
    }
  });
}

function scrollMessages(smooth = false) {
  requestAnimationFrame(() => {
    messagesEl.scrollTo({
      top: messagesEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  });
}

function renderChat(chat) {
  if (!chat) return;
  chatTitle.textContent = chat.title || chat.name;
  chatHeadAvatar.innerHTML = chatAvatarHTML(chat, null, 28);
  chatHeadAvatar.title = chat.title || chat.name;
  chatHeadAvatar.setAttribute('aria-label', chat.title || chat.name);
  resetChatSub();
  renderMessages(chat);
  scrollMessages(false);
}

function selectChat(target) {
  const chat = typeof target === 'string' ? getChat(target) : target;
  if (!chat) return;

  state.tab = 'chats';
  state.chatId = chat.id;
  closeSearchMode();
  state.search = '';
  sidebarSearch.placeholder = '搜索';
  newChatBtn.hidden = false;
  sidebarFooter.hidden = false;
  if (chat.unread) chat.unread = 0;

  clearReplyTimers();
  showView('chats');
  updateRailActive();
  updateRailBadge();
  renderSidebar();
  renderChat(chat);

  composerInput.value = '';
  updateComposer();
  emojiPop.hidden = true;
  morePop.hidden = true;
  newChatPopover.hidden = true;
  scheduleTitlebarReport();
}

function updateComposer() {
  const hasText = composerInput.value.trim().length > 0;
  sendBtn.disabled = !hasText;
  sendBtn.classList.toggle('active', hasText);
}

function sendCurrent() {
  if (state.tab !== 'chats') return;
  const chat = currentChat();
  const text = composerInput.value.trim();
  if (!chat || !text) return;

  chat.messages.push({ from: 'out', kind: 'text', text });
  chat.preview = text;
  chat.time = '刚刚';
  bumpChat(chat);

  composerInput.value = '';
  updateComposer();
  emojiPop.hidden = true;
  morePop.hidden = true;

  renderSidebar();
  updateRailBadge();
  renderMessages(chat);
  scrollMessages(true);
  composerInput.focus();
  scheduleReply(chat);
}

function lastMessagePreview(chat) {
  const last = [...chat.messages].reverse().find((message) => message.type !== 'time');
  if (!last) return '';
  let text = '';
  switch (last.kind) {
    case 'image':
      text = '[图片]';
      break;
    case 'voice':
      text = `[语音] ${last.duration}″`;
      break;
    case 'sticker':
      text = '[表情]';
      break;
    default:
      text = last.text || '';
  }
  return last.sender ? `${last.sender}：${text}` : text;
}

function refreshChatPreview(chat) {
  chat.preview = lastMessagePreview(chat);
  if (state.tab === 'chats') renderChatList();
}

function deleteMessageAt(index) {
  const chat = currentChat();
  if (!chat) return;
  chat.messages.splice(index, 1);
  renderMessages(chat);
  refreshChatPreview(chat);
  scrollMessages(false);
  showToast('消息已删除');
}

function startEditMessage(chat, index) {
  if (!chat) return;
  const message = chat.messages[index];
  if (!message || message.kind !== 'text') return;
  const row = messagesEl.querySelector(`.msg-row[data-msg-index="${index}"]`);
  if (!row || row.classList.contains('editing')) return;
  const bubble = row.querySelector('.bubble');
  if (!bubble) return;

  row.classList.add('editing');
  bubble.outerHTML = `<div class="msg-editor">
    <textarea class="msg-editor-input">${escapeHTML(message.text || '')}</textarea>
    <div class="msg-editor-actions">
      <button type="button" class="cancel" data-edit-cancel>取消</button>
      <button type="button" class="save" data-edit-save>保存</button>
    </div>
  </div>`;

  const input = row.querySelector('.msg-editor-input');
  if (input) {
    input.focus();
    input.select();
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const save = row.querySelector('[data-edit-save]');
        if (save) save.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        const cancel = row.querySelector('[data-edit-cancel]');
        if (cancel) cancel.click();
      }
    });
  }
}

function startEditRemark() {
  if (state.tab !== 'chats') return;
  const chat = currentChat();
  if (!chat || chatTitle.isContentEditable) return;

  const original = chatTitle.textContent;
  chatTitle.contentEditable = 'true';
  chatTitle.classList.add('editing-remark');
  chatTitle.focus();
  const range = document.createRange();
  range.selectNodeContents(chatTitle);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    chatTitle.removeEventListener('keydown', onKey);
    chatTitle.removeEventListener('blur', onBlur);
    chatTitle.contentEditable = 'false';
    chatTitle.classList.remove('editing-remark');

    if (!save) {
      chatTitle.textContent = original;
      return;
    }

    const text = chatTitle.textContent.replace(/\s+/g, ' ').trim();
    if (!text) {
      chatTitle.textContent = original;
      return;
    }

    chat.name = text;
    if (chat.title) chat.title = text;
    chatTitle.textContent = text;
    renderSidebar();
    scheduleTitlebarReport();
    showToast('备注已修改');
  };

  const onKey = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  };
  const onBlur = () => finish(true);

  chatTitle.addEventListener('keydown', onKey);
  chatTitle.addEventListener('blur', onBlur);
}

function startEditTime(divider) {
  if (!divider || divider.isContentEditable) return;
  const chat = currentChat();
  if (!chat) return;
  const index = Number(divider.dataset.msgIndex);
  const message = chat.messages[index];
  if (!message || message.type !== 'time') return;

  const original = divider.textContent;
  divider.contentEditable = 'true';
  divider.focus();
  const range = document.createRange();
  range.selectNodeContents(divider);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    divider.removeEventListener('keydown', onKey);
    divider.removeEventListener('blur', onBlur);
    divider.contentEditable = 'false';

    if (!save) {
      divider.textContent = original;
      return;
    }

    const text = divider.textContent.replace(/\s+/g, ' ').trim();
    if (!text) {
      divider.textContent = original;
      return;
    }

    message.text = text;
    chat.time = text;
    renderMessages(chat);
    renderSidebar();
    showToast('时间已修改');
  };

  const onKey = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  };
  const onBlur = () => finish(true);

  divider.addEventListener('keydown', onKey);
  divider.addEventListener('blur', onBlur);
}

function chooseAvatarFor(name) {
  if (!avatarPicker) return;
  avatarEditName = name;
  avatarPicker.value = '';
  avatarPicker.click();
}

let avatarEditName = null;

function applyAvatarFile(file) {
  if (!file || !avatarEditName) return;
  const name = avatarEditName;

  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      const size = 220;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const scale = Math.max(size / image.width, size / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      ctx.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
      const data = canvas.toDataURL('image/jpeg', 0.9);

      avatarEditName = null;
      setCustomAvatar(name, data);
    };
    image.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}

/* ---------------- 聊天信息 / 编辑资料 ---------------- */

let chatInfoChat = null;

const INFO_AVATARS = [
  'assets/avatars/zhangwei.svg',
  'assets/avatars/lina.svg',
  'assets/avatars/mama.svg',
  'assets/avatars/me.svg',
  'assets/avatars/sunyue.svg',
  'assets/avatars/chenchen.svg',
];

function setCustomAvatar(name, url) {
  CUSTOM_AVATARS[name] = url;
  try {
    localStorage.setItem(`chatDemoAvatar:${name}`, url);
  } catch (err) {
    /* ignore */
  }
  renderSidebar();
  const chat = currentChat();
  if (chat && chat.name === name) renderMessages(chat);
  if (state.tab === 'contacts') renderContactProfile(state.contactName);
  renderMoments();
  if (!chatInfoOverlay.hidden) renderChatInfoAvatar();
  showToast('头像已更换');
}

function renderChatInfoAvatar() {
  if (!chatInfoChat) return;
  chatInfoAvatarEl.innerHTML = chatAvatarHTML(chatInfoChat, null, 64);
}

function openChatInfo() {
  if (state.tab !== 'chats') return;
  const chat = currentChat();
  if (!chat) return;
  chatInfoChat = chat;
  chatInfoRemark.value = chat.name;
  chatInfoTime.value = chat.time || '';
  const lastText = [...chat.messages].reverse().find((message) => message.kind === 'text');
  chatInfoMessage.value = lastText ? lastText.text : '';
  chatInfoMessage.disabled = !lastText;
  chatInfoPresetsEl.innerHTML = INFO_AVATARS.map(
    (src) => `<button type="button" class="preset-avatar" data-preset="${src}" style="background-image:url('${src}')" title="使用这个头像"></button>`
  ).join('');
  renderChatInfoAvatar();
  chatInfoOverlay.hidden = false;
  emojiPop.hidden = true;
  morePop.hidden = true;
  newChatPopover.hidden = true;
}

function closeChatInfo() {
  chatInfoOverlay.hidden = true;
  chatInfoChat = null;
}

function saveChatInfo() {
  const chat = chatInfoChat;
  if (!chat) return;

  const oldName = chat.name;
  const remark = chatInfoRemark.value.trim();
  const time = chatInfoTime.value.trim();

  if (remark) {
    chat.name = remark;
    if (chat.title) chat.title = remark;
    if (oldName !== remark && CUSTOM_AVATARS[oldName]) {
      CUSTOM_AVATARS[remark] = CUSTOM_AVATARS[oldName];
      try {
        localStorage.setItem(`chatDemoAvatar:${remark}`, CUSTOM_AVATARS[oldName]);
        localStorage.removeItem(`chatDemoAvatar:${oldName}`);
      } catch (err) {
        /* ignore */
      }
      delete CUSTOM_AVATARS[oldName];
    }
  }

  if (time) {
    chat.time = time;
    const lastTime = [...chat.messages].reverse().find((message) => message.type === 'time');
    if (lastTime) lastTime.text = time;
  }

  const lastText = [...chat.messages].reverse().find((message) => message.kind === 'text');
  const messageText = chatInfoMessage.value.trim();
  if (lastText && messageText) {
    lastText.text = messageText;
  }

  chat.preview = lastMessagePreview(chat);
  renderSidebar();
  if (state.chatId === chat.id) {
    chatTitle.textContent = chat.title || chat.name;
    renderMessages(chat);
  }
  scheduleTitlebarReport();
  closeChatInfo();
  showToast('已保存');
}

function scheduleReply(chat) {
  if (!chat.replies || !chat.replies.length) return;
  clearReplyTimers();

  const isVisible = () => state.tab === 'chats' && state.chatId === chat.id;

  state.typingTimer = setTimeout(() => {
    if (isVisible()) setChatSub('对方正在输入…');
  }, 380);

  state.replyTimer = setTimeout(() => {
    const reply = chat.replies[Math.floor(Math.random() * chat.replies.length)];
    const message = { from: 'in', kind: 'text', text: reply };
    if (chat.group) message.sender = chat.replySender || '小乔';

    chat.messages.push(message);
    chat.preview = chat.group ? `${message.sender}：${reply}` : reply;
    chat.time = '刚刚';

    if (!isVisible()) chat.unread = (chat.unread || 0) + 1;

    bumpChat(chat);
    renderSidebar();
    updateRailBadge();

    if (isVisible()) {
      resetChatSub();
      renderMessages(chat);
      scrollMessages(true);
    }
  }, 1400 + Math.random() * 800);
}

/* ---------------- 通讯录详情 ---------------- */

function contactThumbnails(name) {
  const fallback = [
    { src: 'assets/images/coffee1.svg' },
    { src: 'assets/images/flower1.svg' },
    { src: 'assets/images/cat1.svg' },
  ];
  const images = [];
  momentPosts.forEach((post) => {
    if (post.name === name && post.images) images.push(...post.images);
  });
  while (images.length < 3) {
    images.push(fallback[images.length % fallback.length]);
  }
  return images.slice(0, 3);
}

function renderContactProfile(name) {
  const meta = getContactMeta(name);
  const thumbs = contactThumbnails(name)
    .map(
      (image) =>
        `<div class="mini-thumb" data-open-moments><img src="${image.src}" alt="" loading="lazy"></div>`
    )
    .join('');

  contactProfile.innerHTML = `<div class="profile-hero">
    ${avatarHTML(name, 64)}
    <div class="profile-identity">
      <h1 class="profile-name">${escapeHTML(name)}</h1>
      <div class="profile-meta">演示 ID：${escapeHTML(meta.wxid)}<br>地区：${escapeHTML(meta.region)}</div>
    </div>
    <div class="profile-actions">
      <button class="btn-primary" data-profile-message>发消息</button>
      <button class="btn-secondary" data-action="语音通话">语音通话</button>
    </div>
  </div>
  <div class="profile-section">
    <div class="section-label">备注与信息</div>
    <div class="info-row"><span class="info-label">备注</span><span>${escapeHTML(name)}</span></div>
    <div class="info-row"><span class="info-label">个性签名</span><span>${escapeHTML(meta.signature)}</span></div>
    <div class="info-row"><span class="info-label">来源</span><span>${escapeHTML(meta.source)}</span></div>
    <div class="info-row"><span class="info-label">共同群聊</span><span>${escapeHTML(meta.groups)}</span></div>
  </div>
  <div class="profile-section">
    <div class="section-label">朋友圈</div>
    <div class="moments-mini">${thumbs}</div>
  </div>`;
}

function selectContact(name) {
  state.contactName = name;
  closeSearchMode();
  newChatBtn.hidden = state.tab !== 'chats';
  sidebarFooter.hidden = state.tab !== 'chats';
  renderSidebar();
  renderContactProfile(name);
}

function ensureChat(name) {
  let chat = chats.find((item) => item.name === name);
  if (!chat) {
    chat = {
      id: `contact-${hashCode(name).toString(36)}`,
      name,
      preview: '',
      time: '刚刚',
      unread: 0,
      messages: [],
      replies: ['你好呀～', '好久不见！', '好的，晚点聊'],
    };
    chats.unshift(chat);
  }
  return chat;
}

/* ---------------- 收藏详情 ---------------- */

function renderFavorite(index) {
  if (!favorites[index]) {
    favoriteDetail.innerHTML = '<div class="favorite-empty">暂无收藏内容</div>';
    return;
  }

  state.favoriteIndex = index;
  const item = favorites[index];

  if (item.type === 'article') {
    favoriteDetail.innerHTML = `<article class="favorite-card">
      <div class="favorite-type">${escapeHTML(item.label)}收藏</div>
      <h1 class="favorite-title">${escapeHTML(item.title)}</h1>
      <div class="favorite-meta">${escapeHTML(item.meta)} · ${escapeHTML(item.time)}</div>
      <div class="favorite-cover">${item.img ? `<img src="${item.img}" alt="" loading="lazy">` : ''}</div>
      <div class="favorite-body">${escapeHTML(item.body)}</div>
      <div style="margin-top:20px">
        <button class="btn-secondary" data-action="打开原文">打开原文</button>
      </div>
    </article>`;
    return;
  }

  if (item.type === 'image') {
    favoriteDetail.innerHTML = `<article class="favorite-card">
      <div class="favorite-type">${escapeHTML(item.label)}收藏</div>
      <h1 class="favorite-title">${escapeHTML(item.title)}</h1>
      <div class="favorite-meta">${escapeHTML(item.meta)} · ${escapeHTML(item.time)}</div>
      <div class="favorite-image">${item.img ? `<img src="${item.img}" alt="" loading="lazy">` : ''}</div>
      <div class="favorite-body">这张图片被收藏在「收藏」中，可随时查看。</div>
    </article>`;
    return;
  }

  const log = item.log
    .map(
      (line) =>
        `<div class="chatlog-row"><span class="chatlog-name">${escapeHTML(line.name)}</span><span>${escapeHTML(line.text)}</span></div>`
    )
    .join('');

  favoriteDetail.innerHTML = `<article class="favorite-card">
    <div class="favorite-type">${escapeHTML(item.label)}</div>
    <h1 class="favorite-title">${escapeHTML(item.title)}</h1>
    <div class="favorite-meta">${escapeHTML(item.meta)} · ${escapeHTML(item.time)}</div>
    <div class="favorite-chatlog">${log}</div>
  </article>`;
}

/* ---------------- 朋友圈 ---------------- */

function momentHTML(post, index) {
  const liked = post.likes.includes('我');
  const hasInteractions = post.likes.length > 0 || post.comments.length > 0;

  const images = post.images
    ? `<div class="moment-images ${post.images.length === 1 ? 'single' : post.images.length === 2 ? 'two' : ''}">${post.images
        .map(
          (image) =>
            `<div class="moment-img"><img src="${image.src}" alt="" loading="lazy"></div>`
        )
        .join('')}</div>`
    : '';

  const link = post.link
    ? `<div class="moment-link">
        <div class="link-text">
          <div class="link-title">${escapeHTML(post.link.title)}</div>
          <div class="link-desc">${escapeHTML(post.link.desc)}</div>
        </div>
        <div class="link-thumb"><img src="${post.link.img}" alt="" loading="lazy"></div>
      </div>`
    : '';

  const interactions = hasInteractions
    ? `<div class="moment-interactions">
        ${
          post.likes.length
            ? `<div class="moment-likes">${icon('heart', 12)}<span class="liker-name">${post.likes
                .map((name) => escapeHTML(name))
                .join('，')}</span></div>`
            : ''
        }
        ${post.comments
          .map(
            (comment) =>
              `<div class="moment-comment"><span class="cname">${escapeHTML(comment.name)}</span>：${escapeHTML(comment.text)}</div>`
          )
          .join('')}
      </div>`
    : '';

  return `<article class="moment" data-index="${index}">
    <div class="moment-avatar">${avatarHTML(post.name, 36)}</div>
    <div class="moment-main">
      <div class="moment-name">${escapeHTML(post.name)}</div>
      ${post.text ? `<p class="moment-text">${escapeHTML(post.text)}</p>` : ''}
      ${images}
      ${link}
      ${post.place ? `<div class="moment-place">${escapeHTML(post.place)}</div>` : ''}
      <div class="moment-foot">
        <span class="moment-time">${escapeHTML(post.time)}</span>
        <button class="moment-action" data-act="toggle-actions" aria-label="互动">${icon('more', 16)}</button>
      </div>
      <div class="moment-actions" hidden>
        <button data-act="like" class="${liked ? 'liked' : ''}">${icon('heart', 14)}${liked ? '取消' : '赞'}</button>
        <button data-act="comment">${icon('comment', 14)}评论</button>
      </div>
      ${interactions}
    </div>
  </article>`;
}

function renderMoments() {
  momentsFeed.innerHTML = momentPosts.map(momentHTML).join('');
}

function openMoments() {
  renderMoments();
  momentsOverlay.hidden = false;
  momentsScroll.scrollTop = 0;
  emojiPop.hidden = true;
  morePop.hidden = true;
  newChatPopover.hidden = true;
}

function closeMoments() {
  momentsOverlay.hidden = true;
}

/* ---------------- 图片预览 ---------------- */

function openImage(src) {
  if (!src) return;
  lightboxImage.src = src;
  imageOverlay.hidden = false;
}

function closeImage() {
  imageOverlay.hidden = true;
}

/* ---------------- 标签切换 ---------------- */

function activateTab(tab) {
  if (tab === 'moments') {
    openMoments();
    return;
  }

  closeSearchMode();
  state.tab = tab;
  sidebarSearch.placeholder =
    tab === 'chats' ? '搜索' : tab === 'contacts' ? '搜索联系人' : '搜索收藏';
  newChatBtn.hidden = tab !== 'chats';
  sidebarFooter.hidden = tab !== 'chats';

  showView(tab);
  updateRailActive();
  emojiPop.hidden = true;
  morePop.hidden = true;
  newChatPopover.hidden = true;

  if (tab === 'chats') {
    const chat = currentChat();
    if (chat) {
      if (chat.unread) chat.unread = 0;
      renderChat(chat);
      updateRailBadge();
    }
  } else if (tab === 'contacts') {
    renderContactProfile(state.contactName);
  } else {
    renderFavorite(state.favoriteIndex);
  }

  renderSidebar();
  scheduleTitlebarReport();
}

/* ---------------- 初始化 ---------------- */

emojiGrid.innerHTML = EMOJIS.map(
  (emoji) => `<button type="button" data-emoji="${emoji}">${emoji}</button>`
).join('');

moreGrid.innerHTML = MORE_ITEMS.map(
  (item) => `<button type="button" class="more-item" data-more="${item.label}">
    <span class="more-tile">${icon(item.icon, 24)}</span>
    <span>${item.label}</span>
  </button>`
).join('');

renderMoments();
selectChat('zhangwei');
updateRailBadge();
updateComposer();
reportTitlebarHitAreas();
setTimeout(reportTitlebarHitAreas, 350);

/* ---------------- 事件绑定 ---------------- */

// 左侧导航
$$('.rail-btn[data-tab]').forEach((button) => {
  button.addEventListener('click', () => activateTab(button.dataset.tab));
});

$('#railAvatar').addEventListener('click', () => {
  showToast('林小满 · 演示 ID demo-user');
});

$$('.traffic').forEach((button) => {
  button.addEventListener('click', () => {
    showToast(`窗口${button.dataset.traffic}（演示）`);
  });
});

// 会话 / 通讯录 / 收藏列表
sidebarList.addEventListener('click', (event) => {
  const actionEl = event.target.closest('[data-action]');
  if (actionEl) return;

  const chatEl = event.target.closest('[data-chat-id]');
  if (chatEl) {
    selectChat(chatEl.dataset.chatId);
    return;
  }

  const contactEl = event.target.closest('[data-contact]');
  if (contactEl) {
    selectContact(contactEl.dataset.contact);
    return;
  }

  const favEl = event.target.closest('[data-fav]');
  if (favEl) {
    closeSearchMode();
    renderFavorite(Number(favEl.dataset.fav));
    renderFavoriteList();
  }
});

// 搜索
if (searchClear) {
  searchClear.addEventListener('click', () => {
    sidebarSearch.value = '';
    state.search = '';
    searchClear.hidden = true;
    renderSidebar();
    sidebarSearch.focus();
  });
}

sidebarSearch.addEventListener('input', () => {
  state.search = sidebarSearch.value;
  if (searchClear) searchClear.hidden = sidebarSearch.value.length === 0;
  renderSidebar();
});

sidebarSearch.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.stopPropagation();
    closeSearchMode();
    renderSidebar();
  }
});

// 折叠置顶
collapsePins.addEventListener('click', () => {
  state.pinsCollapsed = !state.pinsCollapsed;
  renderChatList();
});

// 新聊天菜单
newChatBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  newChatPopover.hidden = !newChatPopover.hidden;
  emojiPop.hidden = true;
  morePop.hidden = true;
});

newChatPopover.addEventListener('click', (event) => {
  if (event.target.closest('[data-action]')) newChatPopover.hidden = true;
});

// 通用动作
document.addEventListener('click', (event) => {
  const actionEl = event.target.closest('[data-action]');
  if (actionEl) {
    showToast(`${actionEl.dataset.action}（演示）`);
  }
});

document.addEventListener('click', (event) => {
  if (!newChatPopover.hidden) {
    if (!newChatPopover.contains(event.target) && !newChatBtn.contains(event.target)) {
      newChatPopover.hidden = true;
    }
  }
  if (!emojiPop.hidden) {
    if (!emojiPop.contains(event.target) && !emojiBtn.contains(event.target)) {
      emojiPop.hidden = true;
    }
  }
  if (!morePop.hidden) {
    if (!morePop.contains(event.target) && !moreBtn.contains(event.target)) {
      morePop.hidden = true;
    }
  }
});

// 聊天头部 / 输入
composerInput.addEventListener('input', updateComposer);

composerInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendCurrent();
  }
});

sendBtn.addEventListener('click', sendCurrent);

messagesEl.addEventListener('click', (event) => {
  const save = event.target.closest('[data-edit-save]');
  if (save) {
    const row = save.closest('.msg-row');
    const index = Number(row && row.dataset.msgIndex);
    const chat = currentChat();
    const input = row && row.querySelector('.msg-editor-input');
    if (chat && Number.isFinite(index) && input) {
      const text = input.value.trim();
      if (!text) {
        showToast('消息不能为空');
        input.focus();
        return;
      }
      chat.messages[index].text = text;
      renderMessages(chat);
      refreshChatPreview(chat);
      scrollMessages(false);
      showToast('消息已修改');
    }
    return;
  }

  const cancel = event.target.closest('[data-edit-cancel]');
  if (cancel) {
    const chat = currentChat();
    if (chat) renderMessages(chat);
    return;
  }

  const editButton = event.target.closest('[data-edit-message]');
  if (editButton) {
    const row = editButton.closest('.msg-row');
    const index = Number(row && row.dataset.msgIndex);
    const chat = currentChat();
    if (chat && Number.isFinite(index)) startEditMessage(chat, index);
    return;
  }

  const image = event.target.closest('.msg-image');
  if (image) {
    const img = image.querySelector('img');
    openImage(img && img.src);
    return;
  }

  const sticker = event.target.closest('.sticker-message');
  if (sticker) {
    const img = sticker.querySelector('img');
    openImage(img && img.src);
    return;
  }

  const voice = event.target.closest('.voice-bubble');
  if (voice) {
    voice.classList.add('playing');
    setTimeout(() => voice.classList.remove('playing'), 1200);
  }
});

chatTitle.addEventListener('dblclick', startEditRemark);
chatTitle.title = '双击修改备注';

messagesEl.addEventListener('dblclick', (event) => {
  const timeDivider = event.target.closest('.time-divider');
  if (timeDivider) {
    event.preventDefault();
    startEditTime(timeDivider);
    return;
  }

  const row = event.target.closest('.msg-row');
  const bubble = event.target.closest('.bubble');
  if (!row || !bubble || bubble.classList.contains('image') || bubble.classList.contains('voice-bubble')) return;
  if (row.classList.contains('editing')) return;
  const chat = currentChat();
  const index = Number(row.dataset.msgIndex);
  if (chat && Number.isFinite(index)) startEditMessage(chat, index);
});

// 表情
emojiBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  emojiPop.hidden = !emojiPop.hidden;
  morePop.hidden = true;
  newChatPopover.hidden = true;
});

emojiGrid.addEventListener('click', (event) => {
  const button = event.target.closest('[data-emoji]');
  if (!button) return;
  const emoji = button.dataset.emoji;
  const start = composerInput.selectionStart ?? composerInput.value.length;
  const end = composerInput.selectionEnd ?? composerInput.value.length;
  composerInput.setRangeText(emoji, start, end, 'end');
  composerInput.focus();
  updateComposer();
});

// 更多功能
moreBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const shouldOpen = morePop.hidden;
  morePop.hidden = !shouldOpen;
  emojiPop.hidden = true;
  newChatPopover.hidden = true;
  closeContextMenu();
});

moreGrid.addEventListener('click', (event) => {
  const item = event.target.closest('[data-more]');
  if (!item) return;
  morePop.hidden = true;
  showToast(item.dataset.more + "（演示）");
});

if (avatarPicker) {
  avatarPicker.addEventListener('change', () => {
    const file = avatarPicker.files && avatarPicker.files[0];
    applyAvatarFile(file);
  });
}

// 聊天信息 / 编辑资料
function bindChatInfoTriggers() {
  [chatInfoBtn, chatInfoBtnTop].forEach((button) => {
    if (button) button.addEventListener('click', openChatInfo);
  });
}

bindChatInfoTriggers();

if (chatInfoClose) chatInfoClose.addEventListener('click', closeChatInfo);
if (chatInfoOverlay) {
  chatInfoOverlay.addEventListener('click', (event) => {
    if (event.target === chatInfoOverlay) closeChatInfo();
  });
}
if (chatInfoChooseAvatar) {
  chatInfoChooseAvatar.addEventListener('click', () => {
    if (chatInfoChat) chooseAvatarFor(chatInfoChat.name);
  });
}
if (chatInfoPresetsEl) {
  chatInfoPresetsEl.addEventListener('click', (event) => {
    const preset = event.target.closest('[data-preset]');
    if (!preset || !chatInfoChat) return;
    setCustomAvatar(chatInfoChat.name, preset.dataset.preset);
  });
}
if (chatInfoSave) chatInfoSave.addEventListener('click', saveChatInfo);

// 通讯录详情
contactProfile.addEventListener('click', (event) => {
  if (event.target.closest('.profile-avatar')) {
    chooseAvatarFor(state.contactName);
    return;
  }
  if (event.target.closest('[data-profile-message]')) {
    const chat = ensureChat(state.contactName);
    selectChat(chat);
    return;
  }
  if (event.target.closest('[data-open-moments]')) {
    openMoments();
  }
});

// 收藏
favoriteDetail.addEventListener('click', (event) => {
  if (event.target.closest('[data-open-moments]')) openMoments();
});

// 朋友圈
momentsFeed.addEventListener('click', (event) => {
  const actionEl = event.target.closest('[data-act]');
  if (!actionEl) return;

  const article = actionEl.closest('.moment');
  if (!article) return;
  const post = momentPosts[Number(article.dataset.index)];
  if (!post) return;

  const action = actionEl.dataset.act;
  if (action === 'toggle-actions') {
    const bar = article.querySelector('.moment-actions');
    if (bar) bar.hidden = !bar.hidden;
    return;
  }

  if (action === 'like') {
    const index = post.likes.indexOf('我');
    if (index >= 0) post.likes.splice(index, 1);
    else post.likes.push('我');
    renderMoments();
    return;
  }

  if (action === 'comment') showToast('评论功能（演示）');
});

$('#momentsClose').addEventListener('click', closeMoments);
momentsOverlay.addEventListener('click', (event) => {
  if (event.target === momentsOverlay) closeMoments();
});

// 图片预览
imageOverlay.addEventListener('click', closeImage);

// 会话栏伸缩
(function setupSidebarResizer() {
  const win = $('#wechatWindow');
  if (!win || !sidebarResizer) return;
  const saved = Number(localStorage.getItem('chatDemoSidebarWidth') || '');
  if (saved >= 160 && saved <= 380) {
    win.style.setProperty('--sidebar-w', `${saved}px`);
  }

  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  const widthOf = () => {
    const raw = getComputedStyle(win).getPropertyValue('--sidebar-w').trim();
    return parseInt(raw, 10) || 206;
  };

  sidebarResizer.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startWidth = widthOf();
    sidebarResizer.classList.add('dragging');
    document.body.classList.add('resizing-sidebar');
    try {
      sidebarResizer.setPointerCapture(event.pointerId);
    } catch (err) {
      /* ignore */
    }
  });

  sidebarResizer.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const next = Math.max(160, Math.min(380, startWidth + event.clientX - startX));
    win.style.setProperty('--sidebar-w', `${next}px`);
    localStorage.setItem('chatDemoSidebarWidth', String(next));
    scheduleTitlebarReport();
  });

  const stop = () => {
    if (!dragging) return;
    dragging = false;
    sidebarResizer.classList.remove('dragging');
    document.body.classList.remove('resizing-sidebar');
    scheduleTitlebarReport();
  };
  sidebarResizer.addEventListener('pointerup', stop);
  sidebarResizer.addEventListener('pointercancel', stop);
  sidebarResizer.addEventListener('dblclick', () => {
    win.style.setProperty('--sidebar-w', '206px');
    localStorage.setItem('chatDemoSidebarWidth', '206');
  });
})();

// 右键菜单
contextMenuEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-menu-index]');
  if (!button) return;
  const item = contextMenuActions[Number(button.dataset.menuIndex)];
  closeContextMenu();
  if (item && item.action) item.action();
});

document.addEventListener('click', (event) => {
  if (!contextMenuEl.hidden && !contextMenuEl.contains(event.target)) closeContextMenu();
});

document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  closeContextMenu();

  const row = event.target.closest('.msg-row');
  if (row) {
    const index = Number(row.dataset.msgIndex);
    const chat = currentChat();
    const remove = Number.isFinite(index)
      ? () => deleteMessageAt(index)
      : () => showToast('已删除（演示）');

    const image = row.querySelector('.msg-image img');
    const sticker = row.querySelector('.sticker-message img');
    const voice = row.querySelector('.voice-bubble');
    const textBubble = row.querySelector('.bubble:not(.image):not(.voice-bubble)');

    if (image || sticker) {
      const src = (image || sticker).src;
      showContextMenu(event.clientX, event.clientY, [
        { label: '保存图片', action: () => showToast('图片已保存（演示）') },
        { label: '转发', action: () => showToast('转发（演示）') },
        { label: '收藏', action: () => showToast('已收藏（演示）') },
        { label: '打开大图', action: () => openImage(src) },
        { label: '删除', danger: true, action: remove },
      ]);
      return;
    }

    if (voice) {
      showContextMenu(event.clientX, event.clientY, [
        { label: '播放', action: () => showToast('播放语音（演示）') },
        { label: '转发', action: () => showToast('转发（演示）') },
        { label: '收藏', action: () => showToast('已收藏（演示）') },
        { label: '删除', danger: true, action: remove },
      ]);
      return;
    }

    const text = textBubble ? textBubble.textContent.trim() : '';
    showContextMenu(event.clientX, event.clientY, [
      {
        label: '编辑',
        action: () => {
          if (chat && Number.isFinite(index)) startEditMessage(chat, index);
        },
      },
      { label: '复制', action: () => copyMessageText(text) },
      { label: '转发', action: () => showToast('转发（演示）') },
      { label: '收藏', action: () => showToast('已收藏（演示）') },
      { label: '删除', danger: true, action: remove },
    ]);
    return;
  }

  const chatItem = event.target.closest('.chat-item');
  if (chatItem) {
    const chat = getChat(chatItem.dataset.chatId);
    if (!chat) return;
    showContextMenu(event.clientX, event.clientY, [
      {
        label: '标为已读',
        action: () => {
          chat.unread = 0;
          renderChatList();
          updateRailBadge();
        },
      },
      {
        label: '修改备注',
        action: () => {
          selectChat(chat);
          setTimeout(startEditRemark, 30);
        },
      },
      {
        label: '更换头像',
        action: () => chooseAvatarFor(chat.name),
      },
      {
        label: '聊天信息',
        action: () => {
          selectChat(chat);
          setTimeout(openChatInfo, 30);
        },
      },
      {
        label: chat.pinned ? '取消置顶' : '置顶聊天',
        action: () => {
          chat.pinned = !chat.pinned;
          renderSidebar();
        },
      },
      { label: '不显示聊天', danger: true, action: () => showToast('聊天已隐藏（演示）') },
    ]);
  }
});

window.addEventListener('resize', () => {
  closeContextMenu();
  scheduleTitlebarReport();
});
document.addEventListener('scroll', closeContextMenu, true);

// 键盘
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;

  if (!contextMenuEl.hidden) {
    closeContextMenu();
    return;
  }
  if (!chatInfoOverlay.hidden) {
    closeChatInfo();
    return;
  }
  if (!morePop.hidden) {
    morePop.hidden = true;
    return;
  }

  if (!imageOverlay.hidden) {
    closeImage();
    return;
  }
  if (!momentsOverlay.hidden) {
    closeMoments();
    return;
  }
  if (!emojiPop.hidden) {
    emojiPop.hidden = true;
    return;
  }
  if (!newChatPopover.hidden) {
    newChatPopover.hidden = true;
    return;
  }
  if (sidebarSearch.value) {
    closeSearchMode();
    renderSidebar();
  }
});
