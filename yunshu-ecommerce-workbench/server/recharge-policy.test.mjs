import test from 'node:test';
import assert from 'node:assert/strict';
import { RECHARGE_POLICY, rechargeAmountFen, rechargeOffer } from './recharge-policy.mjs';

test('自选金额使用精确整数分，等额换算积分且没有套餐折扣赠送', () => {
  for (const [input, amount] of [['0.01', 1], ['12.34', 1234], [50, 5000], ['900.00', 90000], ['100000.00', 10000000]]) {
    assert.equal(rechargeAmountFen(input), amount);
    const offer = rechargeOffer(amount);
    assert.equal(offer.id, 'recharge-custom-' + amount);
    assert.equal(offer.amount, amount); assert.equal(offer.price, amount / 100);
    assert.equal(offer.credits, amount * 10); assert.equal(offer.kind, 'recharge');
    for (const field of ['discount', 'original', 'bonus', 'benefits']) assert.equal(offer[field], undefined);
  }
  assert.equal(RECHARGE_POLICY.minAmount, 1); assert.equal(RECHARGE_POLICY.maxAmount, 10000000);
});
test('金额精度、边界与非十进制输入拒绝，不四舍五入扣款', () => {
  for (const value of [undefined, null, true, {}, [], '', ' 1.00', '1.00 ', '01.00', '.01', '1.', '+1', '-1', '0', '0.00', '0.001', '1e2', '100000.01', '100001', Infinity, NaN, 0.1 + 0.2]) {
    assert.throws(() => rechargeAmountFen(value), error => error.code === 'INVALID_RECHARGE_AMOUNT', String(value));
  }
});
