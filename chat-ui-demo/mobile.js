/* ============================================================
   聊聊演示 UI 复刻 · 纯前端演示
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

const icon = (name, size = 24, extra = '') =>
  `<svg class="icon ${extra}" style="width:${size}px;height:${size}px"><use href="#i-${name}"/></svg>`;

/* ---------------- 头像 ---------------- */

const ME_NAME = '林小满';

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

function avatarHTML(name, size = 48, opts = {}) {
  if (opts.group) {
    const members = (opts.members || []).slice(0, 4);
    const font = Math.max(8, Math.round(size * 0.2));
    return `<div class="avatar avatar-group" style="width:${size}px;height:${size}px">${members
      .map(
        (m) =>
          `<span style="background:${colorFor(m)};font-size:${font}px">${escapeHTML(m)}</span>`
      )
      .join('')}</div>`;
  }

  if (opts.special === 'file') {
    return `<div class="avatar avatar-file" style="width:${size}px;height:${size}px">${icon('file', Math.round(size * 0.48))}</div>`;
  }

  if (opts.special === 'official') {
    return `<div class="avatar avatar-official" style="width:${size}px;height:${size}px">${icon('chat', Math.round(size * 0.5))}</div>`;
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
};

/* ---------------- 会话数据 ---------------- */

const chats = [
  {
    id: 'zhangwei',
    name: '张伟',
    preview: '不见不散哈',
    time: '下午 3:24',
    unread: 2,
    replies: ['好嘞，七点见！', '没问题～ 我先点好菜', '我已经到啦，在门口等你'],
    messages: [
      { type: 'time', text: '下午 2:58' },
      { from: 'in', kind: 'text', text: '在忙吗？' },
      { from: 'out', kind: 'text', text: '刚开完会，怎么啦' },
      { from: 'in', kind: 'text', text: '晚上一起吃饭吗？老地方那家川菜馆' },
      { from: 'in', kind: 'image', emoji: '🍲', bg: IMG.food },
      { from: 'out', kind: 'text', text: '行啊，几点？' },
      { from: 'in', kind: 'voice', duration: 6 },
      { from: 'in', kind: 'text', text: '七点吧，我先去占座 🍲' },
      { type: 'time', text: '下午 3:24' },
      { from: 'in', kind: 'text', text: '不见不散哈' },
    ],
  },
  {
    id: 'product',
    name: '产品体验群',
    title: '产品体验群(8)',
    group: true,
    members: ['阿杰', '小乔', '林', '王工'],
    replySender: '小乔',
    preview: '小乔：评审定在明早十点，可以吗？',
    time: '下午 2:10',
    unread: 5,
    replies: ['收到，我晚点看', '好的，评审几点开始？', '没问题，我来准备一下'],
    messages: [
      { type: 'time', text: '下午 1:46' },
      { from: 'in', sender: '阿杰', kind: 'text', text: '新版原型我传到群文件了，大家有空看看' },
      { from: 'in', sender: '小乔', kind: 'text', text: '这个交互我赞同，比上一版顺手很多' },
      { from: 'out', kind: 'text', text: '今晚我把评审材料整理一下' },
      { from: 'in', sender: '阿杰', kind: 'text', text: '辛苦啦 🙏' },
      { from: 'in', sender: '王工', kind: 'image', emoji: '📊', bg: IMG.chart },
      { type: 'time', text: '下午 2:10' },
      { from: 'in', sender: '小乔', kind: 'text', text: '评审定在明早十点，可以吗？' },
    ],
  },
  {
    id: 'mama',
    name: '妈妈',
    preview: '路上慢点',
    time: '下午 1:05',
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
    time: '上午 11:36',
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
    preview: '聊聊演示电脑版文件传输助手',
    time: '上午 9:41',
    unread: 0,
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
      { from: 'in', kind: 'image', emoji: '🌼', bg: IMG.flower },
      { from: 'in', kind: 'text', text: '你看，阳台上的月季开了' },
    ],
  },
  {
    id: 'sub',
    name: '订阅号消息',
    preview: '36氪：今日早报 · 昨夜今晨的 10 件大事',
    time: '星期二',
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
    time: '星期一',
    unread: 0,
    replies: ['好的，有问题随时说', '辛苦，明天同步'],
    messages: [
      { type: 'time', text: '星期一 下午 7:12' },
      { from: 'in', kind: 'text', text: '方案我改好了，发你邮箱了' },
      { from: 'out', kind: 'text', text: '收到，我看下' },
    ],
  },
  {
    id: 'fe',
    name: '前端开发交流群',
    title: '前端开发交流群(36)',
    group: true,
    members: ['阿杰', '徐静', '何雨', '刘洋'],
    replySender: '阿杰',
    muted: true,
    preview: '阿杰：这个需求今天能上吗？',
    time: '星期一',
    unread: 3,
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
  { label: '新的朋友', icon: 'person-add', tile: 'tile-orange' },
  { label: '群聊', icon: 'group', tile: 'tile-green' },
  { label: '标签', icon: 'tag', tile: 'tile-blue' },
  { label: '公众号', icon: 'article', tile: 'tile-blue' },
];

/* ---------------- 朋友圈数据 ---------------- */

const momentPosts = [
  {
    name: '张伟',
    text: '加班到现在，唯有美食不可辜负 🍲',
    images: [
      { bg: IMG.food, emoji: '🍲' },
      { bg: IMG.food2, emoji: '🥘' },
    ],
    place: '· 老地方川菜馆',
    time: '1小时前',
    likes: ['李娜', '妈妈', '阿杰'],
    comments: [
      { name: '李娜', text: '看着好香！' },
      { name: '张伟', text: '下次一起呀' },
    ],
  },
  {
    name: '李娜',
    text: '周末去看了新展，光影特别温柔。',
    images: [{ bg: IMG.art, emoji: '🖼️' }],
    place: '· 西岸美术馆',
    time: '3小时前',
    likes: ['张伟'],
    comments: [],
  },
  {
    name: '妈妈',
    text: '家里的桂花开了，香了一整条街。',
    images: [
      { bg: IMG.flower, emoji: '🌼' },
      { bg: IMG.coffee, emoji: '☕' },
      { bg: IMG.sky, emoji: '🌤️' },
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
      bg: 'linear-gradient(135deg,#8fa8c8,#4f6b8f)',
      emoji: '📄',
    },
    time: '昨天',
    likes: [],
    comments: [],
  },
];

/* ---------------- Emoji / 更多面板 ---------------- */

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

const PLUS_ITEMS = [
  { label: '照片', icon: 'image' },
  { label: '拍摄', icon: 'camera' },
  { label: '视频通话', icon: 'video' },
  { label: '位置', icon: 'location' },
  { label: '语音输入', icon: 'voice' },
  { label: '收藏', icon: 'star' },
];

const PHOTO_PRESETS = [
  { bg: IMG.sky, emoji: '🌄' },
  { bg: IMG.coffee, emoji: '☕' },
  { bg: IMG.art, emoji: '🎨' },
  { bg: IMG.flower, emoji: '🌷' },
];

/* ---------------- 状态 / DOM ---------------- */

const state = {
  tab: 'chats',
  chat: null,
  voiceMode: false,
  replyTimer: null,
  typingTimer: null,
  toastTimer: null,
};

const phoneEl = $('#phone');
const chatListEl = $('#chatList');
const contactsBodyEl = $('#contactsBody');
const letterIndexEl = $('#letterIndex');
const discoverPageEl = $('#page-discover');
const mePageEl = $('#page-me');
const tabBadgeEl = $('#tabBadge');
const plusPopoverEl = $('#plusPopover');
const toastEl = $('#toast');

const chatScreenEl = $('#chatScreen');
const msgListEl = $('#msgList');
const chatTitleEl = $('#chatTitle');
const chatTitleWrapEl = $('#chatTitleWrap');
const chatInputEl = $('#chatInput');
const holdTalkEl = $('#holdTalk');
const sendBtnEl = $('#sendBtn');
const plusToggleEl = $('#plusToggle');
const voiceToggleEl = $('#voiceToggle');
const emojiToggleEl = $('#emojiToggle');
const emojiPanelEl = $('#emojiPanel');
const plusPanelEl = $('#plusPanel');
const emojiGridEl = $('#emojiGrid');
const plusGridEl = $('#plusGrid');

const momentsScreenEl = $('#momentsScreen');
const momentsFeedEl = $('#momentsFeed');

const searchScreenEl = $('#searchScreen');
const searchInputEl = $('#searchInput');
const searchSuggestEl = $('#searchSuggest');
const searchResultsEl = $('#searchResults');

/* ---------------- 通用交互 ---------------- */

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1700);
}

