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

const credits = z.number().finite().nonnegative()
const sourceTotal = z.object({
  paidOrderCount: z.number().int().nonnegative(),
  paidAmountMinor: z.number().int().nonnegative(),
  rechargedCredits: credits,
  redeemedCredits: credits,
  consumedCredits: credits,
  refundedCredits: credits,
  netConsumedCredits: credits,
  pendingReservedCredits: credits,
  reviewCredits: credits,
  settledConsumedCredits: credits,
})
export const clientSourceStatsSchema = z.object({
  schema: z.literal(1),
  scope: z.literal('all-time'),
  ledgerSourceId: z.string().min(1).max(64),
  asOf: z.string().datetime(),
  currency: z.literal('CNY'),
  creditScale: z.literal(100),
  balanceCredits: credits,
  sourceTotals: z.object({
    web: sourceTotal,
    miniapp: sourceTotal,
    unknown: sourceTotal,
  }),
})
export type ClientSourceStats = z.infer<typeof clientSourceStatsSchema>

export async function getClientSourceStats(signal?: AbortSignal) {
  try {
    const response = await api.get('/api/yunshu-video/commerce-stats', {
      signal,
    })
    return clientSourceStatsSchema.parse(
      requireServerSuccess(response.data).data
    )
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return null
    throw error
  }
}
