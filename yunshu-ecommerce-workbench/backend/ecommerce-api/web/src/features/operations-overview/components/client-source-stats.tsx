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
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toIntlLocale } from '@/i18n/languages'
import { hasPermission } from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { getClientSourceStats } from '../client-source-stats-api'
import { OverviewSectionHeader } from './overview-section-header'

export function ClientSourceStatsSection() {
  const { t, i18n } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  const allowed = Boolean(
    user && user.role >= ROLE.ADMIN && hasPermission(user, 'operations', 'read')
  )
  const query = useQuery({
    queryKey: ['client-source-stats', user?.id ?? 0, user?.role ?? 0],
    queryFn: ({ signal }) => getClientSourceStats(signal),
    enabled: allowed,
    gcTime: 0,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  if (!allowed || query.data === null) return null
  const data = query.data
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const number = (value: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)
  // This ledger is denominated in CNY, independent of the gateway quota display currency.
  const money = (minor: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'CNY',
    }).format(minor / 100)
  const names = {
    web: t('Web'),
    miniapp: t('Mini program'),
    unknown: t('Historical / unknown'),
  }
  return (
    <section
      className='bg-card min-w-0 overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'
      aria-label={t('Client billing breakdown')}
    >
      <div className='flex items-start justify-between gap-3'>
        <OverviewSectionHeader
          title={t('Client billing breakdown')}
          description={t(
            'Shared wallet. Recharges and spending are attributed to the originating client.'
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
      {query.isError && (
        <ErrorState
          className='min-h-[180px]'
          title={t('Billing statistics unavailable')}
          description={t(
            'The ledger could not be read. No zero totals are inferred.'
          )}
          onRetry={() => {
            void query.refetch()
          }}
        />
      )}
      {!query.isError && !data && (
        <p role='status' className='text-muted-foreground py-6 text-sm'>
          {t('Loading...')}
        </p>
      )}
      {!query.isError && data && (
        <>
          <div className='text-muted-foreground my-4 flex flex-wrap gap-x-5 gap-y-1 text-xs'>
            <span>
              {t(
                'New orders: CNY 1 = 1,000 credits. Historical entries retain their original amounts.'
              )}
            </span>
            <span>
              {t('All time')} · {t('Ledger')}: {data.ledgerSourceId}
            </span>
            <span>
              {t('Shared wallet balance')}: {number(data.balanceCredits)}{' '}
              {t('Credits')}
            </span>
            <span>
              {t('Persisted ledger snapshot')}:{' '}
              {new Intl.DateTimeFormat(locale, {
                dateStyle: 'short',
                timeStyle: 'short',
              }).format(new Date(data.asOf))}
            </span>
          </div>
          <Table
            aria-label={t('Client billing breakdown')}
            className='min-w-[900px]'
          >
            <TableHeader>
              <TableRow>
                {[
                  t('Client'),
                  t('Paid recharges (CNY)'),
                  t('Recharged / redeemed credits'),
                  t('Settled spending credits'),
                  t('Reserved / review credits'),
                  t('Returned credits'),
                  t('Gross / net debited credits'),
                ].map((label) => (
                  <TableHead key={label}>{label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(['web', 'miniapp', 'unknown'] as const).map((source) => {
                const row = data.sourceTotals[source]
                return (
                  <TableRow key={source}>
                    <TableCell className='font-medium'>
                      {names[source]}
                    </TableCell>
                    <TableCell>
                      <div>{money(row.paidAmountMinor)}</div>
                      <div
                        data-table-text='secondary'
                        className='text-muted-foreground'
                      >
                        {t('Paid orders')}: {number(row.paidOrderCount)}
                      </div>
                    </TableCell>
                    <TableCell>
                      {number(row.rechargedCredits)} /{' '}
                      {number(row.redeemedCredits)}
                    </TableCell>
                    <TableCell>{number(row.settledConsumedCredits)}</TableCell>
                    <TableCell>
                      {number(row.pendingReservedCredits)} /{' '}
                      {number(row.reviewCredits)}
                    </TableCell>
                    <TableCell>{number(row.refundedCredits)}</TableCell>
                    <TableCell>
                      {number(row.consumedCredits)} /{' '}
                      {number(row.netConsumedCredits)}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <p className='text-muted-foreground mt-3 text-xs'>
            {t(
              'One configured ledger only. Historical records without a trusted client remain unknown. Debits include reservations; returned credits are not cash refunds.'
            )}
          </p>
        </>
      )}
    </section>
  )
}