function openChatById(chatId) {
  const chat = chats.find((item) => item.id === chatId);
  if (chat) openChat(chat);
}

/* ---------------- 会话列表 ---------------- */

function chatRowHTML(chat) {
  let avatar;
  if (chat.group) {
    avatar = avatarHTML(chat.name, 48, { group: true, members: chat.members.map((n) => n[0]) });
  } else {
    avatar = avatarHTML(chat.name, 48, { special: chat.special });
  }

  const mute = chat.muted
    ? `<svg class="icon mute-ic"><use href="#i-mute"/></svg>`
    : '';

  let badge = '';
  if (chat.unread > 0) {
    badge = chat.muted
      ? '<span class="badge badge-dot"></span>'
      : `<span class="badge">${chat.unread}</span>`;
  }

  return `<button class="chat-row" data-chat-id="${chat.id}">
    ${avatar}
    <span class="chat-main">
      <span class="chat-top">
        <span class="chat-name">${escapeHTML(chat.name)}</span>
        ${mute}
        <span class="chat-time">${escapeHTML(chat.time)}</span>
      </span>
      <span class="chat-bottom">
        <span class="chat-preview">${escapeHTML(chat.preview)}</span>
        ${badge}
      </span>
    </span>
  </button>`;
}

function renderChatList() {
  chatListEl.innerHTML = `<div class="chat-list">${chats.map(chatRowHTML).join('')}</div>`;
}

