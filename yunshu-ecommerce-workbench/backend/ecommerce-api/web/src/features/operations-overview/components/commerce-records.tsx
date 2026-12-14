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
import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CompactDateTimeRangePicker } from '@/features/usage-logs/components/compact-date-time-range-picker'
import { useMediaQuery } from '@/hooks'
import { toIntlLocale } from '@/i18n/languages'
import { hasPermission } from '@/lib/admin-permissions'
import { formatNumber } from '@/lib/format'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import {
  getCommerceRecords,
  type CommerceRecord,
  type CommerceRecordFilters,
} from '../commerce-records-api'
import { OverviewSectionHeader } from './overview-section-header'

const initialFilters: CommerceRecordFilters = {
  kind: 'orders',
  clientSource: 'all',
  status: 'all',
  search: '',
  page: 1,
  pageSize: 20,
}

export function CommerceRecordsSection() {
  const user = useAuthStore((state) => state.auth.user)
  if (
    !user ||
    user.role < ROLE.ADMIN ||
    !hasPermission(user, 'operations', 'read')
  ) {
    return null
  }
  return (
    <CommerceRecordsReader
      key={`${user.id}:${user.role}`}
      userId={user.id}
      role={user.role}
    />
  )
}

function CommerceRecordsReader(props: { userId: number; role: number }) {
  const { t, i18n } = useTranslation()
  const narrowLayout = useMediaQuery('(max-width: 1023px)')
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [filters, setFilters] = useState<CommerceRecordFilters>(initialFilters)
  const [draft, setDraft] = useState<CommerceRecordFilters>(initialFilters)
  const query = useQuery({
    queryKey: ['commerce-records', props.userId, props.role, filters],
    queryFn: ({ signal }) => getCommerceRecords(filters, signal),
    gcTime: 0,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const data = query.isError ? undefined : query.data
  const cardLayout = narrowLayout || data?.items.length === 0
  const sourceNames = {
    all: t('All clients'),
    web: t('Web'),
    miniapp: t('WeChat mini program'),
    unknown: t('Historical / unknown'),
  }
  const statusNames = {
    all: t('All statuses'),
    creating: t('Creating'),
    creation_unknown: t('Payment creation unknown'),
    pending: t('Pending'),
    paid: t('Paid'),
    failed: t('Failed'),
    expired: t('Expired'),
    cancelled: t('Cancelled'),
    subscription: t('Subscription'),
    recharge: t('Recharge'),
    redeem: t('Redeem'),
    consume: t('Consumption'),
    refund: t('Returned credits'),
    expire: t('Expired credits'),
  }
  const statuses =
    filters.kind === 'orders'
      ? ([
          'all',
          'creating',
          'creation_unknown',
          'pending',
          'paid',
          'failed',
          'expired',
          'cancelled',
        ] as const)
      : ([
          'all',
          'subscription',
          'recharge',
          'redeem',
          'consume',
          'refund',
          'expire',
        ] as const)
  const statusItems = statuses.map((value) => ({
    value,
    label: statusNames[value],
  }))
  const number = (value: number) => formatNumber(value, locale)
  // Gateway display preferences may use USD or raw quotas. This ledger is CNY.
  const money = (minor: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'CNY',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minor / 100)
  const date = (value: string | undefined) =>
    value ? new Date(value).toLocaleString(locale) : '—'
  const paymentName = (value: string) => {
    if (['wechat', 'wechat_native', 'wxpay'].includes(value)) {
      return t('WeChat Pay')
    }
    if (value === 'alipay') return t('Alipay')
    if (value === 'unknown') return t('Unknown')
    return value
  }
  const columns: ColumnDef<CommerceRecord>[] = [
    {
      accessorKey: 'id',
      header: filters.kind === 'orders' ? t('Order ID') : t('Ledger ID'),
      size: 250,
      meta: { mobileTitle: true },
      cell: ({ row }) => (
        <span
          className='block max-w-64 truncate font-mono text-xs'
          title={row.original.id}
        >
          {row.original.id}
        </span>
      ),
    },
    {
      accessorKey: 'ownerId',
      header: t('Account'),
      size: 160,
      cell: ({ row }) => (
        <span className='block max-w-40 truncate' title={row.original.ownerId}>
          {row.original.ownerId}
        </span>
      ),
    },
    {
      accessorKey: 'clientSource',
      header: t('Client'),
      size: 150,
      cell: ({ row }) => sourceNames[row.original.clientSource],
    },
    {
      id: 'state',
      header: filters.kind === 'orders' ? t('Status') : t('Type'),
      size: 180,
      meta: { mobileBadge: true },
      cell: ({ row }) => {
        const state =
          'status' in row.original
            ? row.original.status
            : row.original.entryType
        return <Badge variant='outline'>{statusNames[state]}</Badge>
      },
    },
  ]
  if (filters.kind === 'orders') {
    columns.push(
      {
        id: 'amount',
        header: t('Amount (CNY)'),
        size: 150,
        cell: ({ row }) =>
          'amountMinor' in row.original ? money(row.original.amountMinor) : '—',
      },
      {
        id: 'credits',
        header: t('Order credits'),
        size: 150,
        cell: ({ row }) =>
          'status' in row.original && row.original.credits !== undefined
            ? number(row.original.credits)
            : '—',
      },
      {
        id: 'payment',
        header: t('Payment method'),
        size: 150,
        cell: ({ row }) =>
          'paymentMethod' in row.original
            ? paymentName(row.original.paymentMethod)
            : '—',
      },
      {
        id: 'paidAt',
        header: t('Paid at'),
        size: 200,
        cell: ({ row }) =>
          'status' in row.original ? date(row.original.paidAt) : '—',
      }
    )
  } else {
    columns.push(
      {
        id: 'delta',
        header: t('Credit change'),
        size: 150,
        cell: ({ row }) =>
          'deltaCredits' in row.original
            ? number(row.original.deltaCredits)
            : '—',
      },
      {
        id: 'reference',
        header: t('Order / task ID'),
        size: 250,
        cell: ({ row }) => {
          if ('status' in row.original) return '—'
          const reference = row.original.orderId ?? row.original.taskId
          return (
            <span
              className='block max-w-64 truncate font-mono text-xs'
              title={reference}
            >
              {reference ?? '—'}
            </span>
          )
        },
      }
    )
  }
  columns.push({
    accessorKey: 'createdAt',
    header: t('Created At'),
    size: 200,
    cell: ({ row }) => date(row.original.createdAt),
  })
  const { table } = useDataTable({
    data: data?.items ?? [],
    columns,
    totalCount: data?.total ?? 0,
    pagination: { pageIndex: filters.page - 1, pageSize: filters.pageSize },
    onPaginationChange: (updater) => {
      const current = {
        pageIndex: filters.page - 1,
        pageSize: filters.pageSize,
      }
      const next = typeof updater === 'function' ? updater(current) : updater
      setFilters((previous) => ({
        ...previous,
        page: next.pageIndex + 1,
        pageSize: next.pageSize,
      }))
    },
    manualPagination: true,
    manualFiltering: true,
    enableSorting: false,
    enableRowSelection: false,
    columnVisibilityStorageKey: false,
    columnSizingStorageKey: false,
  })
  function changeClient(value: unknown) {
    if (
      value !== 'all' &&
      value !== 'web' &&
      value !== 'miniapp' &&
      value !== 'unknown'
    ) {
      return
    }
    setFilters((previous) => ({ ...previous, clientSource: value, page: 1 }))
    setDraft((previous) => ({ ...previous, clientSource: value, page: 1 }))
  }
  function changeKind(value: unknown) {
    if (value !== 'orders' && value !== 'ledger') return
    setFilters((previous) => ({
      ...previous,
      kind: value,
      status: 'all',
      page: 1,
    }))
    setDraft((previous) => ({
      ...previous,
      kind: value,
      status: 'all',
      page: 1,
    }))
  }
  if (query.data === null) return null
  return (
    <section
      aria-label={t('Payment reconciliation')}
      className='bg-card min-w-0 space-y-4 overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'
    >
      <div className='flex items-start justify-between gap-3'>
        <OverviewSectionHeader
          title={t('Payment reconciliation')}
          description={t(
            'Web payments, including WeChat scan payments, remain attributed to Web.'
          )}
        />
        <Button
          variant='outline'
          size='sm'
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch()
          }}
        >
          {t('Refresh')}
        </Button>
      </div>
      <Tabs value={filters.clientSource} onValueChange={changeClient}>
        <TabsList
          aria-label={t('Client')}
          className='max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto'
        >
          {(['all', 'web', 'miniapp', 'unknown'] as const).map((source) => (
            <TabsTrigger key={source} value={source} className='min-h-9 px-3'>
              {sourceNames[source]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Tabs value={filters.kind} onValueChange={changeKind}>
        <TabsList aria-label={t('Record type')} variant='line'>
          <TabsTrigger value='orders' className='px-3'>
            {t('Payment orders')}
          </TabsTrigger>
          <TabsTrigger value='ledger' className='px-3'>
            {t('Credit ledger')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <form
        className='flex flex-wrap items-center gap-2'
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({
            ...draft,
            page: 1,
            pageSize: filters.pageSize,
            search: draft.search.trim(),
          })
        }}
      >
        <div className='w-full min-w-0 sm:w-80'>
          <CompactDateTimeRangePicker
            start={draft.from === undefined ? undefined : new Date(draft.from)}
            end={draft.to === undefined ? undefined : new Date(draft.to)}
            onChange={(range) =>
              setDraft((previous) => ({
                ...previous,
                from: range.start?.getTime(),
                to: range.end?.getTime(),
              }))
            }
          />
        </div>
        <Select
          items={statusItems}
          value={draft.status}
          onValueChange={(value) => {
            if (value) setDraft((previous) => ({ ...previous, status: value }))
          }}
        >
          <SelectTrigger
            className='h-9 w-44'
            aria-label={
              filters.kind === 'orders' ? t('Payment status') : t('Ledger type')
            }
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectGroup>
              {statusItems.map((status) => (
                <SelectItem key={status.value} value={status.value}>
                  {status.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Input
          aria-label={t('Order ID or account')}
          placeholder={t('Order ID or account')}
          value={draft.search}
          maxLength={128}
          onChange={(event) =>
            setDraft((previous) => ({
              ...previous,
              search: event.target.value,
            }))
          }
          className='h-9 w-full min-w-0 sm:w-60'
        />
        <Button type='submit' size='sm' className='h-9'>
          {t('Search')}
        </Button>
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='h-9'
          onClick={() => {
            const reset = { ...initialFilters, kind: filters.kind }
            setDraft(reset)
            setFilters(reset)
          }}
        >
          {t('Reset')}
        </Button>
      </form>
      {query.isError && (
        <ErrorState
          title={t('Commerce records unavailable')}
          onRetry={() => {
            void query.refetch()
          }}
        />
      )}
      {!query.isError && !data && (
        <p role='status' className='text-muted-foreground py-5 text-sm'>
          {t('Loading...')}
        </p>
      )}
      {data && (
        <>
          <div
            aria-label={t('Filtered totals')}
            className='bg-muted/30 flex flex-wrap gap-x-7 gap-y-2 rounded-lg px-3 py-3 text-sm'
          >
            {data.kind === 'orders' ? (
              <>
                <span>
                  {t('Paid amount (CNY)')}:{' '}
                  <strong className='tabular-nums'>
                    {money(data.summary.paidAmountMinor)}
                  </strong>
                </span>
                <span>
                  {t('Paid orders')}:{' '}
                  <strong>{number(data.summary.paidOrderCount)}</strong>
                </span>
              </>
            ) : (
              <>
                <span>
                  {t('Recharged / redeemed credits')}:{' '}
                  <strong>
                    {number(data.summary.rechargedCredits)} /{' '}
                    {number(data.summary.redeemedCredits)}
                  </strong>
                </span>
                <span>
                  {t('Net debited credits')}:{' '}
                  <strong>{number(data.summary.netConsumedCredits)}</strong>
                </span>
                <span>
                  {t('Returned credits')}:{' '}
                  <strong>{number(data.summary.refundedCredits)}</strong>
                </span>
              </>
            )}
          </div>
          <DataTablePage
            table={table}
            columns={columns}
            isFetching={query.isFetching}
            emptyTitle={t('No matching payment records')}
            emptyDescription=''
            toolbarProps={null}
            fixedHeight={false}
            enableCardView={cardLayout}
            viewMode={cardLayout ? 'card' : 'table'}
            cardGridClassName='grid min-w-0 grid-cols-1 gap-2'
            compactPagination={narrowLayout}
            paginationInFooter={false}
            applyHeaderSize
            className='min-w-0'
            getColumnClassName={() => 'align-top py-3'}
          />
          <div className='text-muted-foreground text-xs'>
            {t('Persisted ledger snapshot')}: {date(data.asOf)}
          </div>
        </>
      )}
    </section>
  )
}
