import { getMotionPreference } from '../../lib/motion';
import { policiesReady } from '../../config';
import { getAuth, configurationError } from '../../lib/runtime';

Page({
  data:{reduceMotion:getMotionPreference(wx),
    mode: 'wechat' as 'wechat' | 'existing', channel: 'phone' as 'phone' | 'email',
    agreed: false, legalReady: policiesReady(), wechatConfigured: false, otpConfigured: false,
    checking: true, busy: false, error: configurationError(), destination: '', code: '', challengeId: '',
    sending: false, seconds: 0,
  },
  unsubscribe: undefined as (() => void) | undefined,
  timer: undefined as number | undefined,
  deadline: 0,
  onLoad() {
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.unsubscribe = getAuth().subscribe(state => this.setData({ busy: state.busy, checking: state.checking || !state.initialized,
      wechatConfigured: state.wechatConfigured, otpConfigured: state.otpConfigured, error: state.error }));
    if (!getAuth().snapshot().initialized) void getAuth().restore();
  },
  onShow() {this.setData({reduceMotion:getMotionPreference(wx)}); this.startCountdown(); },
  onHide() { if (this.timer !== undefined) clearInterval(this.timer); this.timer = undefined; },
  onUnload() { this.unsubscribe?.(); this.onHide(); },
  startCountdown() {
    if (this.timer !== undefined) clearInterval(this.timer);
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000));
      this.setData({ seconds });
      if (!seconds && this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined; }
    };
    tick();
    if (this.deadline > Date.now()) this.timer = setInterval(tick, 1000);
  },
  changeMode(event: TapEvent) {
    if (this.data.busy || this.data.sending) return;
    this.setData({ mode: event.currentTarget.dataset.mode === 'existing' ? 'existing' : 'wechat', error: '' });
  },
  changeChannel(event: TapEvent) {
    if (this.data.busy || this.data.sending) return;
    this.setData({ channel: event.currentTarget.dataset.channel === 'email' ? 'email' : 'phone', destination: '', code: '', challengeId: '', error: '' });
  },
  changeDestination(event: InputEvent) { this.setData({ destination: event.detail.value, challengeId: '', code: '' }); },
  changeCode(event: InputEvent) { this.setData({ code: event.detail.value }); },
  changeAgreement(event: CheckboxEvent) { this.setData({ agreed: event.detail.value.includes('agreed') }); },
  openPolicy(event: TapEvent) { wx.navigateTo({ url: '/pages/policy/policy?kind=' + (event.currentTarget.dataset.kind === 'privacy' ? 'privacy' : 'agreement') }); },
  ensureConsent(): boolean {
    if (!this.data.legalReady) { this.setData({ error: '用户协议和隐私政策尚未发布，暂不能登录' }); return false; }
    if (!this.data.agreed) { this.setData({ error: '请先阅读并同意用户协议和隐私政策' }); return false; }
    return true;
  },
  async loginWechat() {
    if (this.data.busy || this.data.checking || !this.data.wechatConfigured || !this.ensureConsent()) return;
    try { await getAuth().login(true); if (getAuth().snapshot().authenticated) wx.switchTab({ url: '/pages/profile/profile' }); }
    catch (error) { this.setData({ error: error instanceof Error ? error.message : '登录未完成，请重试' }); }
  },
  async sendCode() {
    if (this.data.sending || this.data.busy || this.data.seconds > 0 || !this.data.otpConfigured || !this.ensureConsent()) return;
    const destination = this.data.destination.trim();
    if (!destination) { this.setData({ error: this.data.channel === 'phone' ? '请输入手机号' : '请输入邮箱' }); return; }
    this.setData({ sending: true, error: '', challengeId: '' });
    try {
      const result = await getAuth().sendCode(this.data.channel, destination);
      if (typeof result.challengeId !== 'string' || !result.challengeId || !Number.isFinite(result.retryAfter)) throw new Error('验证码请求未返回有效凭证，请稍后重试');
      this.deadline = Date.now() + Math.max(1, result.retryAfter) * 1000;
      this.setData({ challengeId: result.challengeId }); this.startCountdown();
      wx.showToast({ title: '验证码已发送', icon: 'success' });
    } catch (error) { this.setData({ error: error instanceof Error ? error.message : '验证码发送未完成' }); }
    finally { this.setData({ sending: false }); }
  },
  async verifyCode() {
    if (this.data.busy || !this.data.otpConfigured || !this.ensureConsent()) return;
    if (!this.data.challengeId || !/^\d{6}$/.test(this.data.code)) { this.setData({ error: '请获取验证码并输入六位验证码' }); return; }
    try { await getAuth().verifyCode(this.data.challengeId, this.data.code, true); this.setData({ code: '', challengeId: '' }); if (getAuth().snapshot().authenticated) wx.switchTab({ url: '/pages/profile/profile' }); }
    catch (error) { this.setData({ error: error instanceof Error ? error.message : '登录未完成，请重试' }); }
  },
  retry() { if (!configurationError()) void getAuth().restore(); },
});
