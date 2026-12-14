import test from 'node:test';
import assert from 'node:assert/strict';
import { CREDITS_PER_CNY, creditsPerCnyFromEnv } from './credit-policy.mjs';

test('本地积分固定每元1000；未配置不再阻止新报价的换算', () => {
  assert.equal(CREDITS_PER_CNY, 1000);
  for (const value of [undefined, '', '  ', '1000', ' 1000 ']) {
    assert.equal(creditsPerCnyFromEnv({CREDIT_BILLING_CREDITS_PER_CNY:value}),1000);
  }
});

test('旧比例或非法配置必须明确失败，不能悄悄按错误比例启用服务', () => {
  for (const value of ['1','100','999','1001','-1','Infinity','NaN',1000,null]) {
    assert.throws(()=>creditsPerCnyFromEnv({CREDIT_BILLING_CREDITS_PER_CNY:value}),/必须为 1000/);
  }
});
