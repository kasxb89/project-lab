import { createInstance } from 'i18next'
import { expect, test } from 'vitest'

import { resources } from './config'

test.each(Object.keys(resources))(
  '%s loads retail pricing strings from the actual translation namespace',
  async (language) => {
    const instance = createInstance()
    await instance.init({ resources, lng: language, fallbackLng: false })
    const labels = [
      'Workbench sale prices',
      'Edit workbench sale price',
      'CNY / output second',
      'SALE_PRICE_CHANGED',
      'Source metadata only. Prices are shown only for connected workbench models above.',
      'Manage image and video sale prices in Web models. Prices for the connected DeepSeek text model on this page also apply to the workbench.',
    ]
    for (const key of labels) {
      expect(instance.exists(key)).toBe(true)
      if (language === 'zhCN' || language === 'zhTW') {
        expect(instance.t(key)).not.toBe(key)
      }
    }
    if (language === 'zhCN') {
      expect(instance.t('Workbench sale prices')).toBe('工作台生效售价')
      expect(
        instance.t('{{count}} connected price entries', { count: 9 })
      ).toBe('9 个已接通规格')
    }
  }
)
