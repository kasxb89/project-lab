import test from 'node:test';
import assert from 'node:assert/strict';
import { RoleRegistrationState, registrationRejected } from '../src/role-registration-state.ts';

const role='role-one',request='request-original';
const job=(overrides={})=>({id:'registration-one',roleId:role,clientRequestId:request,status:'processing',waiting:true,canResume:false,provider:'fake',createdAt:'2026-10-21T00:00:00.000Z',updatedAt:'2026-10-21T00:00:01.000Z',...overrides});
const deferred=()=>{let resolve;return {promise:new Promise(done=>{resolve=done;}),resolve:value=>resolve(value)};};
function fixture(owner='owner-one',values=new Map()) {
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  const state=new RoleRegistrationState(storage,id=>`workspace.${owner}.role.registration.intent.${id}`);state.select(role);
  return {state,values,storage};
}

test('角色提交：提交前持久标识，断连后重开只查原请求，旧 failed/null 不能解锁重试',()=>{
  const {state,values}=fixture(),ticket=state.beginSubmission(request);
  assert.equal(values.size,1);state.rejectSubmission(ticket,new TypeError('Failed to fetch'));
  const reopened=fixture('owner-one',values).state;
  assert.deepEqual(reopened.intent,{roleId:role,requestId:request});
  assert.equal(reopened.acceptRead(reopened.beginRead(),null),false);
  assert.equal(reopened.acceptRead(reopened.beginRead(),job({clientRequestId:'older-request',status:'failed'})),false);
  assert.equal(reopened.job,null);assert.equal(reopened.intent.requestId,request);
  assert.throws(()=>reopened.beginSubmission('new-request'),/核对原角色提交/);
  assert.equal(values.size,1);
  assert.equal(reopened.acceptRead(reopened.beginRead(),job({status:'failed',waiting:false})),true);
  assert.equal(reopened.intent,null);assert.equal(values.size,0);assert.equal(reopened.job.status,'failed');
});

test('角色提交：确定拒绝不遗留 unknown，允许用户重新报价后显式新建',()=>{
  for(const error of [{status:400,code:'INVALID_ROLE_MATERIAL'},{status:401},{status:402,code:'INSUFFICIENT_CREDITS'},{status:409,code:'CREDIT_QUOTE_CHANGED'},{status:409,code:'ROLE_REGISTRATION_EXISTS'},{status:503,code:'ROLE_REGISTRATION_UNAVAILABLE'}]){
    const {state,values}=fixture(),ticket=state.beginSubmission(request);
    assert.equal(state.rejectSubmission(ticket,error),true);assert.equal(state.intent,null);assert.equal(values.size,0);
    assert.equal(state.acceptRead(state.beginRead(),null),true);
    assert.equal(state.beginSubmission('new-explicit-request').requestId,'new-explicit-request');
  }
  for(const error of [new Error('lost response'),{status:500},{status:502},{status:503},{status:409,code:'UNKNOWN_CONFLICT'}])assert.equal(registrationRejected(error),false);
});

test('角色提交：初次 GET 晚于创建返回 null 或旧 failed，不覆盖已确认注册',async()=>{
  for(const stale of [null,job({id:'older',clientRequestId:'old-request',status:'failed'})]){
    const {state}=fixture(),read=state.beginRead(),response=deferred();
    const late=response.promise.then(value=>state.acceptRead(read,value));
    const ticket=state.beginSubmission(request);assert.equal(state.acceptSubmission(ticket,job()),true);
    response.resolve(stale);assert.equal(await late,false);assert.equal(state.job.id,'registration-one');assert.equal(state.intent,null);
  }
});

test('角色查询：只接受最新开始的查询，同注册旧快照和空响应不倒退 ready',()=>{
  const {state}=fixture(),one=state.beginRead(),two=state.beginRead();
  const ready=job({status:'ready',updatedAt:'2026-10-21T00:00:03.000Z'});
  assert.equal(state.acceptRead(two,ready),true);assert.equal(state.acceptRead(one,job()),false);
  assert.equal(state.acceptRead(state.beginRead(),job()),false);assert.equal(state.acceptRead(state.beginRead(),null),false);
  assert.equal(state.job.status,'ready');
});

test('角色隔离：不同 owner 与 role 恢复自己的 request ID，旧角色回调无权更新当前角色',()=>{
  const {state,values}=fixture(),ticket=state.beginSubmission(request);
  const otherOwner=fixture('owner-two',values).state;assert.equal(otherOwner.intent,null);
  state.select('role-two');assert.equal(state.intent,null);assert.equal(state.acceptSubmission(ticket,job()),false);
  state.beginSubmission('request-two');
  state.select(role);assert.equal(state.intent.requestId,request);
  state.select('role-two');assert.equal(state.intent.requestId,'request-two');
  assert.equal(values.size,2);
});

test('角色提交：清理当前请求不会删除其他标签页新写的待查请求',()=>{
  const {state,storage}=fixture(),ticket=state.beginSubmission(request);
  storage.setItem('workspace.owner-one.role.registration.intent.'+role,JSON.stringify({roleId:role,requestId:'other-tab-request'}));
  assert.equal(state.acceptSubmission(ticket,job()),true);
  assert.equal(fixture('owner-one',new Map([['workspace.owner-one.role.registration.intent.'+role,storage.getItem('workspace.owner-one.role.registration.intent.'+role)]])).state.intent.requestId,'other-tab-request');
});

test('角色提交：浏览器存储写失败或静默丢写，在发送 POST 前阻止提交',()=>{
  for(const setItem of [()=>{throw new Error('QuotaExceeded');},()=>{}]){
    const state=new RoleRegistrationState({getItem:()=>null,setItem,removeItem:()=>{}},id=>id);state.select(role);
    let postCount=0;
    assert.throws(()=>{state.beginSubmission(request);postCount++;});assert.equal(postCount,0);
  }
});

test('角色提交：错误 role/request 的响应不能解除原请求未知状态',()=>{
  const {state}=fixture(),ticket=state.beginSubmission(request);
  assert.equal(state.acceptSubmission(ticket,job({roleId:'other-role'})),false);
  assert.equal(state.acceptSubmission(ticket,job({clientRequestId:'other-request'})),false);
  assert.equal(state.acceptRead(state.beginRead(),job({roleId:'other-role'})),false);
  assert.equal(state.intent.requestId,request);
});

test('角色动作：停止/恢复后的快照不被操作前 GET 覆盖，切换角色不接收旧动作',()=>{
  const {state}=fixture();state.acceptRead(state.beginRead(),job());
  const read=state.beginRead(),action=state.ticket();
  assert.equal(state.acceptAction(action,job({waiting:false,canResume:true,updatedAt:'2026-10-21T00:00:04.000Z'})),true);
  assert.equal(state.acceptRead(read,job()),false);assert.equal(state.job.waiting,false);
  const previous=state.ticket();state.select('role-two');assert.equal(state.acceptAction(previous,job()),false);
});

test('角色提交：旧版本 UUID 意图保守恢复，不自动生成另一个提交',()=>{
  const {storage,values}=fixture();storage.setItem('workspace.owner-one.role.registration.intent.'+role,'abc12345-1234-1234-1234-abc123456789');
  const state=fixture('owner-one',values).state;assert.equal(state.intent.requestId,'abc12345-1234-1234-1234-abc123456789');
  assert.throws(()=>state.beginSubmission('another-request'),/核对原角色提交/);
});
