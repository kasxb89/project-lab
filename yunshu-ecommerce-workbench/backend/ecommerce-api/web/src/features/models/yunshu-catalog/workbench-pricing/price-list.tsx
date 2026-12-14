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

import {
  StaticDataTable,
  type StaticDataTableColumn,
} from '@/components/data-table'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'

import { formatCatalogCny } from '../price-format'
import type { RetailEntry } from './types'

export function SalePriceRows(props: {
  entries: RetailEntry[]
  canEdit: boolean
  refreshing: boolean
  unitLabel: (unit: RetailEntry['unit']) => string
  onEdit: (entry: RetailEntry) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const wide = useMediaQuery('(min-width: 1024px)')
  const editButton = (entry: RetailEntry) => (
    <Button
      variant='outline'
      size='sm'
      className='h-auto min-h-7 whitespace-normal'
      aria-label={t('Edit sale price: {{name}}', {
        name: `${entry.modelName || entry.modelId} ${entry.resolution || ''}`.trim(),
      })}
      disabled={props.refreshing}
      onClick={() => props.onEdit(entry)}
    >
      {t('Edit sale price')}
    </Button>
  )
  if (!props.entries.length) {
    return <EmptyState title={t('No matching sale prices')} />
  }
  if (!wide) {
    return (
      <ul
        aria-label={t('Workbench sale prices')}
        className='bg-card divide-y rounded-lg border'
      >
        {props.entries.map((entry) => (
          <li key={entry.id} className='min-w-0 space-y-3 p-3 sm:p-4'>
            <PriceModel entry={entry} />
            <div className='flex flex-wrap items-end justify-between gap-3'>
              <div className='min-w-0 space-y-1'>
                <p className='text-lg font-semibold tabular-nums'>
                  {formatCatalogCny(Number(entry.priceCny), locale)}
                </p>
                <p className='text-muted-foreground text-sm'>
                  {props.unitLabel(entry.unit)}
                </p>
              </div>
              {props.canEdit && editButton(entry)}
            </div>
          </li>
        ))}
      </ul>
    )
  }
  const columns: StaticDataTableColumn<RetailEntry>[] = [
    {
      id: 'model',
      header: t('Model'),
      className: 'w-[40%]',
      cell: (entry) => <PriceModel entry={entry} />,
    },
    {
      id: 'unit',
      header: t('Unit'),
      className: 'w-[22%]',
      cell: (entry) => (
        <div>
          <span className='whitespace-normal'>
            {props.unitLabel(entry.unit)}
          </span>
        </div>
      ),
    },
    {
      id: 'price',
      header: t('Sale price (CNY)'),
      className: 'w-[18%]',
      cell: (entry) => (
        <div>
          <span className='font-semibold [overflow-wrap:anywhere] whitespace-normal tabular-nums'>
            {formatCatalogCny(Number(entry.priceCny), locale)}
          </span>
        </div>
      ),
    },
  ]
  if (props.canEdit) {
    columns.push({
      id: 'actions',
      header: t('Actions'),
      className: 'w-[20%]',
      cell: (entry) => (
        <div className='flex justify-start'>{editButton(entry)}</div>
      ),
    })
  }
  return (
    <StaticDataTable
      columns={columns}
      data={props.entries}
      getRowKey={(entry) => entry.id}
      tableClassName='table-fixed [&_td]:align-top [&_td]:whitespace-normal [&_th]:whitespace-normal'
    />
  )
}
function PriceModel(props: { entry: RetailEntry }) {
  const { t } = useTranslation()
  const entry = props.entry
  let kindLabel = t('Video')
  if (entry.kind === 'image') kindLabel = t('Image')
  if (entry.kind === 'audio') kindLabel = t('Audio')
  return (
    <div className='min-w-0 space-y-1 [overflow-wrap:anywhere]'>
      <p className='font-medium'>{entry.modelName || entry.modelId}</p>
      <p className='text-muted-foreground text-xs'>{entry.modelId}</p>
      <p className='text-muted-foreground text-sm'>
        {kindLabel}
        {entry.resolution && ` · ${entry.resolution}`}
      </p>
      {(entry.params || entry.specId) && (
        <Collapsible>
          <CollapsibleTrigger
            render={
              <Button variant='link' size='sm' className='h-auto p-0 text-xs' />
            }
          >
            {t('Parameters')}
          </CollapsibleTrigger>
          <CollapsibleContent className='mt-1 text-xs'>
            {entry.specId && (
              <p className='[overflow-wrap:anywhere]'>{entry.specId}</p>
            )}
            {Object.entries(entry.params || {}).map(([key, value]) => (
              <p key={key}>
                {key}: {String(value)}
              </p>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}
