import { policiesReady } from '../../config';
import { getAuth, configurationError } from '../../lib/runtime';
import type { Profile } from '../../lib/platform';
import { getMotionPreference, setMotionPreference, MotionPresence } from '../../lib/motion';

Page({
  data: {reduceMotion:getMotionPreference(wx),accountMotion:{mounted:false,phase:'hidden'}, authenticated: false, checking: true, busy: false, showAccount: false, nickname: '', ownerId: '', profile: null as Profile | null,
    error: configurationError(), wechatConfigured: false, wechatBound: false, bindingAgreed: false, legalReady: policiesReady() },
  unsubscribe: undefined as (() => void) | undefined,
  accountPresence:undefined as MotionPresence|undefined,
  onLoad() {
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.unsubscribe = getAuth().subscribe(state => {if(!state.authenticated||state.ownerId!==this.data.ownerId){this.accountPresence?.reset();this.setData({showAccount:false});}this.setData({ authenticated: state.authenticated, checking: state.checking || !state.initialized,
      busy: state.busy, nickname: state.profile?.nickname || '微信用户', ownerId: state.ownerId, profile: state.profile,
      error: state.error, wechatConfigured: state.wechatConfigured, wechatBound: state.profile?.contacts.wechat?.bound === true });});
  },
  onShow() {this.setData({reduceMotion:getMotionPreference(wx),accountMotion:{mounted:this.data.showAccount,phase:this.data.showAccount?'open':'hidden'}});this.accountPresence?.sync(this.data.showAccount); if (!configurationError()) void getAuth().restore(); },
  onHide(){this.accountPresence?.reset();this.setData({accountMotion:{mounted:this.data.showAccount,phase:this.data.showAccount?'open':'hidden'}});},
  onUnload() {this.accountPresence?.reset(); this.unsubscribe?.(); },
  workspace(event:TapEvent){const target=event.currentTarget.dataset.target;if(this.data.authenticated&&['account','roles','library'].includes(target))wx.navigateTo({url:'/pages/'+target+'/'+target});},
  toggleAccount(){if(!this.data.authenticated)return;if(!this.accountPresence)this.accountPresence=new MotionPresence({reduced:()=>this.data.reduceMotion,publish:accountMotion=>this.setData({accountMotion})});const showAccount=!this.data.showAccount;this.setData({showAccount});if(showAccount)this.accountPresence.show();else this.accountPresence.hide();},
  changeMotion(event:SwitchEvent){try{setMotionPreference(wx,event.detail.value);this.setData({reduceMotion:event.detail.value});this.accountPresence?.finish();}catch(error){this.setData({error:error instanceof Error?error.message:'显示设置未保存'});}},
  login() { wx.navigateTo({ url: '/pages/login/login' }); },
  changeAgreement(event: CheckboxEvent) { this.setData({ bindingAgreed: event.detail.value.includes('agreed') }); },
  openPolicy(event: TapEvent) { wx.navigateTo({ url: '/pages/policy/policy?kind=' + (event.currentTarget.dataset.kind === 'privacy' ? 'privacy' : 'agreement') }); },
  async bindWechat() {
    if (this.data.busy || !this.data.bindingAgreed || !this.data.legalReady || !this.data.wechatConfigured) return;
    try { await getAuth().linkWechat(true); this.setData({ bindingAgreed: false }); wx.showToast({ title: '微信绑定成功', icon: 'success' }); }
    catch (error) { this.setData({ error: error instanceof Error ? error.message : '微信绑定未完成' }); }
  },
  async logout() {
    if (this.data.busy) return;
    try { await getAuth().logout(); this.setData({ bindingAgreed: false }); }
    catch (error) { this.setData({ error: error instanceof Error ? error.message : '退出未完成，请重试' }); }
  },
  retry() { if (!configurationError()) void getAuth().restore(); },
});
