import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { rechargeAmount, rechargeOffer, validRechargePolicy } from '../src/recharge-amount.mjs';
import { accountOrderMatchesIntent, mergeAccountOrder, orderCreationRejected } from '../src/account-payment-state.mjs';
import { RechargeAmountForm, RechargeOrderDetails } from './testing/recharge-components.mjs';

const policy={kind:'custom',amountUnit:'fen',minAmount:1,maxAmount:10000000,stepAmount:1,creditsPerCny:1000,days:730};
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const text=node=>React.Children.toArray(node?.props.children).map(value=>typeof value==='string'||typeof value==='number'?value:React.isValidElement(value)?text(value):'').join('');
const form=(patch={})=>RechargeAmountForm({value:'12.34',policy,paymentReady:true,pending:null,loading:false,onChange:()=>{},onReview:()=>{},onResume:()=>{},...patch});
const intent={amount:'12.34',paymentMethod:'wechat',idempotencyKey:'same-original-key'};
const order={id:'original-order',clientRequestId:intent.idempotencyKey,offer:rechargeOffer('12.34',policy),amount:1234,currency:'CNY',paymentMethod:'wechat',status:'pending',createdAt:'2026-10-28T00:00:00Z',updatedAt:'2026-10-28T00:00:00Z'};

test('自选金额用整数分精确转换，不使用套餐数量或四舍五入多余小数',()=>{
  assert.deepEqual(rechargeAmount('0.01',policy),{amount:1,yuan:'0.01',credits:10});
  assert.deepEqual(rechargeAmount('12.34',policy),{amount:1234,yuan:'12.34',credits:12340});
  assert.deepEqual(rechargeAmount('100000',policy),{amount:10000000,yuan:'100000.00',credits:100000000});
  assert.equal(rechargeAmount(' .50 ',policy).yuan,'0.50');
  assert.equal(rechargeAmount('00012.30',policy).yuan,'12.30');
  for(const value of ['','0','0.001','1.999','-1','+1','1e2','NaN','Infinity','100000.01','1,000','1 0','0000000000000000000000001','１２'])assert.equal(rechargeAmount(value,policy),undefined,value);
});
test('充值规则缺失或换算率/单位未确认时拒绝预览，不补假默认价',()=>{
  for(const value of [undefined,null,{}, {...policy,creditsPerCny:1250},{...policy,amountUnit:'yuan'},{...policy,days:undefined},{...policy,stepAmount:100}]){
    assert.equal(validRechargePolicy(value),false);assert.equal(rechargeOffer('12.34',value),undefined);
  }
  assert(validRechargePolicy({...policy,days:null}));
});
test('自选充值只有同额积分和当前政策，不产生折扣/赠送字段',()=>{
  const offer=rechargeOffer('12.34',policy);assert.equal(offer.id,'recharge-custom-1234');assert.equal(offer.credits,12340);assert.equal(offer.days,730);
  assert.equal(offer.original,undefined);assert.equal(offer.discount,undefined);assert.equal(rechargeOffer('12.34',{...policy,days:null}).days,null);
});
test('充值表单真实渲染金额输入、到账积分与现有有效期，没有新购套餐',()=>{
  const html=renderToStaticMarkup(form());
  assert.match(html,/充值金额（元）/);assert.match(html,/12340\.00/);assert.match(html,/730 天有效/);assert.match(html,/最多两位小数/);
  assert.doesNotMatch(html,/会员|套餐|折扣|赠送|企业|长期有效/);
  const tree=form({policy:{...policy,days:null}});assert.match(renderToStaticMarkup(tree),/长期有效/);
});
test('预览只进入费用确认，未配置/无效/待核请求都不能进入新建订单',()=>{
  const accepted=[];
  let prevented=0;const tree=form({onReview:offer=>accepted.push(offer)}),submit=walk(tree).find(node=>node.type==='form');submit.props.onSubmit({preventDefault:()=>prevented++});
  assert.equal(prevented,1);assert.equal(accepted[0].amount,1234);
  for(const patch of [{value:'0.001'},{paymentReady:false},{pending:intent},{disabled:true},{policy:undefined}]){
    const tree=form({...patch,onReview:offer=>accepted.push(offer)}),submit=walk(tree).find(node=>node.type==='form');submit.props.onSubmit({preventDefault(){}});
    assert(walk(tree).find(node=>node.type==='button'&&node.props.className?.includes('ac-recharge-submit')).props.disabled);
  }
  assert.equal(accepted.length,1);
});
test('未配置规则不展示0积分；pending冻结原请求金额并锁定金额输入',()=>{
  const missing=renderToStaticMarkup(form({policy:undefined}));assert.match(missing,/充值规则暂不可用/);assert.doesNotMatch(missing,/到账积分|0\.00/);
  const tree=form({value:'500.00',pending:intent});assert.match(renderToStaticMarkup(tree),/原请求金额 ¥12\.34/);assert.equal(walk(tree).find(node=>node.type==='input').props.disabled,true);
});
test('金额快捷项只是输入值，非法的指数或多余小数不能被选中',()=>{
  let value;const tree=form({value:'1e1',onChange:next=>value=next}),buttons=walk(tree).filter(node=>node.type==='button'&&node.props.type==='button');assert(buttons.every(node=>!node.props['aria-pressed']));
  buttons.find(node=>text(node)==='¥50').props.onClick();assert.equal(value,'50.00');
});
test('新充值订单强绑原金额/币种/到账额/方式/编号，不用今天有效期拒绝历史原单',()=>{
  assert(accountOrderMatchesIntent(order,intent));assert(accountOrderMatchesIntent({...order,offer:{...order.offer,days:30}},intent));
  for(const patch of [{amount:1235},{currency:'USD'},{offer:{...order.offer,amount:999}},{offer:{...order.offer,id:'other'}},{offer:{...order.offer,credits:999999}},{paymentMethod:'alipay'},{clientRequestId:'new-key'}])assert.equal(accountOrderMatchesIntent({...order,...patch},intent),false);
  const legacy={...order,offer:{...order.offer,id:'old-monthly',credits:3000,days:30}};assert(accountOrderMatchesIntent(legacy,{offerId:'old-monthly',paymentMethod:'wechat',idempotencyKey:intent.idempotencyKey}));
});
test('同单异常快照不能改冻结金额或到账积分，真实终态仍单调推进',()=>{
  assert.equal(mergeAccountOrder(order,{...order,status:'paid',amount:50000}),order);
  assert.equal(mergeAccountOrder(order,{...order,status:'paid',offer:{...order.offer,credits:100}}),order);
  assert.equal(mergeAccountOrder(order,{...order,status:'paid',offer:{...order.offer,days:null}}),order);
  assert.equal(mergeAccountOrder(order,{...order,status:'paid'}).status,'paid');
});
test('确认页显示历史冻结订单，当前充值规则不会重算历史积分/有效期',()=>{
  const historical={...order,amount:9900,offer:{...order.offer,name:'历史月卡',credits:123.45,days:30}};
  const html=renderToStaticMarkup(RechargeOrderDetails({offer:historical.offer,order:historical,sourceLabel:'Web'}));assert.match(html,/99\.00/);assert.match(html,/123\.45/);assert.match(html,/30 天有效/);assert.doesNotMatch(html,/99000|730|优惠/);
});
test('未付款/未知结果只显示应付和预计积分，不把报价冒充已实付到账',()=>{
  for(const status of ['creating','creation_unknown','pending','failed','cancelled']){
    const html=renderToStaticMarkup(RechargeOrderDetails({offer:order.offer,order:{...order,status},sourceLabel:'Web'}));assert.match(html,/应付金额/);assert.match(html,/预计到账积分/);assert.doesNotMatch(html,/实付金额/);
  }
  const html=renderToStaticMarkup(RechargeOrderDetails({offer:order.offer,order:{...order,status:'paid'},sourceLabel:'Web'}));assert.match(html,/实付金额/);assert.doesNotMatch(html,/预计到账积分/);
});
test('只有已证明创建前失败才解锁，未知网关及带order结果不能清原请求',()=>{
  assert(orderCreationRejected({status:400,data:{code:'OFFER_RETIRED'}}));assert(orderCreationRejected({status:400,data:{code:'INVALID_RECHARGE_AMOUNT'}}));
  assert.equal(orderCreationRejected({status:400,data:{}}),false);assert.equal(orderCreationRejected({status:400,data:{code:'INVALID_RECHARGE_AMOUNT',order}}),false);
});
test('全局充值入口和旧plans兼容均进入自选充值，没有正式可达套餐营销',async()=>{
  const [account,shell]=await Promise.all(['../src/AccountWorkspace.tsx','../src/ReplicaShell.tsx'].map(path=>readFile(new URL(path,import.meta.url),'utf8')));
  assert.match(shell,/setAccountModal\('recharge'\)/);assert.doesNotMatch(shell,/setAccountModal\('plans'\)|>订阅<|>会员订阅</);
  assert.match(account,/initialModal==='plans'\?'recharge'/);assert.doesNotMatch(account,/会员订阅套餐|请选择充值套餐|企业套餐|优惠金额/);
});
