import {useCallback,useEffect,useState} from 'react';
import {loadCreationContent,type CreationContent} from './creation-content.mjs';

export type CreationContentState={content:CreationContent|null;status:'idle'|'loading'|'ready'|'error';error:string;reload:()=>void};
export function useCreationContent(enabled=true):CreationContentState {
 const [content,setContent]=useState<CreationContent|null>(null),[status,setStatus]=useState<CreationContentState['status']>(enabled?'loading':'idle'),[error,setError]=useState(''),[version,setVersion]=useState(0);
 const reload=useCallback(()=>setVersion(value=>value+1),[]);
 useEffect(()=>{
  if(!enabled){setStatus('idle');setContent(null);setError('');return;}
  let current=true;const controller=new AbortController();setStatus('loading');setError('');
  void loadCreationContent({signal:controller.signal}).then(next=>{if(current){setContent(next);setStatus('ready');}}).catch(reason=>{if(current&&!controller.signal.aborted){setContent(null);setError(reason instanceof Error?reason.message:'创作内容读取失败，请重试。');setStatus('error');}});
  return()=>{current=false;controller.abort();};
 },[enabled,version]);
 return {content:enabled?content:null,status:enabled?status:'idle',error:enabled?error:'',reload};
}
