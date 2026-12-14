import http from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {OSS_ARTIFACT_MEDIA_MIMES} from './oss-artifacts.mjs';
import {isSimulatedAsset,isSimulatedRecord} from './simulated-provenance.mjs';
import {streamEcommerceOssMedia} from './ecommerce-oss-media.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const OWNER=/^(?:user_)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const MIMES=new Set(OSS_ARTIFACT_MEDIA_MIMES);
const COMPLETE=new Set(['succeeded','completed']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=(code,status=503)=>Object.assign(new Error(code),{code,status});
const iso=value=>new Date(value).toISOString();
const PROVENANCE=['mode','result','metadata','analysis','snapshot','data','planner','runs','outputs','steps','nodes','messages','chatSessions','sceneOutputs'];
const ASSET_FIELDS=['id','ownerId','source','mime','name','size','createdAt','outputRole','archived','taskId','jobId','processing',...PROVENANCE];
const TASK_FIELDS=['id','ownerId','status',...PROVENANCE];
const projection=fields=>`jsonb_build_object(${[...new Set(fields)].map(key=>`'${key}',payload::jsonb->'${key}'`).join(',')})`;
const ASSET_SELECT=`SELECT id,owner_id,${projection(ASSET_FIELDS)} AS asset FROM public.resources WHERE kind='assets'`;
const TASK_SELECT=`SELECT kind,id,owner_id,${projection(TASK_FIELDS)} AS task FROM public.resources WHERE kind IN ('jobs','creativeJobs')`;
const taskId=asset=>asset.taskId||asset.jobId||asset.processing?.taskId;
const identityMatches=(row,value)=>plain(value)&&UUID.test(row.id||'')&&OWNER.test(row.owner_id||'')&&value.id===row.id&&value.ownerId===row.owner_id;
const safeName=(value,fallback)=>{
  if(typeof value!=='string'||/[\x00-\x1f\x7f]|https?:\/\//i.test(value))return fallback;
  const result=value.replaceAll('\\','/').split('/').at(-1).trim().slice(0,160);
  return result&&result!=='.'&&result!=='..'?result:fallback;
};

/** Accept only a current, owned final resource; filenames never prove simulation. */
export function projectEcommerceOssAsset(row,taskRows=[]){
  const asset=row?.asset;
  if(!row||!identityMatches(row,asset)||asset.source!=='generated'||asset.archived===true||!MIMES.has(asset.mime)||!['',undefined,null,'final'].includes(asset.outputRole)||isSimulatedRecord(asset))return null;
  const linked=taskId(asset);
  if(linked){
    if(!UUID.test(linked)||!Array.isArray(taskRows)||taskRows.length!==1)return null;
    const record=taskRows[0];
    if(record.id!==linked||record.owner_id!==row.owner_id||!['jobs','creativeJobs'].includes(record.kind)||!identityMatches(record,record.task)||!COMPLETE.has(record.task.status)||isSimulatedRecord(record.task))return null;
  }
  const size=asset.size===undefined||asset.size===null?0:Number(asset.size);
  if(!Number.isSafeInteger(size)||size<0||size>1024*1024*1024)return null;
  return{id:row.id,ownerId:row.owner_id,namespace:'assets',mime:asset.mime,size,name:safeName(asset.name,row.id),createdAt:typeof asset.createdAt==='string'&&Number.isFinite(Date.parse(asset.createdAt))?asset.createdAt:null};
}

const fingerprint=candidate=>hash(JSON.stringify(candidate));
const fileIdentity=info=>({dev:String(info.dev),ino:String(info.ino),size:String(info.size),mtimeMs:String(info.mtimeMs),ctimeMs:String(info.ctimeMs)});

/** Owns only its dedicated PG metadata table. resources is always read-only. */
export async function createEcommerceOssWorker({database,store,dataDir,token,sourceId='ecommerce',expectedDatabaseName='yunshu_ecommerce_workbench',scanLimit=100,maxUploadsPerScan=8,scanIntervalMs=15000,now=Date.now,fileSystem={lstat,realpath},serveMedia=streamEcommerceOssMedia}={}){
  if(typeof database?.query!=='function'||typeof store?.uploadFile!=='function'||typeof store?.keyFor!=='function'||!isAbsolute(dataDir||'')||sourceId!=='ecommerce'||typeof expectedDatabaseName!=='string'||!/^[A-Za-z0-9_]{1,63}$/.test(expectedDatabaseName)||!/^[A-Za-z0-9_-]{32,128}$/.test(token||'')||!Number.isInteger(scanLimit)||scanLimit<1||scanLimit>1000||!Number.isInteger(maxUploadsPerScan)||maxUploadsPerScan<1||maxUploadsPerScan>32||!Number.isInteger(scanIntervalMs)||scanIntervalMs<100||scanIntervalMs>3600000)throw fail('ECOMMERCE_OSS_CONFIGURATION_INVALID');
  dataDir=await fileSystem.realpath(dataDir);
  const assetsDirectory=join(dataDir,'assets');
  if(!(await fileSystem.lstat(dataDir)).isDirectory()||!(await fileSystem.lstat(assetsDirectory)).isDirectory())throw fail('ECOMMERCE_OSS_DIRECTORY_INVALID');
  const scope=(await database.query('SELECT current_database() AS database,current_schema() AS schema')).rows[0];
  if(scope?.database!==expectedDatabaseName||scope?.schema!=='public')throw fail('ECOMMERCE_OSS_DATABASE_SCOPE_INVALID');
  const acquired=(await database.query("SELECT pg_try_advisory_lock(hashtextextended(current_database() || ':ecommerce-oss-artifacts:' || $1,0)) AS acquired",[sourceId])).rows[0]?.acquired;
  if(acquired!==true)throw fail('ECOMMERCE_OSS_ALREADY_RUNNING');
  let locked=true;
  try{
    await database.query(`CREATE TABLE IF NOT EXISTS public.ecommerce_oss_artifacts (
      owner_id TEXT NOT NULL,namespace TEXT NOT NULL CHECK(namespace='assets'),resource_id TEXT NOT NULL,
      source_id TEXT NOT NULL,asset_fingerprint TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,
      size BIGINT NOT NULL DEFAULT 0,sha256 TEXT,object_key TEXT,etag TEXT,version_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending','archiving','archived','failed','unavailable')),
      attempts INTEGER NOT NULL DEFAULT 0,next_retry_at TIMESTAMPTZ,error_code TEXT,archived_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(owner_id,namespace,resource_id)
    )`);
    await database.query("UPDATE public.ecommerce_oss_artifacts SET status='failed',error_code='ARCHIVE_INTERRUPTED',next_retry_at=now(),updated_at=now() WHERE source_id=$1 AND status='archiving'",[sourceId]);
  }catch(error){await database.query("SELECT pg_advisory_unlock(hashtextextended(current_database() || ':ecommerce-oss-artifacts:' || $1,0))",[sourceId]).catch(()=>{});throw error;}
  let closed=false,scanPromise,timer,cursor='',lastScanAt=null,lastErrorCode=null,active=0,closePromise;
  const controllers=new Set(),tokenDigest=createHash('sha256').update(token).digest();
  const counts={pending:0,archiving:0,archived:0,failed:0,unavailable:0};

  async function readAsset(id,ownerId){
    const values=ownerId?[id,ownerId]:[id];
    return(await database.query(ASSET_SELECT+' AND id=$1'+(ownerId?' AND owner_id=$2':'')+' LIMIT 1',values)).rows[0];
  }
  async function linkedTasks(asset,ownerId){
    const id=taskId(asset);
    if(!id)return[];
    if(!UUID.test(id))return[];
    return(await database.query(TASK_SELECT+' AND id=$1 AND owner_id=$2 LIMIT 2',[id,ownerId])).rows;
  }
  async function currentCandidate(id,ownerId){
    const row=await readAsset(id,ownerId);
    if(!row||!identityMatches(row,row.asset))return null;
    const records=await linkedTasks(row.asset,row.owner_id),candidate=projectEcommerceOssAsset(row,records);
    if(!candidate)return null;
    const maps={assets:new Map([[row.id,row.asset]]),jobs:new Map(),creativeJobs:new Map()};
    for(const record of records)maps[record.kind].set(record.id,record.task);
    const queue=[row.asset],seen=new Set();
    while(queue.length){
      const asset=queue.shift();
      if(seen.has(asset.id))continue;
      seen.add(asset.id);if(seen.size>128)return null;
      const sources=asset.processing?.sourceAssetIds;
      if(sources!==undefined&&(!Array.isArray(sources)||sources.length>50||sources.some(value=>typeof value!=='string'||!UUID.test(value))))return null;
      for(const source of sources||[]){
        if(maps.assets.has(source))continue;
        const original=await readAsset(source,row.owner_id);
        if(!original)continue;
        if(!identityMatches(original,original.asset)||original.owner_id!==row.owner_id)return null;
        maps.assets.set(source,original.asset);queue.push(original.asset);
        for(const record of await linkedTasks(original.asset,row.owner_id)){
          if(!identityMatches(record,record.task)||record.owner_id!==row.owner_id)return null;
          maps[record.kind].set(record.id,record.task);
        }
      }
    }
    if(isSimulatedAsset(row.asset,{maps}))return null;
    return candidate;
  }
  async function refreshCounts(){
    for(const key of Object.keys(counts))counts[key]=0;
    for(const row of(await database.query('SELECT status,count(*)::text AS count FROM public.ecommerce_oss_artifacts WHERE source_id=$1 GROUP BY status',[sourceId])).rows){
      const value=Number(row.count);if(Object.hasOwn(counts,row.status)&&Number.isSafeInteger(value)&&value>=0)counts[row.status]=value;
    }
  }
  async function remember(candidate){
    await database.query(`INSERT INTO public.ecommerce_oss_artifacts(owner_id,namespace,resource_id,source_id,asset_fingerprint,name,mime,size,status)
      VALUES($1,'assets',$2,$3,$4,$5,$6,$7,'pending')
      ON CONFLICT(owner_id,namespace,resource_id) DO UPDATE SET
      name=EXCLUDED.name,mime=EXCLUDED.mime,asset_fingerprint=EXCLUDED.asset_fingerprint,
      size=CASE WHEN ecommerce_oss_artifacts.asset_fingerprint=EXCLUDED.asset_fingerprint THEN ecommerce_oss_artifacts.size ELSE EXCLUDED.size END,
      status=CASE WHEN ecommerce_oss_artifacts.asset_fingerprint=EXCLUDED.asset_fingerprint AND ecommerce_oss_artifacts.status<>'unavailable' THEN ecommerce_oss_artifacts.status ELSE 'pending' END,
      next_retry_at=CASE WHEN ecommerce_oss_artifacts.asset_fingerprint=EXCLUDED.asset_fingerprint THEN ecommerce_oss_artifacts.next_retry_at ELSE NULL END,
      updated_at=now() WHERE ecommerce_oss_artifacts.source_id=EXCLUDED.source_id
      AND (ecommerce_oss_artifacts.asset_fingerprint IS DISTINCT FROM EXCLUDED.asset_fingerprint OR ecommerce_oss_artifacts.status='unavailable')`,[candidate.ownerId,candidate.id,sourceId,fingerprint(candidate),candidate.name,candidate.mime,candidate.size]);
  }
  async function archive(record){
    const candidate=await currentCandidate(record.resource_id,record.owner_id);
    if(!candidate||fingerprint(candidate)!==record.asset_fingerprint){
      await database.query("UPDATE public.ecommerce_oss_artifacts SET status='unavailable',error_code='SOURCE_NOT_AVAILABLE',updated_at=now() WHERE owner_id=$1 AND namespace='assets' AND resource_id=$2 AND source_id=$3",[record.owner_id,record.resource_id,sourceId]);return;
    }
    await database.query("UPDATE public.ecommerce_oss_artifacts SET status='archiving',attempts=attempts+1,next_retry_at=NULL,error_code=NULL,updated_at=now() WHERE owner_id=$1 AND namespace='assets' AND resource_id=$2 AND source_id=$3",[candidate.ownerId,candidate.id,sourceId]);
    const controller=new AbortController();controllers.add(controller);active=1;
    try{
      if(!(await fileSystem.lstat(assetsDirectory)).isDirectory())throw fail('LOCAL_FILE_REJECTED');
      const filePath=join(assetsDirectory,candidate.id),before=await fileSystem.lstat(filePath);
      if(!before.isFile()||before.size<1||before.size>1024*1024*1024||candidate.size>0&&candidate.size!==before.size)throw fail('LOCAL_FILE_REJECTED');
      const receipt=await store.uploadFile({sourceId,ownerId:candidate.ownerId,namespace:'assets',id:candidate.id,filePath,mime:candidate.mime,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15*60_000)])});
      const after=await fileSystem.lstat(filePath),current=await currentCandidate(candidate.id,candidate.ownerId);
      const key=store.keyFor({sourceId,ownerId:candidate.ownerId,namespace:'assets',id:candidate.id});
      if(JSON.stringify(fileIdentity(before))!==JSON.stringify(fileIdentity(after))||!current||fingerprint(current)!==fingerprint(candidate))throw fail('LOCAL_FILE_CHANGED');
      if(!plain(receipt)||receipt.key!==key||receipt.size!==before.size||receipt.mime!==candidate.mime||!HASH.test(receipt.sha256||'')||!Number.isFinite(Date.parse(receipt.archivedAt)))throw fail('ARCHIVE_RECEIPT_INVALID');
      await database.query("UPDATE public.ecommerce_oss_artifacts SET status='archived',size=$4,sha256=$5,object_key=$6,etag=$7,version_id=$8,archived_at=$9,next_retry_at=NULL,error_code=NULL,updated_at=now() WHERE owner_id=$1 AND namespace='assets' AND resource_id=$2 AND source_id=$3",[candidate.ownerId,candidate.id,sourceId,receipt.size,receipt.sha256,receipt.key,receipt.etag||null,receipt.versionId||null,receipt.archivedAt]);
    }catch(error){
      const code=['LOCAL_FILE_REJECTED','LOCAL_FILE_CHANGED','ARCHIVE_RECEIPT_INVALID'].includes(error.code)?error.code:'ARCHIVE_UPLOAD_FAILED';
      const delay=Math.min(3600000,30000*2**Math.min(Number(record.attempts)||0,7));
      await database.query("UPDATE public.ecommerce_oss_artifacts SET status='failed',error_code=$4,next_retry_at=$5,updated_at=now() WHERE owner_id=$1 AND namespace='assets' AND resource_id=$2 AND source_id=$3",[candidate.ownerId,candidate.id,sourceId,code,iso(now()+delay)]);
    }finally{active=0;controllers.delete(controller);}
  }
  const health=()=>({status:closed?'closed':lastErrorCode?'degraded':'ok',enabled:!closed,sourceId,queue:{...counts,active},lastScanAt,errorCode:lastErrorCode});
  async function scan(){
    const rows=(await database.query(ASSET_SELECT+" AND id>$1 AND payload::jsonb->>'source'='generated' ORDER BY id LIMIT $2",[cursor,scanLimit])).rows;
    for(const row of rows){if(closed)break;const candidate=await currentCandidate(row.id,row.owner_id);if(candidate)await remember(candidate);}
    cursor=rows.length===scanLimit?rows.at(-1).id:'';
    const pending=(await database.query("SELECT owner_id,resource_id,asset_fingerprint,attempts FROM public.ecommerce_oss_artifacts WHERE source_id=$1 AND status IN ('pending','failed') AND (next_retry_at IS NULL OR next_retry_at<=now()) ORDER BY updated_at,resource_id LIMIT $2",[sourceId,maxUploadsPerScan])).rows;
    for(const record of pending){if(closed)break;await archive(record);}
    await refreshCounts();lastScanAt=iso(now());lastErrorCode=null;return health();
  }
  function scanOnce(){
    if(closed)return Promise.reject(fail('ECOMMERCE_OSS_CLOSED'));
    if(!scanPromise)scanPromise=scan().catch(()=>{lastErrorCode='ARCHIVE_SCAN_FAILED';throw fail(lastErrorCode);}).finally(()=>{scanPromise=undefined;});
    return scanPromise;
  }
  async function resolveArtifact({ownerId,namespace,id}){
    if(!OWNER.test(ownerId||'')||namespace!=='assets'||!UUID.test(id||''))throw fail('INVALID_REQUEST',400);
    const candidate=await currentCandidate(id,ownerId);
    if(!candidate)throw fail('ARTIFACT_NOT_FOUND',404);
    const record=(await database.query("SELECT asset_fingerprint,status,size,sha256,mime,name,object_key,etag FROM public.ecommerce_oss_artifacts WHERE owner_id=$1 AND namespace='assets' AND resource_id=$2 AND source_id=$3 LIMIT 1",[ownerId,id,sourceId])).rows[0];
    if(!record||record.status!=='archived'||record.asset_fingerprint!==fingerprint(candidate))return{ready:false};
    const key=store.keyFor({sourceId,ownerId,namespace,id}),size=Number(record.size);
    if(record.object_key!==key||!Number.isSafeInteger(size)||size<1||size>1024*1024*1024||!HASH.test(record.sha256||'')||record.mime!==candidate.mime||candidate.size>0&&candidate.size!==size)throw fail('ARCHIVE_METADATA_INVALID');
    return{ready:true,key,metadata:{size,mime:record.mime,sha256:record.sha256,name:candidate.name,...(record.etag?{etag:record.etag}:{})}};
  }
  const json=(response,status,body)=>{response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});response.end(JSON.stringify(body));};
  const server=http.createServer(async(request,response)=>{
    const provided=/^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.authorization||'')?.[1]||'';
    if(!timingSafeEqual(createHash('sha256').update(provided).digest(),tokenDigest)){json(response,401,{error:{code:'UNAUTHORIZED'}});return;}
    if(!['GET','HEAD'].includes(request.method)){json(response,405,{error:{code:'METHOD_NOT_ALLOWED'}});return;}
    const controller=new AbortController();controllers.add(controller);
    request.once('aborted',()=>controller.abort());response.once('close',()=>{if(!response.writableEnded)controller.abort();});
    try{
      if(typeof request.url!=='string'||request.url.length>2048||request.url.startsWith('//'))throw fail('INVALID_REQUEST',400);
      const url=new URL(request.url,'http://127.0.0.1');
      if(url.origin!=='http://127.0.0.1')throw fail('INVALID_REQUEST',400);
      if(url.pathname==='/health'&&request.method==='GET'){json(response,200,health());return;}
      if(!['/resolve','/media','/location'].includes(url.pathname))throw fail('NOT_FOUND',404);
      for(const key of url.searchParams.keys())if(!['ownerId','namespace','id','sourceId','method','download'].includes(key)||url.searchParams.getAll(key).length!==1)throw fail('INVALID_REQUEST',400);
      const location=url.pathname==='/location';
      if(url.searchParams.has('sourceId')&&url.searchParams.get('sourceId')!==sourceId||url.searchParams.has('method')&&!(location?['GET','HEAD'].includes(url.searchParams.get('method')):url.searchParams.get('method')===request.method)||!['0','1'].includes(url.searchParams.get('download')||'0'))throw fail('INVALID_REQUEST',400);
      if(location&&request.method!=='GET')throw fail('METHOD_NOT_ALLOWED',405);
      const artifact=await resolveArtifact(Object.fromEntries(['ownerId','namespace','id'].map(key=>[key,url.searchParams.get(key)])));
      if(url.pathname==='/resolve'){if(request.method!=='GET')throw fail('METHOD_NOT_ALLOWED',405);json(response,200,{ready:artifact.ready,...(artifact.ready?{metadata:artifact.metadata}:{})});return;}
      if(location){
        if(!artifact.ready){json(response,200,{ready:false});return;}
        const download=url.searchParams.get('download')==='1';
        if(!download&&!artifact.metadata.mime.startsWith('video/'))throw fail('INVALID_REQUEST',400);
        if(typeof store.signedDownload!=='function')throw fail('ARCHIVE_UNAVAILABLE');
        const expiresSeconds=900;
        const signedUrl=store.signedDownload({key:artifact.key,filename:artifact.metadata.name,disposition:download?'attachment':'inline',expiresSeconds,method:url.searchParams.get('method')||'GET'});
        json(response,200,{ready:true,url:signedUrl,expiresSeconds});return;
      }
      if(!artifact.ready)throw fail('ARTIFACT_NOT_READY',404);
      await serveMedia({request,response,store,key:artifact.key,metadata:artifact.metadata,signal:controller.signal});
    }catch(error){if(response.headersSent)response.destroy();else json(response,[400,404,405].includes(error.status)?error.status:503,{error:{code:['INVALID_REQUEST','NOT_FOUND','ARTIFACT_NOT_FOUND','ARTIFACT_NOT_READY','METHOD_NOT_ALLOWED'].includes(error.code)?error.code:'ARCHIVE_UNAVAILABLE'}});}
    finally{controllers.delete(controller);}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;server.maxConnections=64;
  return{
    scanOnce,health,resolve:resolveArtifact,
    async listen(port=4382){if(!Number.isInteger(port)||port<0||port>65535)throw fail('INVALID_PORT');await new Promise((accept,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',accept);});return server.address();},
    start(){if(!timer&&!closed)timer=setInterval(()=>{scanOnce().catch(()=>{});},scanIntervalMs);return scanOnce();},
    close(){closePromise||=(async()=>{closed=true;clearInterval(timer);for(const controller of controllers)controller.abort();await scanPromise?.catch(()=>{});if(server.listening){server.closeAllConnections();await new Promise(accept=>server.close(accept));}if(locked){locked=false;await database.query("SELECT pg_advisory_unlock(hashtextextended(current_database() || ':ecommerce-oss-artifacts:' || $1,0))",[sourceId]).catch(()=>{});}})();return closePromise;},
  };
}
