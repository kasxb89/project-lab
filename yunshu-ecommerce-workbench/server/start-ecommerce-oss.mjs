import pg from 'pg';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadOssArtifactConfig,createOssArtifactStore} from './oss-artifacts.mjs';
import {createEcommerceOssWorker} from './ecommerce-oss-worker.mjs';

async function privateText(path,maximum=32768){
  if(!isAbsolute(path||''))throw new Error('ECOMMERCE_OSS_PRIVATE_FILE_INVALID');
  let file;
  try{
    file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const info=await file.stat();
    if(!info.isFile()||info.size<1||info.size>maximum||info.mode&0o077||info.uid!==process.getuid())throw new Error();
    return(await file.readFile()).toString('utf8');
  }catch{throw new Error('ECOMMERCE_OSS_PRIVATE_FILE_INVALID');}
  finally{await file?.close();}
}

/** Only the isolated worker is started; no Store, migrations or generation recovery. */
export async function startEcommerceOss({environment=process.env}={}){
  const config=JSON.parse(await privateText(environment.ECOMMERCE_OSS_WORKER_CONFIG));
  if(!config||typeof config!=='object'||Array.isArray(config)||config.sourceId!=='ecommerce'||config.port!==4382||!isAbsolute(config.dataDir||'')||!isAbsolute(config.ossConfigFile||'')||!isAbsolute(config.tokenFile||'')||config.envFile!==undefined&&!isAbsolute(config.envFile)||config.databaseUrlFile!==undefined&&!isAbsolute(config.databaseUrlFile))throw new Error('ECOMMERCE_OSS_CONFIGURATION_INVALID');
  if(config.envFile){await privateText(config.envFile,262144);process.loadEnvFile(config.envFile);}
  const databaseUrl=config.databaseUrlFile?(await privateText(config.databaseUrlFile)).trim():environment.DATABASE_URL||process.env.DATABASE_URL;
  let parsed;try{parsed=new URL(databaseUrl);}catch{throw new Error('ECOMMERCE_OSS_DATABASE_INVALID');}
  const expectedDatabaseName=config.expectedDatabaseName||'yunshu_ecommerce_workbench';
  if(!['postgres:','postgresql:'].includes(parsed.protocol)||decodeURIComponent(parsed.pathname.slice(1))!==expectedDatabaseName)throw new Error('ECOMMERCE_OSS_DATABASE_INVALID');
  const token=(await privateText(config.tokenFile,1024)).trim();
  const ossConfig=await loadOssArtifactConfig({OSS_CONFIG_FILE:config.ossConfigFile});
  if(!ossConfig)throw new Error('ECOMMERCE_OSS_CONFIGURATION_INVALID');
  const database=new pg.Client({connectionString:databaseUrl,application_name:'yunshu-ecommerce-oss',connectionTimeoutMillis:5000,statement_timeout:10000,query_timeout:15000});
  // Archive scans and media reads share this session/advisory lock. Serialize
  // queries explicitly instead of relying on pg's deprecated implicit queue.
  let queryTail=Promise.resolve();
  const queries={query(...args){const result=queryTail.then(()=>database.query(...args));queryTail=result.catch(()=>{});return result;}};
  let worker,closed,databaseFailed=false,stopping=false;
  function close(){stopping=true;closed||=(async()=>{try{await worker?.close();}finally{await database.end();}})();return closed;}
  database.on('error',()=>{
    if(stopping)return;
    databaseFailed=true;
    // A disconnected PG session has lost its advisory lock. Stop serving and
    // let the service manager establish a new session instead of staying stale.
    if(worker){process.exitCode=1;void close().catch(()=>{});}
  });
  try{
    await database.connect();
    worker=await createEcommerceOssWorker({database:queries,store:createOssArtifactStore(ossConfig),dataDir:config.dataDir,token,sourceId:config.sourceId,expectedDatabaseName,scanLimit:config.scanLimit??100,maxUploadsPerScan:config.maxUploadsPerScan??8,scanIntervalMs:config.scanIntervalMs??15000});
    await worker.listen(config.port);await worker.start();
    if(databaseFailed)throw new Error('ECOMMERCE_OSS_DATABASE_DISCONNECTED');
  }catch(error){await close().catch(()=>{});throw error;}
  return{worker,close};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077);let service;
  try{
    service=await startEcommerceOss();process.stdout.write('Ecommerce OSS worker ready on 127.0.0.1:4382\n');
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{service.close().catch(()=>{process.exitCode=1;});});
  }catch{await service?.close().catch(()=>{});process.stderr.write('Ecommerce OSS worker failed; check private configuration and health\n');process.exitCode=1;}
}
