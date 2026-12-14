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
import {
  Activity,
  CircleDollarSign,
  PiggyBank,
  Receipt,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import {
  StatCard,
  type StatCardDetail,
} from '@/features/dashboard/components/ui/stat-card'
import { hasPermission } from '@/lib/admin-permissions'
import { api } from '@/lib/api'
import {
  formatLocalCurrencyAmount,
  formatQuotaWithCurrency,
  type CurrencyFormatOptions,
} from '@/lib/currency'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { ClientSourceStatsSection } from './components/client-source-stats'
import { CommerceRecordsSection } from './components/commerce-records'
import { ConsumptionTrendChart } from './components/consumption-trend-chart'
import { DailyBarChart } from './components/daily-bar-chart'
import { OverviewSectionHeader } from './components/overview-section-header'
import { UserPayments } from './components/user-payments'
import type { OperationsOverviewPayload } from './types'

/** Consumption is reconciled against real payments, so it keeps cents. */
const MONEY_OPTIONS: CurrencyFormatOptions = {
  digitsLarge: 2,
  digitsSmall: 4,
  abbreviate: false,
}

/** Cards share one wrapper so a metric row reads as a single surface. */
function MetricRow(props: { children: ReactNode }) {
  return (
    <div className='bg-background/60 grid grid-cols-2 gap-2.5 rounded-xl border p-3 sm:gap-4 sm:p-4 xl:grid-cols-4'>
      <div className='contents'>{props.children}</div>
    </div>
  )
}

export function OperationsOverviewPage() {
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  useSystemConfigStore((state) => state.config.currency)
  const isAdmin = (user?.role ?? 0) >= ROLE.ADMIN
  const canReadOverview = isAdmin && hasPermission(user, 'operations', 'read')
  const overview = useQuery({
    queryKey: ['operations-overview', user?.id],
    enabled: canReadOverview,
    queryFn: async (): Promise<OperationsOverviewPayload> => {
      const response = await api.get('/api/operations/overview')
      return requireServerSuccess(response.data).data
    },
  })
  const overviewData = canReadOverview ? overview.data : undefined
  const spentCny = (overviewData?.spent_cents?.CNY ?? 0) / 100
  const received = Object.values(overviewData?.received ?? {}).reduce(
    (sum, value) => sum + value,
    0
  )
  const consumedToday = formatQuotaWithCurrency(
    overviewData?.consumed_quota_today ?? 0,
    MONEY_OPTIONS
  )
  const consumedTotal = formatQuotaWithCurrency(
    overviewData?.consumed_quota ?? 0,
    MONEY_OPTIONS
  )
  const balance = formatQuotaWithCurrency(
    overviewData?.users?.balance_quota ?? 0,
    MONEY_OPTIONS
  )
  const cashFlow = received - spentCny
  const daily = overviewData?.daily ?? []
  const users = overviewData?.users
  const topups = overviewData?.topups
  const calls = daily.map((point) => point.calls)
  const newUsersDaily = daily.map((point) => ({
    day_start: point.day_start,
    value: point.new_users,
  }))
  const topUpDaily = daily.map((point) => ({
    day_start: point.day_start,
    value: point.topup_money,
  }))
  const callsInWindow = calls.reduce((sum, value) => sum + value, 0)
  const payingRate =
    users && users.total > 0 && topups
      ? `${((topups.users_total / users.total) * 100).toFixed(0)}%`
      : '—'
  const detail = (label: string, value: string): StatCardDetail => ({
    label,
    value,
  })

  if (!canReadOverview) {
    return <ErrorState title={t('Access denied')} />
  }

  return (
    <div className='flex min-w-0 flex-col gap-5'>
      <ClientSourceStatsSection />
      <CommerceRecordsSection />
      {canReadOverview && overview.isError && (
        <ErrorState
          title={t('Unable to load business overview')}
          onRetry={() => {
            void overview.refetch()
          }}
        />
      )}
      {canReadOverview && !overview.isError && (
        <div className='contents'>
          <OverviewSectionHeader
            title={t('Gateway account statistics')}
            description={t(
              'Gateway accounts are separate from the shared Web and mini program wallet.'
            )}
          />
          <section className='bg-card overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'>
            <OverviewSectionHeader
              title={t('Today')}
              description={t('Live figures since local midnight')}
            />
            <div className='mt-4'>
              <MetricRow>
                <StatCard
                  title={t('User consumption')}
                  value={consumedToday}
                  description={`${t('Total')} ${consumedTotal}`}
                  icon={Wallet}
                  tone='accent-1'
                  sparklineVariant='line'
                  sparkline={daily.map((point) => point.quota)}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('Today top-ups')}
                  value={formatLocalCurrencyAmount(topups?.money_today ?? 0)}
                  description={`${t('Top-up count')} ${topups?.count_today ?? 0} · ${t('Top-up users')} ${topups?.users_today ?? 0}`}
                  icon={CircleDollarSign}
                  tone='accent-2'
                  sparkline={topUpDaily.map((point) => point.value)}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('New users today')}
                  value={users?.new_today ?? 0}
                  description={`${t('Total')} ${users?.total ?? 0}`}
                  icon={UserPlus}
                  tone='accent-3'
                  sparkline={newUsersDaily.map((point) => point.value)}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('Calls today')}
                  value={overviewData?.calls_today ?? 0}
                  description={`${t('Active users today')} ${overviewData?.active_users_today ?? 0}`}
                  icon={Activity}
                  tone='accent-1'
                  sparkline={calls}
                  loading={overview.isLoading}
                  compactMobile
                />
              </MetricRow>
            </div>
          </section>

          <section className='bg-card overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'>
            <OverviewSectionHeader
              title={t('Consumption trend')}
              description={t('Last 14 days')}
            />
            <div className='mt-4 grid gap-4 lg:grid-cols-3'>
              <div className='flex flex-col gap-2'>
                <span className='text-muted-foreground text-xs font-medium'>
                  {t('Daily consumption')}
                </span>
                <div className='h-[220px]'>
                  <ConsumptionTrendChart points={daily} />
                </div>
              </div>
              <div className='flex flex-col gap-2'>
                <span className='text-muted-foreground text-xs font-medium'>
                  {t('Daily top-ups')}
                </span>
                <div className='h-[220px]'>
                  <DailyBarChart
                    points={topUpDaily}
                    tickFormat={(value) =>
                      value >= 100 ? value.toFixed(0) : value.toFixed(2)
                    }
                  />
                </div>
              </div>
              <div className='flex flex-col gap-2'>
                <span className='text-muted-foreground text-xs font-medium'>
                  {t('Daily new users')}
                </span>
                <div className='h-[220px]'>
                  <DailyBarChart
                    points={newUsersDaily}
                    tickFormat={(value) => value.toFixed(0)}
                    minInterval={1}
                  />
                </div>
              </div>
            </div>
          </section>

          <section className='bg-card overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'>
            <OverviewSectionHeader
              title={t('All time')}
              description={t('Money, accounts, and cash flow')}
            />
            <div className='mt-4'>
              <MetricRow>
                <StatCard
                  title={t('Users paid in')}
                  value={formatLocalCurrencyAmount(received)}
                  description={t('Completed top-ups')}
                  icon={Receipt}
                  tone='accent-2'
                  details={[
                    detail(t('Top-up count'), String(topups?.count_total ?? 0)),
                    detail(t('Top-up users'), String(topups?.users_total ?? 0)),
                  ]}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('User consumption')}
                  value={consumedTotal}
                  description={t('Recognised once users spend it')}
                  icon={TrendingUp}
                  tone='accent-1'
                  details={[
                    detail(t('Today'), consumedToday),
                    detail(t('Calls in 14 days'), String(callsInWindow)),
                  ]}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('Users')}
                  value={users?.total ?? 0}
                  description={t('Registered accounts')}
                  icon={Users}
                  tone='accent-3'
                  details={[
                    detail(t('New today'), String(users?.new_today ?? 0)),
                    detail(t('Unused balance'), balance),
                  ]}
                  loading={overview.isLoading}
                  compactMobile
                />
                <StatCard
                  title={t('Cash flow difference')}
                  value={formatLocalCurrencyAmount(cashFlow)}
                  description={t('Received minus paid upstream')}
                  icon={PiggyBank}
                  tone={cashFlow >= 0 ? 'accent-3' : 'accent-2'}
                  details={[
                    detail(
                      t('Paid upstream'),
                      formatLocalCurrencyAmount(spentCny)
                    ),
                    detail(
                      t('Paying users'),
                      `${topups?.users_total ?? 0} · ${payingRate}`
                    ),
                  ]}
                  loading={overview.isLoading}
                  compactMobile
                />
              </MetricRow>
            </div>
          </section>

          <UserPayments data={overviewData} />
        </div>
      )}
    </div>
  )
}
