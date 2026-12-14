// Isolated application HTTP acceptance. No .env, real identities or provider
// credentials are loaded, and every provider request is intercepted below.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.mjs';
import { billingConfigFromEnv } from '../server/commerce-environment.mjs';

const directory = await mkdtemp(join(tmpdir(), 'yunshu-auto-billing-'));
const reportDirectory = resolve('docs/backend/auto-billing-2026-10-27');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const card = 'ISOLATED-' + randomUUID().toUpperCase();
const state = { submissions: 0, rejectNext: false, deliveries: [], tasks: new Map() };
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const imageInput = () => ({tool:'image',prompt:'Controlled billing acceptance image',assetIds:[],settings:{modelId:'ycapi-gpt-image-2',providerParams:{count:1,resolution:'1K',quality:'low',output_format:'png',mode:'text-to-image'}}});
const fetchImpl = async (address, init = {}) => {
  const url = new URL(address);
  if (url.origin === 'https://otp-fixture.invalid' && url.pathname === '/send') {
    state.deliveries.push(JSON.parse(init.body)); return response({ok:true});
  }
  if (url.origin === 'https://api.weixin.qq.com' && url.pathname === '/sns/jscode2session') {
    const other = url.searchParams.get('js_code').startsWith('other');
    return response({openid:(other?'other':'shared').padEnd(28,'_'),session_key:'controlled-fixture-only-session-key'});
  }
  assert.equal(url.origin,'https://billing-provider.invalid','Outbound network is prohibited in this acceptance');
  if (url.pathname === '/v1/pricing-estimate') return response({effective_total_rmb:0.5,required_freeze_rmb:0.5,billing_mode:'fixed_amount',price_basis:{billing_unit:'per_call'},channels:[{lane:'gpt-image-2@LOOP:default',is_delivery_head:true}]});
  if (url.pathname === '/api/v1/model-runtime/invoke') {
    state.submissions++;
    if(state.rejectNext){state.rejectNext=false;return response({error:'controlled explicit refusal'},400);}
    const id='controlled_'+randomUUID().replaceAll('-','');state.tasks.set(id,true);
    return response({task_id:id,status:'pending'});
  }
  const id=url.pathname.split('/').at(-1);
  if(url.pathname.includes('/tasks/') && state.tasks.has(id))return response({task_id:id,status:'completed',is_final:true,output_url:'https://controlled-artifacts.invalid/'+id+'.png'});
  throw new Error('Unrecognized controlled provider operation: '+url.pathname);
};
const options = {
  dataDir:directory,providerMode:'live',stepMs:0,identityRequired:true,ossArtifactBridge:null,fetchImpl,
  identityConfig:{secret:'fixture-only-'+randomUUID()+randomUUID(),secureCookie:false,otpBridge:{url:'https://otp-fixture.invalid/send',apiKey:'fixture-only-otp-key'},wechat:{appId:'wx0123456789abcdef',appSecret:'0123456789abcdef0123456789abcdef'}},
  providerConfig:{ycapi:{enabled:true,baseUrl:'https://billing-provider.invalid',apiKey:'fixture-only-provider-key',pollMs:1,timeoutMs:1000,maxWaitMs:3000},commerce:{billing:billingConfigFromEnv({CREDIT_BILLING_ENABLED:'1',CREDIT_BILLING_CREDITS_PER_CNY:'1000'}),redeemCodes:[{id:'isolated-test-points',codeHash:createHash('sha256').update(card).digest('hex'),credits:1800,days:1}]}},
  mediaFiles:{async ready(){},async download(address,kind){assert.equal(new URL(address).origin,'https://controlled-artifacts.invalid');assert.equal(kind,'image');const name=randomUUID()+'.png';await mkdir(join(directory,'outputs'),{recursive:true});await writeFile(join(directory,'outputs',name),png);return{bytes:png,name,url:'/api/outputs/'+name};}},
};
let app, base;
const start=async()=>{app=await createApp(options);const address=await app.listen(0);base='http://127.0.0.1:'+address.port;};
const call=async(path,{method='GET',body,token,status=200}={})=>{
  const result=await fetch(base+'/api'+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token,'x-client-source':'forged'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const value=await result.json();assert.equal(result.status,status,method+' '+path+': '+JSON.stringify(value));return value;
};
const wait=async(id,token)=>{for(let i=0;i<300;i++){const task=await call('/creative/jobs/'+id,{token});if(!['queued','running'].includes(task.status))return task;await delay(5);}throw new Error('Controlled task did not finish');};
const summary=token=>call('/account/summary',{token});
const quote=token=>call('/creative/quote',{method:'POST',body:imageInput(),token});
const submit=(token,price,status=202)=>call('/creative/jobs',{method:'POST',body:{...imageInput(),quoteFingerprint:price.fingerprint},token,status});
try {
  await start();
  const sent=await call('/auth/code',{method:'POST',body:{channel:'email',destination:'billing-fixture@example.test'}});
  const web=await call('/auth/verify',{method:'POST',body:{challengeId:sent.challengeId,code:state.deliveries.at(-1).code,agreementAccepted:true,sessionType:'bearer'}});
  await call('/auth/wechat/link',{method:'POST',token:web.token,body:{code:'shared-link',agreementAccepted:true}});
  const miniapp=await call('/auth/wechat/login',{method:'POST',body:{code:'shared-login',agreementAccepted:true}});
  assert.equal(web.ownerId,miniapp.ownerId);
  const empty=await summary(web.token);assert.equal(empty.balance,0);assert.equal(empty.billingEnabled,true);assert.equal(empty.creditsPerCny,1000);
  const unfunded=await quote(web.token);assert.equal(unfunded.pricing.totalRmb,0.6);assert.equal(unfunded.credits,600);assert.equal(unfunded.sufficientBalance,false);
  assert.equal((await submit(web.token,unfunded,402)).code,'INSUFFICIENT_CREDITS');assert.equal(state.submissions,0);
  await call('/account/redeem',{method:'POST',token:web.token,body:{code:card}});
  assert.equal((await summary(web.token)).balance,1800);assert.equal((await summary(miniapp.token)).balance,1800);
  const duplicate=await call('/account/redeem',{method:'POST',token:miniapp.token,body:{code:card}});assert.equal(duplicate.duplicate,true);assert.equal(duplicate.balance,1800);
  const webPrice=await quote(web.token);assert.equal(webPrice.clientSource,'web');
  assert.equal((await submit(miniapp.token,webPrice,409)).code,'CREDIT_QUOTE_CHANGED');assert.equal(state.submissions,0);
  const webJob=await submit(web.token,webPrice),webResult=await wait(webJob.id,web.token);assert.equal(webResult.status,'succeeded',webResult.error);assert.equal((await summary(web.token)).balance,1200);
  const miniPrice=await quote(miniapp.token);assert.equal(miniPrice.clientSource,'miniapp');assert.equal(miniPrice.credits,600);
  const miniJob=await submit(miniapp.token,miniPrice);assert.equal((await wait(miniJob.id,miniapp.token)).status,'succeeded');assert.equal((await summary(web.token)).balance,600);
  state.rejectNext=true;
  const rejected=await submit(miniapp.token,await quote(miniapp.token));assert.equal((await wait(rejected.id,miniapp.token)).status,'failed');
  const returned=await summary(web.token);assert.equal(returned.balance,600);assert.equal(returned.sourceTotals.miniapp.refundedCredits,600);
  const beforeRace=state.submissions,prices=await Promise.all([quote(web.token),quote(miniapp.token)]);
  const race=await Promise.all([web.token,miniapp.token].map(async(token,index)=>{const r=await fetch(base+'/api/creative/jobs',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({...imageInput(),quoteFingerprint:prices[index].fingerprint})});return{status:r.status,value:await r.json(),token};}));
  assert.deepEqual(race.map(item=>item.status).sort(),[202,402]);
  const accepted=race.find(item=>item.status===202);assert.equal((await wait(accepted.value.id,accepted.token)).status,'succeeded');assert.equal(state.submissions-beforeRace,1);
  assert.equal((await summary(web.token)).balance,0);assert.equal((await summary(miniapp.token)).balance,0);
  const beforeBlocked=state.submissions;assert.equal((await submit(miniapp.token,await quote(miniapp.token),402)).code,'INSUFFICIENT_CREDITS');assert.equal(state.submissions,beforeBlocked);
  await app.close();app=undefined;await start();
  const restored=await summary(web.token);assert.equal(restored.balance,0);assert.deepEqual(await summary(miniapp.token),restored);assert.equal(state.submissions,beforeBlocked);
  const other=await call('/auth/wechat/login',{method:'POST',body:{code:'other-login',agreementAccepted:true}});assert.notEqual(other.ownerId,web.ownerId);assert.equal((await summary(other.token)).balance,0);assert.deepEqual(await call('/account/ledger',{token:other.token}),[]);
  await call('/creative/jobs/'+webJob.id,{token:other.token,status:404});
  const report={checkedAt:new Date().toISOString(),status:'passed',mode:'live application execution with controlled provider and identity substitutes',actualExternalProviderCalls:0,realPayments:0,existingDataDirectoriesTouched:false,testCreditsGranted:1800,creditsPerCny:1000,example:{rmb:0.6,credits:600},sharedOwner:true,successfulWebAndMiniappTasks:2,explicitRefusalRefundedCredits:600,concurrentLastBalance:{requests:2,accepted:1,rejected402:1,providerSubmissions:1},unfundedRequestsBlockedBeforeProvider:true,crossSourceQuoteRejected:true,duplicateRedemptionDidNotDoubleGrant:true,restartPreservedBalance:true,otherOwnerIsolated:true,finalBalance:restored.balance,sourceTotals:restored.sourceTotals,controlledProviderSubmissions:state.submissions,testDirectoryRemovedOnExit:true};
  await mkdir(reportDirectory,{recursive:true});await writeFile(join(reportDirectory,'http-acceptance.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
} finally {await app?.close();await rm(directory,{recursive:true,force:true});}