function updateTabBadge() {
  const total = chats.reduce((sum, chat) => sum + (chat.unread || 0), 0);
  if (total <= 0) {
    tabBadgeEl.classList.add('is-hidden');
  } else {
    tabBadgeEl.classList.remove('is-hidden');
    tabBadgeEl.textContent = total > 99 ? '99+' : String(total);
  }
}

function bumpChat(chat) {
  const index = chats.indexOf(chat);
  if (index > 0) {
    chats.splice(index, 1);
    chats.unshift(chat);
  }
}

/* ---------------- 聊天页 ---------------- */

function chatAvatarHTML(chat, size, sender) {
  if (sender) return avatarHTML(sender, size);
  if (chat.group) {
    return avatarHTML(chat.name, size, { group: true, members: chat.members.map((n) => n[0]) });
  }
  return avatarHTML(chat.name, size, { special: chat.special });
}

function messageHTML(message, chat) {
  if (message.type === 'time') {
    return `<div class="msg-time">${escapeHTML(message.text)}</div>`;
  }

  const outgoing = message.from === 'out';
  const avatar = outgoing
    ? avatarHTML(ME_NAME, 40)
    : chatAvatarHTML(chat, 40, chat.group ? message.sender : null);

  let content = '';
  if (message.kind === 'voice') {
    const width = Math.min(210, 82 + message.duration * 9);
    content = `<div class="msg-bubble voice-bubble" style="width:${width}px">
      <span class="v-bars"><i></i><i></i><i></i></span>
      <span class="v-dur">${message.duration}″</span>
    </div>`;
  } else if (message.kind === 'image') {
    content = `<div class="msg-bubble image">
      <div class="msg-image" style="background:${message.bg}"><span>${message.emoji || ''}</span></div>
    </div>`;
  } else {
    content = `<div class="msg-bubble">${escapeHTML(message.text)}</div>`;
  }

  const sender =
    !outgoing && chat.group && message.sender
      ? `<div class="msg-sender">${escapeHTML(message.sender)}</div>`
      : '';

  return `<div class="msg-row ${outgoing ? 'out' : 'in'}">
    ${avatar}
    <div class="msg-body">${sender}${content}</div>
  </div>`;
}

