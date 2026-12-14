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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatLocalCurrencyAmount } from '@/lib/currency'

import type { OperationsOverviewPayload } from '../types'
import { OverviewSectionHeader } from './overview-section-header'

function formatDay(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString()
}

function formatDateTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString()
}

export function UserPayments(props: {
  data: OperationsOverviewPayload | undefined
}) {
  const { t } = useTranslation()
  return (
    <section className='bg-card overflow-hidden rounded-2xl border p-4 shadow-xs sm:p-5'>
      <OverviewSectionHeader
        title={t('User top-ups')}
        description={t(
          'Completed payments only. Amount is what the user paid.'
        )}
      />
      <div className='mt-4 grid gap-5 xl:grid-cols-2'>
        <div className='flex flex-col gap-2'>
          <span className='text-muted-foreground text-xs font-medium'>
            {t('Per user')}
          </span>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('User')}</TableHead>
                <TableHead className='text-right'>{t('Total paid')}</TableHead>
                <TableHead className='text-right'>
                  {t('Top-up count')}
                </TableHead>
                <TableHead>{t('Last top-up')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(props.data?.topup_users ?? []).map((row) => (
                <TableRow key={row.user_id}>
                  <TableCell>{row.username || `#${row.user_id}`}</TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {formatLocalCurrencyAmount(row.money)}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {row.count}
                  </TableCell>
                  <TableCell>{formatDay(row.last_paid_at)}</TableCell>
                </TableRow>
              ))}
              {(props.data?.topup_users ?? []).length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={4}
                    className='text-muted-foreground text-center text-sm'
                  >
                    {t('No completed top-ups yet')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <div className='flex flex-col gap-2'>
          <span className='text-muted-foreground text-xs font-medium'>
            {t('Recent top-ups')}
          </span>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('Time')}</TableHead>
                <TableHead>{t('User')}</TableHead>
                <TableHead className='text-right'>{t('Amount')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(props.data?.recent_topups ?? []).map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{formatDateTime(row.completed_at)}</TableCell>
                  <TableCell>{row.username || `#${row.user_id}`}</TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {formatLocalCurrencyAmount(row.money)}
                  </TableCell>
                </TableRow>
              ))}
              {(props.data?.recent_topups ?? []).length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={3}
                    className='text-muted-foreground text-center text-sm'
                  >
                    {t('No completed top-ups yet')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </section>
  )
}
