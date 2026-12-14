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
import { isAxiosError } from 'axios'
import { z } from 'zod'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

const nonnegative = z.number().finite().nonnegative()
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const source = z.enum(['web', 'miniapp', 'unknown'])
const identifier = z.string().min(1).max(128)
const instant = z.string().datetime()
export const paymentStatuses = [
  'creating',
  'creation_unknown',
  'pending',
  'paid',
  'failed',
  'expired',
  'cancelled',
] as const
export const ledgerTypes = [
  'subscription',
  'recharge',
  'redeem',
  'consume',
  'refund',
  'expire',
] as const
const paymentStatus = z.enum(paymentStatuses)
const ledgerType = z.enum(ledgerTypes)
const commonRecord = z.object({
  id: identifier,
  ownerId: identifier,
  clientSource: source,
  createdAt: instant,
})
const order = commonRecord.extend({
  status: paymentStatus,
  amountMinor: integer,
  currency: z.literal('CNY'),
  paymentMethod: z.string().min(1).max(64),
  offerName: z.string().max(256).optional(),
  credits: nonnegative.optional(),
  updatedAt: instant,
  paidAt: instant.optional(),
})
const ledger = commonRecord.extend({
  entryType: ledgerType,
  deltaCredits: z.number().finite(),
  orderId: identifier.optional(),
  taskId: identifier.optional(),
})
const base = z.object({
  schema: z.literal(1),
  ledgerSourceId: z.string().min(1).max(64),
  asOf: instant,
  currency: z.literal('CNY'),
  creditScale: z.literal(100),
  filters: z.object({
    clientSource: z.enum(['all', 'web', 'miniapp', 'unknown']),
    status: z.string().min(1).max(32),
    from: integer.optional(),
    to: integer.optional(),
    search: z.string().max(128),
  }),
  page: z.number().int().min(1).max(1_000_000),
  pageSize: z.number().int().min(1).max(100),
  total: integer,
  summary: z.object({
    paidOrderCount: integer,
    paidAmountMinor: integer,
    rechargedCredits: nonnegative,
    redeemedCredits: nonnegative,
    consumedCredits: nonnegative,
    refundedCredits: nonnegative,
    netConsumedCredits: z.number().finite(),
  }),
})
const recordsSchema = z.discriminatedUnion('kind', [
  base.extend({ kind: z.literal('orders'), items: z.array(order).max(100) }),
  base.extend({ kind: z.literal('ledger'), items: z.array(ledger).max(100) }),
])
export type CommerceOrder = z.infer<typeof order>
export type CommerceLedgerEntry = z.infer<typeof ledger>
export type CommerceRecord = CommerceOrder | CommerceLedgerEntry
export type CommerceRecords = z.infer<typeof recordsSchema>
export type CommerceRecordFilters = {
  kind: 'orders' | 'ledger'
  clientSource: 'all' | 'web' | 'miniapp' | 'unknown'
  status: string
  from?: number
  to?: number
  search: string
  page: number
  pageSize: number
}

export async function getCommerceRecords(
  filters: CommerceRecordFilters,
  signal?: AbortSignal
): Promise<CommerceRecords | null> {
  try {
    const response = await api.get('/api/yunshu-video/commerce-stats/records', {
      params: filters,
      signal,
    })
    const result = recordsSchema.parse(requireServerSuccess(response.data).data)
    if (
      result.kind !== filters.kind ||
      result.page !== filters.page ||
      result.pageSize !== filters.pageSize ||
      result.filters.clientSource !== filters.clientSource ||
      result.filters.status !== filters.status ||
      result.filters.search !== filters.search ||
      result.filters.from !== filters.from ||
      result.filters.to !== filters.to ||
      result.items.length > result.pageSize ||
      result.items.length > result.total ||
      result.items.some((item) => {
        const state = 'status' in item ? item.status : item.entryType
        const createdAt = Date.parse(item.createdAt)
        return (
          (filters.clientSource !== 'all' &&
            item.clientSource !== filters.clientSource) ||
          (filters.status !== 'all' && state !== filters.status) ||
          (filters.from !== undefined && createdAt < filters.from) ||
          (filters.to !== undefined && createdAt > filters.to)
        )
      })
    ) {
      throw new Error('Commerce records do not match the requested filters')
    }
    return result
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return null
    throw error
  }
}
