import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Network } from 'lucide-react';
import { connectWorkspace } from './workspace-connection.mjs';
import './workspace-connect.css';

export default function WorkspaceConnect() {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await connectWorkspace(token);
      setToken('');
      location.reload();
    } catch (cause) {
      setError(cause instanceof TypeError ? '无法连接服务，请检查网络后重试' : cause instanceof Error ? cause.message : '暂时无法连接工作区，请稍后重试');
      submitting.current = false;
      setBusy(false);
    }
  }

  return <div className="workspace-connect">
    <section className="workspace-connect-card" aria-labelledby="workspace-connect-title">
      <div className="workspace-connect-mark" aria-hidden="true"><Network size={26} /></div>
      <p className="workspace-connect-brand">云枢视频</p>
      <h1 id="workspace-connect-title">局域网测试</h1>
      <p className="workspace-connect-description">输入管理员提供的访问码，连接测试工作区。</p>
      <form onSubmit={submit}>
        <label htmlFor="workspace-access-code">测试访问码</label>
        <input id="workspace-access-code" name="workspace-access-code" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={token} onChange={event => setToken(event.target.value)} disabled={busy} required aria-invalid={Boolean(error)} aria-describedby={error ? 'workspace-connect-error' : undefined} />
        {error && <p id="workspace-connect-error" className="workspace-connect-error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || !token.trim()}>{busy ? '正在连接…' : '连接工作区'}{!busy && <ArrowRight size={17} aria-hidden="true" />}</button>
      </form>
    </section>
  </div>;
}
