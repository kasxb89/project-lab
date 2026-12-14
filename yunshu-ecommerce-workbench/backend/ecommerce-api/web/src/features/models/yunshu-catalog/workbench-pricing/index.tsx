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
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import { retailErrorMessage, useWorkbenchPrices } from './api'
import { PriceEditor } from './price-editor'
import { SalePriceRows } from './price-list'
import type { RetailBook, RetailEntry } from './types'

export function WorkbenchPricing() {
  const prices = useWorkbenchPrices()
  const { t } = useTranslation()
  if (!prices.allowed) return null
  if (prices.query.isError) {
    return (
      <ErrorState
        title={t('Failed to load workbench sale prices')}
        description={retailErrorMessage(prices.query.error)}
        onRetry={() => void prices.query.refetch()}
      />
    )
  }
  if (!prices.query.isFetchedAfterMount || !prices.query.data) {
    return <LoadingState message={t('Loading workbench sale prices')} />
  }
  return (
    <PricingTable
      key={prices.userId}
      book={prices.query.data}
      canEdit={prices.canEdit}
      refreshing={prices.query.isFetching}
      saving={prices.save.isPending}
      onRefresh={() => prices.query.refetch()}
      onSave={async (id, priceCny, book) => {
        await prices.save.mutateAsync({ id, priceCny, book })
      }}
    />
  )
}
function PricingTable(props: {
  book: RetailBook
  canEdit: boolean
  refreshing: boolean
  saving: boolean
  onRefresh: () => Promise<unknown>
  onSave: (id: string, priceCny: string, book: RetailBook) => Promise<void>
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [resolution, setResolution] = useState('all')
  const [editing, setEditing] = useState<{
    entry: RetailEntry
    book: RetailBook
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const unitLabel = (unit: RetailEntry['unit']) => {
    if (unit === 'image') return t('CNY / image')
    if (unit === 'second') return t('CNY / output second')
    if (unit === 'character') return t('CNY / billed character')
    return t('CNY / video (fixed specification)')
  }
  const visible = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    return props.book.entries.filter(
      (entry) =>
        (kind === 'all' || entry.kind === kind) &&
        (resolution === 'all' || entry.resolution === resolution) &&
        (!needle ||
          [
            entry.id,
            entry.modelId,
            entry.modelName || '',
            entry.resolution || '',
            JSON.stringify(entry.params || {}),
          ].some((value) => value.toLocaleLowerCase().includes(needle)))
    )
  }, [props.book, search, kind, resolution])
  const resolutions = [
    ...new Set(
      props.book.entries
        .map((entry) => entry.resolution)
        .filter((value): value is string => Boolean(value))
    ),
  ].sort()
  return (
    <section
      aria-label={t('Workbench sale prices')}
      className='min-w-0 space-y-4'
    >
      <div className='flex shrink-0 flex-wrap items-start justify-between gap-3'>
        <div className='min-w-0 space-y-1'>
          <h2 className='text-lg font-semibold'>
            {t('Workbench sale prices')}
          </h2>
          <p className='text-muted-foreground text-sm'>
            {t('{{count}} connected price entries', {
              count: props.book.entries.length,
            })}
          </p>
          <p className='text-muted-foreground text-sm'>
            {t('Effective price version')}:{' '}
            <code title={props.book.revision}>
              {props.book.revision.slice(0, 12)}
            </code>
          </p>
        </div>
        <Button
          variant='outline'
          size='sm'
          disabled={props.refreshing || props.saving}
          onClick={() => void props.onRefresh()}
        >
          {t('Refresh sale prices')}
        </Button>
      </div>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Price changes apply only to newly confirmed tasks. Existing tasks keep their confirmed price version.'
        )}
      </p>
      <div className='grid shrink-0 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]'>
        <label className='min-w-0 space-y-1 text-sm'>
          <span className='block whitespace-normal'>
            {t('Search workbench models and specifications')}
          </span>
          <Input
            value={search}
            maxLength={256}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className='min-w-0 space-y-1 text-sm'>
          <span className='block'>{t('Type')}</span>
          <NativeSelect
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <NativeSelectOption value='all'>{t('All')}</NativeSelectOption>
            <NativeSelectOption value='image'>{t('Image')}</NativeSelectOption>
            <NativeSelectOption value='video'>{t('Video')}</NativeSelectOption>
            <NativeSelectOption value='audio'>{t('Audio')}</NativeSelectOption>
          </NativeSelect>
        </label>
        <label className='min-w-0 space-y-1 text-sm'>
          <span className='block'>{t('Resolution')}</span>
          <NativeSelect
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
          >
            <NativeSelectOption value='all'>{t('All')}</NativeSelectOption>
            {resolutions.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      </div>
      <SalePriceRows
        entries={visible}
        canEdit={props.canEdit}
        refreshing={props.refreshing}
        unitLabel={unitLabel}
        onEdit={(entry) => {
          setError(null)
          setEditing({ entry, book: props.book })
        }}
      />
      {editing && props.canEdit && (
        <PriceEditor
          entry={editing.entry}
          revision={editing.book.revision}
          saving={props.saving}
          unit={unitLabel(editing.entry.unit)}
          error={error}
          onClose={() => setEditing(null)}
          onReload={() => {
            setEditing(null)
            void props.onRefresh()
          }}
          onSave={async (price) => {
            try {
              await props.onSave(editing.entry.id, price, editing.book)
              setEditing(null)
              toast.success(t('Workbench sale price saved'))
            } catch (failure) {
              setError(retailErrorMessage(failure))
            }
          }}
        />
      )}
    </section>
  )
}
