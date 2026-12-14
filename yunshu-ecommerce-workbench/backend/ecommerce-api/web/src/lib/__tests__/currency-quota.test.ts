/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { afterEach, beforeEach, expect, test } from 'vitest'

import { formatTaskUsageUnitPrice } from '@/features/pricing/lib/dynamic-price'
import { formatRequestPrice } from '@/features/pricing/lib/price'
import {
  formatBillingCurrencyFromUSD,
  formatCurrencyFromUSD,
  formatLocalCurrencyAmount,
  formatQuotaWithCurrency,
} from '@/lib/currency'
import {
  formatLogQuota,
  getEditableQuotaStep,
  parseQuotaFromDollars,
  quotaUnitsToDollars,
  quotaUnitsToEditableAmount,
} from '@/lib/format'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

const workbenchCurrency = {
  ...DEFAULT_CURRENCY_CONFIG,
  quotaDisplayType: 'CNY' as const,
  quotaUnitsPerCny: 100000,
  usdExchangeRate: 7.3,
}

beforeEach(() => {
  useSystemConfigStore.getState().setConfig({ currency: workbenchCurrency })
})

afterEach(() => {
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
})

test('shows 200 product credits as CNY 0.20 independently of the real USD exchange rate', () => {
  expect(formatQuotaWithCurrency(20000, { locale: 'en-US' })).toBe('¥0.2')
  expect(formatLogQuota(175200)).toBe('¥1.752')
  expect(formatQuotaWithCurrency(-20000, { locale: 'en-US' })).toBe('-¥0.2')
  expect(formatLocalCurrencyAmount(0.2, { locale: 'en-US' })).toBe('¥0.2')
})

test('continues valuing one real supplier USD at CNY 7.30', () => {
  expect(formatCurrencyFromUSD(1, { locale: 'en-US' })).toBe('¥7.3')
})

test('displays canonical native model prices through their raw quota cash basis', () => {
  expect(formatBillingCurrencyFromUSD(0.2, { locale: 'en-US' })).toBe('¥1')
  expect(
    formatTaskUsageUnitPrice(0.2, {
      tokenUnit: 'M',
      showRechargePrice: true,
      priceRate: 2,
      usdExchangeRate: 7.3,
    })
  ).toBe('¥1')
  expect(
    formatRequestPrice(
      {
        id: 1,
        model_name: 'model-a',
        quota_type: 1,
        model_price: 0.2,
        model_ratio: 1,
        completion_ratio: 1,
        enable_groups: ['default'],
      },
      true,
      2,
      7.3
    )
  ).toBe('¥1')
})

test('converts a CNY 1 quota input into 100000 native units', () => {
  expect(parseQuotaFromDollars(1)).toBe(100000)
  expect(quotaUnitsToDollars(175200)).toBe(1.752)
})

test.each([1, 175200])(
  'preserves every original quota unit when editing %i units',
  (quota) => {
    const editable = quotaUnitsToEditableAmount(quota)
    expect(parseQuotaFromDollars(editable)).toBe(quota)
    expect(getEditableQuotaStep()).toBe(0.00001)
  }
)

test('retains native quota exchange semantics when no workbench basis is configured', () => {
  useSystemConfigStore.getState().setConfig({
    currency: { ...workbenchCurrency, quotaUnitsPerCny: 0 },
  })
  expect(formatQuotaWithCurrency(20000, { locale: 'en-US' })).toBe('¥0.292')
  expect(parseQuotaFromDollars(7.3)).toBe(500000)
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG },
  })
  expect(formatQuotaWithCurrency(20000, { locale: 'en-US' })).toBe('$0.04')
  expect(parseQuotaFromDollars(1)).toBe(500000)
})
