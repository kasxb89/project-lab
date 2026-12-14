const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if(!build)throw new Error('请使用miniprogram/scripts/check.mjs运行');
const use=name=>require(path.join(build,'lib',name+'.js'));

test('各页面共用的24个读取接口使用实际HTTP与小程序客户端校验，退出后拒绝旧会话',async t=>{
  const {createApp}=await import(pathToFileURL(path.resolve(__dirname,'../../server/app.mjs')).href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'yunshu-mini-read-contract-'));
  let exchanges=0,upstreamRequests=0;
  const app=await createApp({dataDir:directory,providerMode:'mock',stepMs:0,identityRequired:true,
    identityConfig:{secret:'mini-read-contract-only-secret-at-least-32-characters',wechat:{appId:'wx0123456789abcdef',appSecret:'0123456789abcdef0123456789abcdef'}},
    fetchImpl:async address=>{
      upstreamRequests++;
      const url=new URL(String(address));
      assert.equal(url.origin,'https://api.weixin.qq.com','禁止测试调用任何真实模型或其他上游');
      assert.equal(url.pathname,'/sns/jscode2session');exchanges++;
      return Response.json({openid:'o_read_contract_fixture',session_key:'read-contract-fixture-session-key'});
    }});
  t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+(await app.listen(0)).port,memory=new Map(),requests=[];
  const platform={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,value),removeStorageSync:key=>memory.delete(key),
    login:options=>options.success({code:'read-contract-single-use-code'}),
    request:options=>{requests.push({method:options.method,path:new URL(options.url).pathname});void fetch(options.url,{method:options.method,headers:options.header,...(options.data===undefined?{}:{body:JSON.stringify(options.data)})})
      .then(async response=>options.success({statusCode:response.status,data:await response.json()})).catch(()=>options.fail({}));}};
  const sessions=new (use('session').SessionStore)(platform,base);
  let auth;const http=new (use('http').HttpClient)(platform,base,sessions,15000,()=>auth?.invalidate());
  auth=new (use('auth').AuthClient)(platform,http,sessions);
  const workspace=new (use('workspace').WorkspaceApi)(platform,http,sessions,base);
  await auth.restore();assert.equal(auth.snapshot().wechatConfigured,true);assert.equal(auth.snapshot().authenticated,false);
  await assert.rejects(auth.login(false),/同意/);assert.equal(exchanges,0);
  await auth.login(true);assert.equal(exchanges,1);assert.equal(auth.snapshot().authenticated,true);assert.equal(auth.snapshot().profile.contacts.wechat.bound,true);assert.equal(auth.snapshot().profile.clientSource,'miniapp');
  const token=sessions.get().token;
  const account=new (use('account').AccountApi)(workspace),roles=new (use('roles').RolesApi)(workspace);
  const workbench=new (use('workbench').WorkbenchApi)(workspace),agent=new (use('agent').AgentApi)(workspace);
  const library=new (use('agent').LibraryApi)(workspace),examples=new (use('examples').ExamplesApi)(workspace);
  const checks=[
    ['models',()=>workspace.models(),value=>Array.isArray(value.images)&&Array.isArray(value.videos)],
    ['assets',()=>workspace.assets(),Array.isArray],['creative jobs',()=>workspace.tasks(),Array.isArray],
    ['media runtime',()=>workspace.mediaInfo(),value=>value&&typeof value==='object'],
    ['providers',()=>workbench.info(),value=>['mock','live'].includes(value.mode)],
    ['projects',()=>workbench.projects(),Array.isArray],['workbench jobs',()=>workbench.jobs(),Array.isArray],
    ['agent history',()=>agent.list(),Array.isArray],
    ...['prompt','draft','favorite'].map(type=>[type+' records',()=>library.list(type),Array.isArray]),
    ['roles',()=>roles.list(),Array.isArray],['role presets',()=>roles.presets(),Array.isArray],
    ['registration config',()=>roles.registrationConfig(),value=>value&&typeof value==='object'],
    ['registrations',()=>roles.registrations(),Array.isArray],['speech health',()=>roles.health(),value=>value&&typeof value==='object'],
    ['example metrics',()=>examples.metrics(),value=>value&&typeof value==='object'&&!Array.isArray(value)],
    ['account summary',()=>account.summary(),value=>value.currency==='CNY'&&value.ownerId===sessions.get().ownerId],
    ['account offers',()=>account.offers(),value=>Array.isArray(value.subscriptions)&&Array.isArray(value.recharges)],
    ['ledger',()=>account.ledger(),Array.isArray],['reservations',()=>account.reservations(),Array.isArray],
    ['orders',()=>account.orders(),Array.isArray],['invoices',()=>account.invoices(),Array.isArray],['invoice titles',()=>account.titles(),Array.isArray],
  ];
  const results=await Promise.allSettled(checks.map(async([label,read,valid])=>assert(valid(await read()),label+'响应结构不能交给页面')));
  const failures=results.flatMap((result,index)=>result.status==='rejected'?[checks[index][0]+': '+result.reason.message]:[]);
  assert.deepEqual(failures,[]);
  assert.equal(exchanges,1,'入口读取不能触发重新登录');
  assert.equal(upstreamRequests,1,'除一次受控微信校验外，入口读取不能触发模型、支付或其他上游');
  assert.equal(requests.some(item=>item.method!=='GET'&&!item.path.startsWith('/api/auth/')),false,'页面读取不能隐含写入业务或生成');
  await auth.logout();assert.equal(sessions.get(),undefined);
  const revoked=await fetch(base+'/api/assets',{headers:{Authorization:'Bearer '+token}});
  assert.equal(revoked.status,401);
});