function renderMessages(chat) {
  msgListEl.innerHTML = chat.messages.map((message) => messageHTML(message, chat)).join('');
}

function scrollMessages(smooth = false) {
  requestAnimationFrame(() => {
    msgListEl.scrollTo({
      top: msgListEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  });
}

function clearReplyTimers() {
  clearTimeout(state.replyTimer);
  clearTimeout(state.typingTimer);
  state.replyTimer = null;
  state.typingTimer = null;
}

function openChat(chat) {
  clearReplyTimers();
  state.chat = chat;

  if (chat.unread) {
    chat.unread = 0;
    renderChatList();
    updateTabBadge();
  }

  chatTitleEl.textContent = chat.title || chat.name;
  chatTitleWrapEl.classList.remove('typing');
  closePanels();
  setVoiceMode(false);
  chatInputEl.value = '';
  autoGrow();
  renderMessages(chat);

  chatScreenEl.classList.add('open');
  chatScreenEl.setAttribute('aria-hidden', 'false');
  scrollMessages(false);
}

function closeChat() {
  clearReplyTimers();
  state.chat = null;
  chatTitleWrapEl.classList.remove('typing');
  closePanels();
  chatScreenEl.classList.remove('open');
  chatScreenEl.setAttribute('aria-hidden', 'true');
}

function setVoiceMode(on) {
  state.voiceMode = on;
  chatInputEl.classList.toggle('is-hidden', on);
  holdTalkEl.classList.toggle('is-hidden', !on);
  voiceToggleEl.innerHTML = icon(on ? 'keyboard' : 'voice', 26);
  voiceToggleEl.setAttribute('aria-label', on ? '键盘' : '语音');
  if (on) closePanels();
  updateComposer();
}

function updateComposer() {
  const hasText = !state.voiceMode && chatInputEl.value.trim().length > 0;
  sendBtnEl.classList.toggle('is-hidden', !hasText);
  plusToggleEl.classList.toggle('is-hidden', hasText);
}

function autoGrow() {
  chatInputEl.style.height = 'auto';
  chatInputEl.style.height = `${Math.min(104, Math.max(38, chatInputEl.scrollHeight))}px`;
  updateComposer();
}

function closePanels() {
  emojiPanelEl.classList.remove('open');
  plusPanelEl.classList.remove('open');
}

function togglePanel(which) {
  const shouldOpenEmoji =
    which === 'emoji' && !emojiPanelEl.classList.contains('open');
  const shouldOpenPlus = which === 'plus' && !plusPanelEl.classList.contains('open');

  emojiPanelEl.classList.toggle('open', shouldOpenEmoji);
  plusPanelEl.classList.toggle('open', shouldOpenPlus);

  if (shouldOpenEmoji || shouldOpenPlus) {
    chatInputEl.blur();
    setTimeout(() => scrollMessages(true), 80);
  }
}

function sendMessage(kind, payload) {
  const chat = state.chat;
  if (!chat) return;

  let message;
  if (kind === 'voice') {
    message = { from: 'out', kind: 'voice', duration: payload };
    chat.preview = `[语音] ${payload}″`;
  } else if (kind === 'image') {
    message = { from: 'out', kind: 'image', bg: payload.bg, emoji: payload.emoji };
    chat.preview = '[图片]';
  } else {
    message = { from: 'out', kind: 'text', text: payload };
    chat.preview = payload;
  }

  chat.messages.push(message);
  chat.time = '刚刚';
  bumpChat(chat);
  renderChatList();
  updateTabBadge();
  renderMessages(chat);
  setTimeout(() => scrollMessages(true), 30);
  scheduleReply(chat);
}

function scheduleReply(chat) {
  if (!chat.replies || chat.replies.length === 0) return;
  clearReplyTimers();

  state.typingTimer = setTimeout(() => {
    if (state.chat === chat) {
      chatTitleWrapEl.classList.add('typing');
    }
  }, 420);

  const delay = 1500 + Math.random() * 900;
  state.replyTimer = setTimeout(() => {
    const reply = chat.replies[Math.floor(Math.random() * chat.replies.length)];
    const message = { from: 'in', kind: 'text', text: reply };
    if (chat.group) message.sender = chat.replySender || '小乔';

    chat.messages.push(message);
    chat.preview = chat.group ? `${message.sender}：${reply}` : reply;
    chat.time = '刚刚';

    if (state.chat !== chat) {
      chat.unread = (chat.unread || 0) + 1;
    }

    bumpChat(chat);
    renderChatList();
    updateTabBadge();

    if (state.chat === chat) {
      chatTitleWrapEl.classList.remove('typing');
      renderMessages(chat);
      setTimeout(() => scrollMessages(true), 30);
    }
  }, delay);
}

function sendText() {
  const text = chatInputEl.value.trim();
  if (!text || !state.chat) return;
  sendMessage('text', text);
  chatInputEl.value = '';
  autoGrow();
  closePanels();
  chatInputEl.focus();
}

/* ---------------- 通讯录 ---------------- */

function renderContacts() {
  let html = '<div class="fn-block">';
  html += contactFunctions
    .map(
      (item) => `<button class="cell fn" data-action="${item.label}">
        <span class="tile tile-lg ${item.tile}">${icon(item.icon, 23)}</span>
        <span class="cell-label">${item.label}</span>
        <svg class="chev"><use href="#i-chevron"/></svg>
      </button>`
    )
    .join('');
  html += '</div><div class="section-gap"></div>';

  contactGroups.forEach((group) => {
    html += `<div class="letter-head" data-letter="${group.letter}">${group.letter}</div>`;
    html += group.names
      .map(
        (name) => `<button class="cell contact" data-contact="${escapeHTML(name)}">
          <span class="cell-label">${escapeHTML(name)}</span>
        </button>`
      )
      .join('');
  });

  contactsBodyEl.innerHTML = html;
  renderLetterIndex();
}

function renderLetterIndex() {
  const letters = contactGroups
    .map((group) => `<button type="button" data-letter="${group.letter}">${group.letter}</button>`)
    .join('');
  letterIndexEl.innerHTML = `<button type="button" class="idx-search" data-index-search aria-label="搜索">${icon('search', 13)}</button>${letters}`;
}

/* ---------------- 朋友圈 ---------------- */

function momentHTML(post, index) {
  const avatar = avatarHTML(post.name, 40);

  const images = post.images
    ? `<div class="moment-images ${post.images.length === 1 ? 'single' : ''}">${post.images
        .map(
          (img) =>
            `<div class="moment-img" style="background:${img.bg}"><span>${img.emoji || ''}</span></div>`
        )
        .join('')}</div>`
    : '';

  const link = post.link
    ? `<div class="moment-link">
        <div class="link-text">
          <div class="link-title">${escapeHTML(post.link.title)}</div>
          <div class="link-desc">${escapeHTML(post.link.desc)}</div>
        </div>
        <div class="link-thumb" style="background:${post.link.bg}"><span>${post.link.emoji || ''}</span></div>
      </div>`
    : '';

  const place = post.place ? `<div class="moment-place">${escapeHTML(post.place)}</div>` : '';

  const liked = post.likes.includes('我');
  const hasInteractions = post.likes.length > 0 || post.comments.length > 0;

  const interactions = hasInteractions
    ? `<div class="moment-interactions">
        ${
          post.likes.length
            ? `<div class="moment-likes">${icon('heart', 13)}<span class="liker-name">${post.likes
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
    <div class="moment-avatar">${avatar}</div>
    <div class="moment-main">
      <div class="moment-name">${escapeHTML(post.name)}</div>
      ${post.text ? `<p class="moment-text">${escapeHTML(post.text)}</p>` : ''}
      ${images}
      ${link}
      ${place}
      <div class="moment-foot">
        <span class="moment-time">${escapeHTML(post.time)}</span>
        <button type="button" class="moment-action" data-act="toggle-actions" aria-label="互动">
          ${icon('more', 17)}
        </button>
      </div>
      <div class="moment-actions" hidden>
        <button type="button" data-act="like" class="${liked ? 'liked' : ''}">
          ${icon('heart', 15)}${liked ? '取消' : '赞'}
        </button>
        <button type="button" data-act="comment">${icon('comment', 15)}评论</button>
      </div>
      ${interactions}
    </div>
  </article>`;
}

function renderMoments() {
  momentsFeedEl.innerHTML = momentPosts.map(momentHTML).join('');
}

function openMoments() {
  phoneEl.classList.add('light-status');
  momentsScreenEl.classList.add('open');
  momentsScreenEl.setAttribute('aria-hidden', 'false');
}

function closeMoments() {
  momentsScreenEl.classList.remove('open');
  momentsScreenEl.setAttribute('aria-hidden', 'true');
  phoneEl.classList.remove('light-status');
}

/* ---------------- 搜索 ---------------- */

function openSearch() {
  searchScreenEl.classList.add('open');
  searchScreenEl.setAttribute('aria-hidden', 'false');
  searchInputEl.value = '';
  searchSuggestEl.hidden = false;
  searchResultsEl.hidden = true;
  searchResultsEl.innerHTML = '';
  setTimeout(() => searchInputEl.focus(), 330);
}

function closeSearch() {
  searchScreenEl.classList.remove('open');
  searchScreenEl.setAttribute('aria-hidden', 'true');
  searchInputEl.blur();
}

function highlight(text, query) {
  const index = text.indexOf(query);
  if (index < 0) return escapeHTML(text);
  return `${escapeHTML(text.slice(0, index))}<em>${escapeHTML(
    text.slice(index, index + query.length)
  )}</em>${escapeHTML(text.slice(index + query.length))}`;
}

function searchSnippet(chat, query) {
  if (chat.name.includes(query) || (chat.preview || '').includes(query)) {
    return chat.preview || '';
  }
  const match = chat.messages.find(
    (message) => message.kind === 'text' && message.text.includes(query)
  );
  if (!match) return chat.preview || '';
  return `${match.sender ? `${match.sender}：` : ''}${match.text}`;
}

function matchesQuery(chat, query) {
  if (chat.name.includes(query)) return true;
  if ((chat.preview || '').includes(query)) return true;
  return chat.messages.some(
    (message) => message.kind === 'text' && message.text.includes(query)
  );
}

function runSearch(rawQuery) {
  const query = rawQuery.trim();
  if (!query) {
    searchSuggestEl.hidden = false;
    searchResultsEl.hidden = true;
    searchResultsEl.innerHTML = '';
    return;
  }

  searchSuggestEl.hidden = true;
  searchResultsEl.hidden = false;

  const chatMatches = chats.filter((chat) => matchesQuery(chat, query));

  const allNames = contactGroups.flatMap((group) => group.names);
  const contactMatches = allNames.filter(
    (name) => name.includes(query) && !chatMatches.some((chat) => chat.name === name)
  );

  let html = '';

  if (chatMatches.length) {
    html += '<div class="result-group-title">聊天记录</div>';
    html += chatMatches
      .map((chat) => {
        let avatar;
        if (chat.group) {
          avatar = avatarHTML(chat.name, 42, {
            group: true,
            members: chat.members.map((n) => n[0]),
          });
        } else {
          avatar = avatarHTML(chat.name, 42, { special: chat.special });
        }
        return `<button class="result-row" data-chat-id="${chat.id}">
          ${avatar}
          <span class="result-text">
            <span class="result-name">${highlight(chat.name, query)}</span>
            <span class="result-sub">${highlight(searchSnippet(chat, query), query)}</span>
          </span>
        </button>`;
      })
      .join('');
  }

  if (contactMatches.length) {
    html += '<div class="result-group-title">联系人</div>';
    html += contactMatches
      .map(
        (name) => `<button class="result-row" data-contact="${escapeHTML(name)}">
          ${avatarHTML(name, 42)}
          <span class="result-text">
            <span class="result-name">${highlight(name, query)}</span>
            <span class="result-sub">联系人</span>
          </span>
        </button>`
      )
      .join('');
  }

  if (!html) {
    html = '<div class="search-empty">无搜索结果</div>';
  }

  searchResultsEl.innerHTML = html;
}

/* ---------------- 标签切换 ---------------- */

function closePopover() {
  plusPopoverEl.classList.remove('open');
}

function setTab(tab) {
  state.tab = tab;
  closePopover();
  $$('.tab-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === tab);
  });
  $$('.tab-page').forEach((page) => {
    page.classList.toggle('active', page.dataset.page === tab);
  });
}

/* ---------------- 初始渲染 ---------------- */

renderChatList();
renderContacts();
renderMoments();
updateTabBadge();

emojiGridEl.innerHTML = EMOJIS.map(
  (emoji) => `<button type="button" data-emoji="${emoji}">${emoji}</button>`
).join('');

plusGridEl.innerHTML = PLUS_ITEMS.map(
  (item) => `<button type="button" class="plus-item" data-plus="${item.label}">
    <span class="plus-tile">${icon(item.icon, 27)}</span>
    <span>${item.label}</span>
  </button>`
).join('');

/* ---------------- 事件绑定 ---------------- */

// 标签栏
$$('.tab-item').forEach((button) => {
  button.addEventListener('click', () => setTab(button.dataset.tab));
});

// 会话列表
chatListEl.addEventListener('click', (event) => {
  const row = event.target.closest('.chat-row');
  if (row) openChatById(row.dataset.chatId);
});

// 顶部搜索 / 加号
$('#btnSearch').addEventListener('click', openSearch);
$('#searchEntry').addEventListener('click', openSearch);
$('#searchEntryContacts').addEventListener('click', openSearch);
$('#btnAddFriend').addEventListener('click', () => showToast('添加朋友（演示）'));

$('#btnPlus').addEventListener('click', (event) => {
  event.stopPropagation();
  plusPopoverEl.classList.toggle('open');
});

plusPopoverEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  showToast(`${button.dataset.action}（演示）`);
  closePopover();
});

document.addEventListener('click', (event) => {
  if (!plusPopoverEl.classList.contains('open')) return;
  if (plusPopoverEl.contains(event.target) || event.target.closest('#btnPlus')) return;
  closePopover();
});

// 通讯录
contactsBodyEl.addEventListener('click', (event) => {
  const cell = event.target.closest('.cell');
  if (!cell) return;

  if (cell.dataset.action) {
    showToast(`${cell.dataset.action}（演示）`);
    return;
  }

  const name = cell.dataset.contact;
  if (!name) return;

  const chat = chats.find((item) => item.name === name);
  if (chat) {
    openChat(chat);
  } else {
    showToast(`${name} 的个人资料（演示）`);
  }
});

letterIndexEl.addEventListener('click', (event) => {
  const searchButton = event.target.closest('[data-index-search]');
  if (searchButton) {
    openSearch();
    return;
  }
  const button = event.target.closest('[data-letter]');
  if (!button) return;
  const target = contactsBodyEl.querySelector(
    `.letter-head[data-letter="${button.dataset.letter}"]`
  );
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// 发现
discoverPageEl.addEventListener('click', (event) => {
  if (event.target.closest('[data-open-moments]')) {
    openMoments();
    return;
  }
  const item = event.target.closest('[data-action]');
  if (item) showToast(`${item.dataset.action}（演示）`);
});

// 我
mePageEl.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]');
  if (!item) return;
  if (item.dataset.action === '朋友圈') {
    openMoments();
    return;
  }
  showToast(`${item.dataset.action}（演示）`);
});

// 聊天页
$('#chatBack').addEventListener('click', closeChat);
$('#chatMore').addEventListener('click', () => showToast('聊天信息（演示）'));

msgListEl.addEventListener('click', (event) => {
  const image = event.target.closest('.msg-image');
  if (image) {
    showToast('查看大图（演示）');
    return;
  }

  const voice = event.target.closest('.voice-bubble');
  if (voice) {
    voice.classList.add('playing');
    setTimeout(() => voice.classList.remove('playing'), 1300);
    return;
  }

  closePanels();
});

chatInputEl.addEventListener('input', autoGrow);
chatInputEl.addEventListener('focus', closePanels);

chatInputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendText();
  }
});

sendBtnEl.addEventListener('click', sendText);

voiceToggleEl.addEventListener('click', () => {
  setVoiceMode(!state.voiceMode);
  if (!state.voiceMode) setTimeout(() => chatInputEl.focus(), 0);
});

holdTalkEl.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  holdTalkEl.dataset.start = String(Date.now());
  holdTalkEl.classList.add('recording');
  holdTalkEl.textContent = '松开 发送';
  try {
    holdTalkEl.setPointerCapture(event.pointerId);
  } catch (err) {
    /* ignore */
  }
});

function finishHold() {
  if (!holdTalkEl.classList.contains('recording')) return;
  const start = Number(holdTalkEl.dataset.start || Date.now());
  const elapsed = Date.now() - start;
  holdTalkEl.classList.remove('recording');
  holdTalkEl.textContent = '按住 说话';

  if (elapsed < 350) {
    showToast('说话时间太短');
    return;
  }

  const duration = Math.max(1, Math.min(10, Math.round(elapsed / 1000)));
  sendMessage('voice', duration);
}

holdTalkEl.addEventListener('pointerup', finishHold);
holdTalkEl.addEventListener('pointercancel', finishHold);

emojiToggleEl.addEventListener('click', () => togglePanel('emoji'));
plusToggleEl.addEventListener('click', () => togglePanel('plus'));

emojiGridEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-emoji]');
  if (!button) return;
  chatInputEl.value += button.dataset.emoji;
  autoGrow();
});

plusGridEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-plus]');
  if (!button) return;
  const label = button.dataset.plus;

  if (label === '照片') {
    const preset = PHOTO_PRESETS[Math.floor(Math.random() * PHOTO_PRESETS.length)];
    sendMessage('image', preset);
    closePanels();
    return;
  }

  if (label === '语音输入') {
    setVoiceMode(true);
    closePanels();
    return;
  }

  showToast(`${label}（演示）`);
});

// 朋友圈
$('#momentsBack').addEventListener('click', closeMoments);
$('#momentsCamera').addEventListener('click', () => showToast('拍摄（演示）'));

momentsFeedEl.addEventListener('click', (event) => {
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
    if (index >= 0) {
      post.likes.splice(index, 1);
    } else {
      post.likes.push('我');
    }
    renderMoments();
    return;
  }

  if (action === 'comment') {
    showToast('评论功能（演示）');
  }
});

// 搜索
searchInputEl.addEventListener('input', () => runSearch(searchInputEl.value));
$('#searchCancel').addEventListener('click', closeSearch);

searchSuggestEl.addEventListener('click', (event) => {
  const category = event.target.closest('[data-cat]');
  if (category) {
    showToast(`搜索${category.dataset.cat}（演示）`);
    return;
  }

  const recent = event.target.closest('[data-query]');
  if (recent) {
    searchInputEl.value = recent.dataset.query;
    runSearch(recent.dataset.query);
    searchInputEl.focus();
  }
});

searchResultsEl.addEventListener('click', (event) => {
  const chatRow = event.target.closest('[data-chat-id]');
  if (chatRow) {
    closeSearch();
    setTimeout(() => openChatById(chatRow.dataset.chatId), 90);
    return;
  }

  const contactRow = event.target.closest('[data-contact]');
  if (contactRow) {
    const chat = chats.find((item) => item.name === contactRow.dataset.contact);
    closeSearch();
    if (chat) {
      setTimeout(() => openChat(chat), 90);
    } else {
      setTimeout(() => showToast(`${contactRow.dataset.contact} 的个人资料（演示）`), 120);
    }
  }
});

// 键盘 Esc
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (plusPopoverEl.classList.contains('open')) {
    closePopover();
    return;
  }
  if (searchScreenEl.classList.contains('open')) {
    closeSearch();
    return;
  }
  if (chatScreenEl.classList.contains('open')) {
    closeChat();
    return;
  }
  if (momentsScreenEl.classList.contains('open')) {
    closeMoments();
  }
});
