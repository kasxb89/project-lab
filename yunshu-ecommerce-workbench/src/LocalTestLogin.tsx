import { useRef, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { loginLocalTest } from './local-test-login.mjs';
import './workspace-connect.css';

export default function LocalTestLogin({ expiresAt }: { expiresAt?: string }) {
  const [code, setCode] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const submitting = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (submitting.current) return;
    submitting.current = true; setBusy(true); setError('');
    const provided = code; setCode('');
    try { await loginLocalTest(provided); location.reload(); }
    catch (cause) { setError(cause instanceof TypeError ? '无法连接本地服务，请检查后重试' : cause instanceof Error ? cause.message : '暂时无法登录'); submitting.current = false; setBusy(false); }
  }
  const deadline = expiresAt && Number.isFinite(Date.parse(expiresAt)) ? new Date(expiresAt).toLocaleString('zh-CN') : undefined;
  return <main className="workspace-connect">
    <section className="workspace-connect-card" aria-labelledby="local-test-login-title">
      <div className="workspace-connect-mark" aria-hidden="true"><KeyRound size={26}/></div>
      <p className="workspace-connect-brand">云枢视频</p>
      <h1 id="local-test-login-title">本地测试账号登录</h1>
      <p className="workspace-connect-description">输入管理员提供的一次性登录码，进入已合并的测试账号。登录码使用后立即失效。</p>
      {deadline && <p className="workspace-connect-description">登录码有效期至 {deadline}</p>}
      <form onSubmit={event => void submit(event)}>
        <label htmlFor="local-test-login-code">一次性本地测试登录码</label>
        <input id="local-test-login-code" name="local-test-login-code" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={43} value={code} onChange={event => setCode(event.target.value)} disabled={busy} required aria-invalid={Boolean(error)} aria-describedby={error ? 'local-test-login-error' : undefined}/>
        {error && <p id="local-test-login-error" className="workspace-connect-error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || code.length !== 43}>{busy ? '正在登录…' : '登录测试账号'}</button>
      </form>
    </section>
  </main>;
}
