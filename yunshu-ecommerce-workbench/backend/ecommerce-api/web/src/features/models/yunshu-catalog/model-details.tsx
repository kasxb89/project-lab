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
import { useTranslation } from 'react-i18next'

import { CodeBlock } from '@/components/ai-elements/code-block'
import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'

import type { YunshuModel } from './types'

export function YunshuModelDetails(props: {
  model: YunshuModel
  onClose: () => void
}) {
  const { t } = useTranslation()
  const model = props.model
  const schema = JSON.stringify(
    {
      paramSchema: model.paramSchema,
      linkages: model.linkages,
      ...(model.frameReferenceExclusive !== undefined
        ? { frameReferenceExclusive: model.frameReferenceExclusive }
        : {}),
      ...(model.maxPromptChars !== undefined
        ? { maxPromptChars: model.maxPromptChars }
        : {}),
    },
    null,
    2
  )
  return (
    <Dialog
      open
      title={model.name}
      description={model.id}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      contentClassName='sm:max-w-5xl'
    >
      <div className='space-y-4'>
        <dl className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm'>
          <dt>{t('Web model ID')}</dt>
          <dd className='flex min-w-0 items-center gap-1'>
            <code className='break-all'>{model.id}</code>
            <CopyButton value={model.id} aria-label={t('Copy Web model ID')} />
          </dd>
          <dt>{t('Upstream model ID')}</dt>
          <dd className='flex min-w-0 items-center gap-1'>
            <code className='break-all'>{model.upstreamModelId}</code>
            <CopyButton
              value={model.upstreamModelId}
              aria-label={t('Copy upstream model ID')}
            />
          </dd>
          <dt>{t('Provider')}</dt>
          <dd>{model.provider}</dd>
          <dt>{t('Source catalog name')}</dt>
          <dd>{model.catalogName || model.name}</dd>
        </dl>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Source metadata only. Prices are shown only for connected workbench models above.'
          )}
        </p>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='font-medium'>{t('Native parameter schema')}</h3>
          <CopyButton
            value={schema}
            aria-label={t('Copy parameter schema')}
            variant='outline'
            size='sm'
          >
            {t('Copy')}
          </CopyButton>
        </div>
        <CodeBlock
          code={schema}
          language='json'
          title={t('Native parameter schema')}
          enableCollapse={false}
          maxExpandedLines={18}
          showLineNumbers
        />
      </div>
    </Dialog>
  )
}
