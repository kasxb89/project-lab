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
import type { DailyOperationsPoint } from './components/consumption-trend-chart'

type UserGrowth = {
  /** Registered accounts, soft-deleted excluded. */
  total: number
  /** Accounts created since local midnight. */
  new_today: number
  /** Remaining quota across all accounts: prepaid money not yet spent. */
  balance_quota: number
}

type TopUpStats = {
  money_total: number
  count_total: number
  users_total: number
  money_today: number
  count_today: number
  users_today: number
}

/** One account's completed top-up history. */
type UserTopUpTotal = {
  user_id: number
  username: string
  money: number
  count: number
  last_paid_at: number
}

/** One completed payment, newest first. */
type TopUpRecord = {
  id: number
  user_id: number
  username: string
  money: number
  provider: string
  completed_at: number
}

export type OperationsOverviewPayload = {
  /** Paid upstream, per currency, in the currency's minor unit. */
  spent_cents: Record<string, number>
  /** Received from users, in the deployment's own currency. */
  received: Record<string, number>
  /** Quota users actually consumed in total. Quota, not money: the deployment's
   * own rate converts it, so a re-priced deployment still reads correctly. */
  consumed_quota: number
  /** Quota users consumed since local midnight. */
  consumed_quota_today: number
  /** Users who consumed anything since local midnight. */
  active_users_today: number
  /** Requests served since local midnight. */
  calls_today: number
  users: UserGrowth
  topups: TopUpStats
  /** Completed top-ups summed per account, largest payer first. */
  topup_users: UserTopUpTotal[]
  /** The latest completed payments, newest first. */
  recent_topups: TopUpRecord[]
  /** Per-day operations, oldest first, for the trend charts. */
  daily: DailyOperationsPoint[]
}
