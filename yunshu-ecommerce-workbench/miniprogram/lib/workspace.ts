import type { Asset, AssetKind, CreativeInput, CreativeTask, ModelCatalog, Quote } from './business';
import { ApiError, HttpClient } from './http';
import type { AuthSession, Platform } from './platform';
import { SessionStore } from './session';

function resourceId(value:string):string {
  if(!/^[a-f0-9-]{36}$/.test(value))throw new ApiError('资源编号无效');
  return value;
}
export function protectedMediaPath(value:string,baseUrl:string):string {
  const path=value.startsWith(baseUrl+'/')?value.slice(baseUrl.length):value;
  if(!/^\/api\/(?:assets\/[a-f0-9-]{36}\/(?:file|download)|outputs\/[a-f0-9-]{36}\.(?:png|jpg|webp|mp4|wav|mp3)|jobs\/[a-f0-9-]{36}\/manifest)(?:\?download=1)?$/.test(path))throw new ApiError('媒体地址无效，请重新打开作品');
  return path;
}
export class WorkspaceApi {
  private mediaToken='';
  private readonly mediaCache=new Map<string,Promise<string>>();
  constructor(private readonly platform:Platform,private readonly http:HttpClient,private readonly sessions:SessionStore,
    private readonly baseUrl:string,private readonly invalidSession:()=>void=()=>{}){}
  request<T>(path:string,options:{method?:'GET'|'POST'|'PATCH'|'DELETE';body?:unknown;query?:Record<string,string|number|boolean>}={}):Promise<T>{return this.http.request<T>(path,options);}
  mediaInfo():Promise<Record<string,unknown>>{return this.http.request('/api/media-ai/info');}
  prepareVideo(id:string,value:{profile:'erase'}):Promise<Asset>{return this.http.request('/api/assets/'+resourceId(id)+'/prepare-video',{method:'POST',body:value});}
  models():Promise<ModelCatalog>{return this.http.request('/api/models');}
  assets():Promise<Asset[]>{return this.http.request('/api/assets');}
  updateAsset(id:string,value:{name?:string;archived?:boolean;libraryId?:string|null}):Promise<Asset>{return this.http.request('/api/assets/'+resourceId(id),{method:'PATCH',body:value});}
  tasks():Promise<CreativeTask[]>{return this.http.request('/api/creative/jobs');}
  task(id:string):Promise<CreativeTask>{return this.http.request('/api/creative/jobs/'+resourceId(id));}
  quote(input:CreativeInput):Promise<Quote>{return this.http.request('/api/creative/quote',{method:'POST',body:input});}
  generate(input:CreativeInput&{quoteFingerprint?:string}):Promise<CreativeTask>{return this.http.request('/api/creative/jobs',{method:'POST',body:input});}
  taskQuote(id:string,action:'retry'|'resume'):Promise<Quote>{return this.http.request('/api/creative/jobs/'+resourceId(id)+'/quote',{method:'POST',body:{action}});}
  cancel(id:string):Promise<CreativeTask>{return this.http.request('/api/creative/jobs/'+resourceId(id)+'/cancel',{method:'POST',body:{}});}
  retry(id:string,quoteFingerprint?:string):Promise<CreativeTask>{return this.http.request('/api/creative/jobs/'+resourceId(id)+'/retry',{method:'POST',body:quoteFingerprint?{quoteFingerprint}:{}});}
  resume(id:string,allowNewSubmissions=false,quoteFingerprint?:string):Promise<CreativeTask>{return this.http.request('/api/creative/jobs/'+resourceId(id)+'/resume',{method:'POST',body:{...(allowNewSubmissions?{allowNewSubmissions:true}:{}),...(quoteFingerprint?{quoteFingerprint}:{})}});}
  directorReferences(id:string,value:{fingerprint:string;sceneId:string;assetIds:string[]}):Promise<CreativeTask>{
    if(!/^[a-f0-9]{64}$/.test(value.fingerprint)||!value.sceneId||value.sceneId.length>200||!Array.isArray(value.assetIds)||!value.assetIds.length||value.assetIds.length>50||new Set(value.assetIds).size!==value.assetIds.length)throw new ApiError('原稿辅助参考绑定无效，请重新读取原任务');
    value.assetIds.forEach(resourceId);
    return this.http.request('/api/creative/jobs/'+resourceId(id)+'/director-references',{method:'POST',body:{fingerprint:value.fingerprint,sceneId:value.sceneId,assetIds:[...value.assetIds]}});
  }
  private session():AuthSession {
    const session=this.sessions.get();
    if(!session){this.invalidSession();throw new ApiError('请先登录云枢视频',401,'AUTH_SESSION_INVALID');}
    if(this.mediaToken!==session.token){this.mediaCache.clear();this.mediaToken=session.token;}
    return session;
  }
  private checkResult(status:number,session:AuthSession,payload?:unknown):void {
    if(status===401){if(this.sessions.clear(session.token)){this.mediaCache.clear();this.invalidSession();}throw new ApiError('登录已失效，请重新登录',401,'AUTH_SESSION_INVALID');}
    if(this.sessions.get()?.token!==session.token)throw new ApiError('登录身份已改变，请重新打开页面',409,'WORKSPACE_CHANGED');
    if(status<200||status>=300){
      const result=payload&&typeof payload==='object'?payload as Record<string,unknown>:{};
      if(status===409&&result.code==='WORKSPACE_CHANGED'&&this.sessions.clear(session.token)){this.mediaCache.clear();this.invalidSession();}
      throw new ApiError(typeof result.error==='string'?result.error.slice(0,200):'媒体请求未完成，请重试',status,typeof result.code==='string'?result.code:undefined);
    }
  }
  upload(filePath:string,kind:AssetKind,metadata:Record<string,unknown>={},onProgress?:(n:number)=>void):Promise<Asset>{
    let session:AuthSession;
    try{session=this.session();}catch(error){return Promise.reject(error);}
    if(!this.platform.uploadFile)return Promise.reject(new ApiError('当前微信环境不支持文件上传'));
    if(!filePath||!['image','reference','product','person','background','audio','frame'].includes(kind))return Promise.reject(new ApiError('请选择有效素材'));
    return new Promise((resolve,reject)=>{
      const upload=this.platform.uploadFile!({url:this.baseUrl+'/api/assets',filePath,name:'file',formData:{kind,metadata:JSON.stringify(metadata)},
        header:{Authorization:'Bearer '+session.token,'X-Workspace-Owner':session.ownerId},timeout:120000,
        success:result=>{
          if(result.statusCode===401){try{this.checkResult(result.statusCode,session);}catch(error){reject(error);}return;}
          let payload:unknown;
          try{payload=JSON.parse(result.data);}catch{reject(new ApiError('上传响应无法确认，请刷新素材库核对'));return;}
          try{this.checkResult(result.statusCode,session,payload);}catch(error){reject(error);return;}
          if(!payload||typeof payload!=='object'||typeof (payload as Asset).id!=='string'||typeof (payload as Asset).url!=='string'){reject(new ApiError('上传结果无法确认，请刷新素材库核对'));return;}
          resolve(payload as Asset);
        },fail:()=>reject(new ApiError('上传未完成，请刷新素材库核对后再操作',0,'NETWORK_ERROR'))});
      upload?.onProgressUpdate?.(event=>{if(this.sessions.get()?.token===session.token)onProgress?.(Math.max(0,Math.min(100,event.progress)));});
    });
  }
  media(asset:Asset,options:{refresh?:boolean}={}):Promise<string>{
    let session:AuthSession,path:string;
    try{session=this.session();path=protectedMediaPath(asset.url,this.baseUrl);}catch(error){return Promise.reject(error);}
    if(!this.platform.downloadFile)return Promise.reject(new ApiError('当前微信环境不支持媒体下载'));
    if(options.refresh)this.mediaCache.delete(path);
    const cached=this.mediaCache.get(path);if(cached)return cached;
    const pending=new Promise<string>((resolve,reject)=>{
      this.platform.downloadFile!({url:this.baseUrl+path,header:{Authorization:'Bearer '+session.token,'X-Workspace-Owner':session.ownerId},timeout:120000,
        success:result=>{try{this.checkResult(result.statusCode,session);if(!result.tempFilePath)throw new ApiError('下载未返回可用文件');resolve(result.tempFilePath);}catch(error){reject(error);}},
        fail:()=>reject(new ApiError('媒体下载失败，请检查网络后重试',0,'NETWORK_ERROR'))});
    });
    this.mediaCache.set(path,pending);if(this.mediaCache.size>60)this.mediaCache.delete(this.mediaCache.keys().next().value!);
    void pending.catch(()=>{if(this.mediaCache.get(path)===pending)this.mediaCache.delete(path);});
    return pending;
  }
  async saveToAlbum(asset:Asset):Promise<void>{
    if(!asset.mime.startsWith('image/')&&!asset.mime.startsWith('video/'))throw new ApiError('当前作品不支持保存到相册');
    const session=this.session(),filePath=await this.media(asset);
    if(this.sessions.get()?.token!==session.token)throw new ApiError('登录身份已改变',409,'WORKSPACE_CHANGED');
    const save=asset.mime.startsWith('video/')?this.platform.saveVideoToPhotosAlbum:this.platform.saveImageToPhotosAlbum;
    if(!save)throw new ApiError('当前微信环境不支持保存到相册');
    await new Promise<void>((resolve,reject)=>save.call(this.platform,{filePath,success:()=>resolve(),fail:()=>reject(new ApiError('保存未完成，请检查相册授权后重试'))}));
  }
}
