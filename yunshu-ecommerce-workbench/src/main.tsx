import { createRoot } from 'react-dom/client';
import { installBrowserUuid } from './browser-uuid.mjs';
import ReplicaShell from './ReplicaShell';
import WorkspaceConnect from './WorkspaceConnect';
import LocalTestLogin from './LocalTestLogin';
import { needsWorkspaceConnection, verifiedWorkspaceOwner } from './workspace-connection.mjs';
import { initializeWorkspaceClient } from './workspace-client.mjs';
import './styles.css';
async function start(){
  const root=document.getElementById('root')!;
  try{
    installBrowserUuid();
    const response=await fetch('/api/auth/status',{credentials:'same-origin'});
    if(!response.ok)throw new Error('登录状态暂时不可用');
    const status=await response.json();
    if(status.required&&!status.authenticated&&status.localTestAccess?.available){
      createRoot(root).render(<LocalTestLogin expiresAt={status.localTestAccess.expiresAt}/>);
      return;
    }
    if(needsWorkspaceConnection(status)){
      createRoot(root).render(<WorkspaceConnect/>);
      return;
    }
    initializeWorkspaceClient(verifiedWorkspaceOwner(status)||'anonymous');
    createRoot(root).render(<ReplicaShell initialIdentity={status}/>);
  }catch{
    root.textContent='暂时无法连接工作区，请检查本地服务后重新加载。';
    const retry=document.createElement('button');retry.textContent='重新加载';retry.onclick=()=>location.reload();root.append(retry);
  }
}
void start();
