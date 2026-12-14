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
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { toIntlLocale } from '@/i18n/languages'

import type { YunshuModelCatalog } from './types'

export function CatalogSourceDetails(props: {
  catalog: YunshuModelCatalog
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const catalog = props.catalog
  const checkedAt = new Date(catalog.source.catalog.checkedAt)
  const blocked = catalog.verification.knownIssues.some(
    (issue) =>
      (issue.id === 'ycapi-mj_imagine' || issue.modelId === 'mj_imagine') &&
      issue.status === 'blocked'
  )
  return (
    <Dialog
      open
      title={t('Source and pricing details')}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      contentClassName='sm:max-w-4xl'
    >
      <div className='space-y-3'>
        <Alert>
          <AlertTitle>
            {t(
              'Node is the only pricing authority. This catalog does not quote or settle charges.'
            )}
          </AlertTitle>
          <AlertDescription className='space-y-1'>
            <p>{t('Images: procurement cost + CNY 0.10 per output image.')}</p>
            <p>
              {t(
                'Videos: procurement cost + CNY 0.10 per generated output second across copies. Reference input seconds receive no extra markup.'
              )}
            </p>
            <p>
              {t(
                'Only retail prices below the comparable official price are listed. Channels are pinned by parameter combination.'
              )}
            </p>
            <p>
              {t(
                'Native credits require an explicit verified CNY conversion. Token-metered charges remain estimates until actual CNY cost is verified.'
              )}
            </p>
          </AlertDescription>
        </Alert>
        <p className='text-muted-foreground text-xs'>
          {t(
            'Only free snapshot checks are recorded. Paid generation for every model is unverified.'
          )}
        </p>
        <p className='text-muted-foreground text-xs'>
          {t(
            'Current account availability is unknown. Catalog registration does not imply a configured gateway channel.'
          )}
        </p>
        {blocked && (
          <Alert variant='destructive'>
            <AlertDescription>
              {t(
                'MJ multi-reference quoting is blocked in the recorded checks; text-to-image remains listed.'
              )}
            </AlertDescription>
          </Alert>
        )}
        <p className='text-muted-foreground text-xs'>
          {t(
            '{{count}} verified price rows. Text and audio input/output are priced separately.',
            {
              count: catalog.models.reduce(
                (total, model) => total + (model.priceRows?.length || 0),
                0
              ),
            }
          )}
        </p>
        <dl className='text-muted-foreground grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]'>
          <dt>{t('Models')}</dt>
          <dd>
            {String(
              catalog.verification.sourceChecks.approvedModels ?? t('Unknown')
            )}
          </dd>
          <dt>{t('Price list by parameters')}</dt>
          <dd>
            {String(
              catalog.verification.sourceChecks.parameterPriceRows ??
                t('Unknown')
            )}
          </dd>
          <dt>{t('Paid generation calls during snapshot sync')}</dt>
          <dd>{catalog.verification.generationCallsThisSync}</dd>
          <dt>{t('Catalog snapshot')}</dt>
          <dd>
            {catalog.source.catalog.file} · v{catalog.source.catalog.version} ·{' '}
            {Number.isNaN(checkedAt.getTime())
              ? catalog.source.catalog.checkedAt
              : checkedAt.toLocaleString(locale)}
          </dd>
          <dt>{t('Catalog SHA-256')}</dt>
          <dd className='flex min-w-0 items-center gap-1'>
            <code className='break-all'>{catalog.source.catalog.sha256}</code>
            <CopyButton
              value={catalog.source.catalog.sha256}
              aria-label={t('Copy catalog hash')}
              className='size-6'
            />
          </dd>
          <dt>{t('Web contract')}</dt>
          <dd>
            {catalog.source.contract.file} · v{catalog.source.contract.version}{' '}
            · {catalog.source.contract.updatedAt}
          </dd>
          <dt>{t('Contract SHA-256')}</dt>
          <dd className='flex min-w-0 items-center gap-1'>
            <code className='break-all'>{catalog.source.contract.sha256}</code>
            <CopyButton
              value={catalog.source.contract.sha256}
              aria-label={t('Copy contract hash')}
              className='size-6'
            />
          </dd>
        </dl>
        <CodeBlock
          code={JSON.stringify(
            {
              source: catalog.source,
              execution: catalog.execution,
              pricing: catalog.pricing,
              verification: catalog.verification,
            },
            null,
            2
          )}
          language='json'
          title={t('Source evidence')}
          maxExpandedLines={12}
          enableCollapse={false}
        />
      </div>
    </Dialog>
  )
}
