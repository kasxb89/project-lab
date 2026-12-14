import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, AudioLines, Clapperboard, Image, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import './sign-in.css';

export interface IdentityStatus { configured?: boolean; authenticated: boolean; ownerId?: string; expiresAt?: string; channels?: string[]; }
export interface SignInDialogProps {
  onClose: () => void;
  onSignedIn?: (status: IdentityStatus) => void;
  configured?: boolean;
  presentation?: 'dialog' | 'page';
}

type Challenge = { id: string; destination: string; expiresAt: number };
type CodeResponse = { challengeId: string; expiresIn: number; retryAfter: number };

class SignInRequestError extends Error {
  constructor(message: string, readonly retryAt = 0) { super(message); }
}

// Keep a pasted country code separate from the national number shown beside +86.
function phoneInput(value: string) {
  const compact = value.replace(/[\s()\-]/g, '');
  if (compact.startsWith('+86')) return compact.slice(3);
  if (/^861[3-9]\d{9}$/.test(compact)) return compact.slice(2);
  return compact;
}

function retryDeadline(value: string | null) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Date.now() + seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) && date > Date.now() ? date : 0;
}

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof TypeError ? '网络连接未完成，请检查网络后重试。' : cause instanceof Error ? cause.message : fallback;
}

export default function SignInDialog({ onClose, onSignedIn, configured = true, presentation = 'dialog' }: SignInDialogProps) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState<'send' | 'verify' | ''>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [sendDeadline, setSendDeadline] = useState(0);
  const [verifyDeadline, setVerifyDeadline] = useState(0);
  const [time, setTime] = useState(Date.now());
  const dialog = useRef<HTMLElement>(null);
  const firstInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  const requestSequence = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;
  const id = useId();
  const isPage = presentation === 'page';
  const Heading = isPage ? 'h1' : 'h2';
  const validPhone = /^1[3-9]\d{9}$/.test(phone);
  const invalidPhone = phoneTouched && phone.length > 0 && !validPhone;
  const remaining = Math.max(0, Math.ceil((sendDeadline - time) / 1000));
  const verifyRemaining = Math.max(0, Math.ceil((verifyDeadline - time) / 1000));
  const expired = Boolean(challenge && challenge.expiresAt <= time);
  const canVerify = configured && validPhone && challenge?.destination === phone && !expired && /^\d{6}$/.test(code) && accepted && !verifyRemaining;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    if (!isPage) document.body.style.overflow = 'hidden';
    firstInput.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (isPage) return;
      if (event.key === 'Escape' && !busyRef.current) closeCallback.current();
      if (event.key !== 'Tab') return;
      const nodes = [...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href]') || []];
      const first = nodes[0], last = nodes.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => {
      mounted.current = false;
      requestSequence.current++;
      activeRequest.current?.abort();
      busyRef.current = false;
      if (!isPage) document.body.style.overflow = overflow;
      document.removeEventListener('keydown', key);
      if (!isPage && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [isPage]);

  useEffect(() => {
    if (!sendDeadline && !verifyDeadline && !challenge) return;
    const interval = window.setInterval(() => setTime(Date.now()), 1000);
    const updateTime = () => setTime(Date.now());
    document.addEventListener('visibilitychange', updateTime);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', updateTime); };
  }, [sendDeadline, verifyDeadline, challenge]);

  function changePhone(value: string) {
    setPhone(phoneInput(value));
    setChallenge(null);
    setCode('');
    setError('');
    setNotice('');
  }

  async function request<T>(path: 'code' | 'verify', body: unknown, signal: AbortSignal): Promise<T> {
    const response = await fetch('/api/auth/' + path, {
      method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) {
      throw new SignInRequestError(
        typeof value?.error === 'string' ? value.error : '登录请求未完成，请稍后重试。',
        response.status === 429 ? retryDeadline(response.headers.get('Retry-After')) : 0,
      );
    }
    if (!value || typeof value !== 'object') throw new Error('登录服务返回异常，请稍后重试。');
    return value as T;
  }

  async function send() {
    if (busyRef.current || remaining || !configured) return;
    setPhoneTouched(true);
    if (!validPhone) { firstInput.current?.focus(); return; }
    const operation = ++requestSequence.current;
    const current = () => mounted.current && requestSequence.current === operation;
    const controller = new AbortController();
    activeRequest.current = controller;
    busyRef.current = true;
    setBusy('send'); setError(''); setNotice(''); setChallenge(null); setCode('');
    try {
      const result = await request<CodeResponse>('code', { channel: 'phone', destination: phone }, controller.signal);
      if (!current()) return;
      if (typeof result.challengeId !== 'string' || !result.challengeId || !Number.isFinite(result.expiresIn) || result.expiresIn <= 0 || !Number.isFinite(result.retryAfter) || result.retryAfter < 0) {
        throw new Error('验证码发送状态未确认，请稍后重新获取。');
      }
      const now = Date.now();
      setChallenge({ id: result.challengeId, destination: phone, expiresAt: now + result.expiresIn * 1000 });
      setSendDeadline(now + result.retryAfter * 1000); setTime(now);
      setNotice('验证码已发送至 ' + phone.slice(0, 3) + '****' + phone.slice(-4) + '，请查看短信。');
      codeInput.current?.focus();
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof SignInRequestError && cause.retryAt) { setSendDeadline(value => Math.max(value, cause.retryAt)); setTime(Date.now()); }
      setError(errorMessage(cause, '验证码发送失败，请稍后重试。'));
    } finally {
      if (current()) { busyRef.current = false; activeRequest.current = null; setBusy(''); }
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || verifyRemaining || !configured) return;
    setPhoneTouched(true);
    if (!validPhone) { firstInput.current?.focus(); return; }
    if (!challenge || challenge.destination !== phone) { setError('请先获取当前手机号的验证码。'); return; }
    if (challenge.expiresAt <= Date.now()) { setTime(Date.now()); setError('验证码已过期，请重新获取。'); return; }
    if (!/^\d{6}$/.test(code)) { setError('请输入六位短信验证码。'); codeInput.current?.focus(); return; }
    if (!accepted) { setError('请先阅读并同意用户协议和隐私政策。'); return; }
    const operation = ++requestSequence.current;
    const current = () => mounted.current && requestSequence.current === operation;
    const controller = new AbortController();
    activeRequest.current = controller;
    busyRef.current = true;
    setBusy('verify'); setError('');
    try {
      const result = await request<IdentityStatus>('verify', { challengeId: challenge.id, code, agreementAccepted: accepted }, controller.signal);
      if (!current()) return;
      if (result.authenticated !== true) throw new Error('登录状态未确认，请稍后重试。');
      setCode(''); onSignedIn?.(result); closeCallback.current();
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof SignInRequestError && cause.retryAt) { setVerifyDeadline(value => Math.max(value, cause.retryAt)); setTime(Date.now()); }
      setError(errorMessage(cause, '登录失败，请重新核对验证码。'));
    } finally {
      if (current()) { busyRef.current = false; activeRequest.current = null; setBusy(''); }
    }
  }

  return <div className={'signin-backdrop' + (isPage ? ' signin-page' : '')} onClick={event => {
    if (!isPage && event.target === event.currentTarget && !busyRef.current) closeCallback.current();
  }}>
    <section ref={dialog} className="signin-dialog" role={isPage ? undefined : 'dialog'} aria-modal={isPage ? undefined : true} aria-labelledby={id + '-title'} aria-describedby={id + '-description'}>
      <button type="button" className={isPage ? 'signin-return' : 'signin-close'} aria-label={isPage ? '返回工作台' : '关闭登录'} disabled={!!busy} onClick={() => closeCallback.current()}>
        {isPage ? <><ArrowLeft size={16} aria-hidden="true"/>返回工作台</> : <X size={20} aria-hidden="true"/>}
      </button>
      <aside className="signin-brand" aria-label="云枢创作工作台">
        <div className="signin-wordmark"><img src="/yunshu-ai-mark.svg" alt=""/><span>云枢视频</span></div>
        <div className="signin-brand-content">
          <p className="signin-brand-kicker">云枢创作工作台</p>
          <p className="signin-brand-title">AI 内容，<br/>在这里创作。</p>
          <p className="signin-brand-description">从图片、视频到配音，<br/>让素材与创作集中在一起。</p>
        </div>
        <ul className="signin-capabilities" aria-label="工作台创作功能">
          <li><Image size={18} strokeWidth={1.5} aria-hidden="true"/><span>AI 图片</span></li>
          <li><Clapperboard size={18} strokeWidth={1.5} aria-hidden="true"/><span>AI 视频</span></li>
          <li><AudioLines size={18} strokeWidth={1.5} aria-hidden="true"/><span>声音合成</span></li>
        </ul>
      </aside>
      <div className="signin-form-panel">
        <div className="signin-form-content">
          <div className="signin-method-label"><span aria-hidden="true"/>手机验证码</div>
          <Heading id={id + '-title'}>短信登录</Heading>
          <p id={id + '-description'} className="signin-welcome">验证手机号码，进入你的创作工作台。</p>
          <form noValidate onSubmit={event => void verify(event)} aria-busy={!!busy}>
            <label className="signin-field" htmlFor={id + '-phone'}>
              <span>手机号码</span>
              <div className={invalidPhone ? 'signin-input-invalid' : ''}>
                <span className="signin-prefix" aria-hidden="true">+86</span>
                <input ref={firstInput} id={id + '-phone'} name="phone" type="tel" autoComplete="tel-national" inputMode="tel" maxLength={30} value={phone} disabled={!!busy || !configured} placeholder="请输入 11 位手机号码" onChange={event => changePhone(event.target.value)} onBlur={() => setPhoneTouched(true)} required pattern="1[3-9][0-9]{9}" aria-invalid={invalidPhone} aria-describedby={invalidPhone ? id + '-phone-error' : undefined}/>
              </div>
            </label>
            {invalidPhone && <p id={id + '-phone-error'} className="signin-phone-error" role="alert">请输入有效的 11 位中国大陆手机号码。</p>}
            <label className="signin-field" htmlFor={id + '-code'}>
              <span>短信验证码</span>
              <div>
                <input ref={codeInput} id={id + '-code'} name="code" aria-label="短信验证码" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} placeholder="请输入 6 位验证码" value={code} disabled={busy === 'verify' || !configured} onChange={event => { setCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}/>
                <button className="signin-send-code" type="button" disabled={!!busy || remaining > 0 || !validPhone || !configured} onClick={() => void send()}>
                  {busy === 'send' ? '发送中…' : remaining ? remaining + 's 后重发' : '获取验证码'}
                </button>
              </div>
            </label>
            <div className="signin-feedback" aria-live="polite" aria-atomic="true">
              {!configured ? <p className="signin-error" role="alert">短信登录暂不可用，请稍后重试。</p> : error ? <p className="signin-error" role="alert">{error}</p> : expired ? <p className="signin-notice">验证码已过期，请重新获取。</p> : notice ? <p className="signin-notice">{notice}</p> : <p className="signin-code-hint">验证码用于登录，请勿向他人透露。</p>}
            </div>
            <label className="signin-agreement">
              <input type="checkbox" checked={accepted} disabled={!!busy} onChange={event => { setAccepted(event.target.checked); setError(''); }}/>
              <span>我已阅读并同意<a href="/terms" target="_blank" rel="noreferrer">《用户协议》</a>和<a href="/privacy" target="_blank" rel="noreferrer">《隐私政策》</a></span>
            </label>
            <button className="signin-submit" type="submit" disabled={!!busy || !canVerify}>
              {busy === 'verify' ? <><LoaderCircle size={18} className="signin-spin" aria-hidden="true"/>正在登录…</> : verifyRemaining ? verifyRemaining + 's 后重试' : <>登录工作台<ArrowRight size={18} aria-hidden="true"/></>}
            </button>
            <p className="signin-footnote">未注册的手机号验证后将自动创建账号。</p>
          </form>
        </div>
        <p className="signin-security"><ShieldCheck size={16} strokeWidth={1.5} aria-hidden="true"/>验证码验证 · 安全登录</p>
      </div>
    </section>
  </div>;
}
