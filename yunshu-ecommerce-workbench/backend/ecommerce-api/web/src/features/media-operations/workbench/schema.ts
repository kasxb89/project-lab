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
import { z } from 'zod'

const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const workbenchLimitsSchema = z.object({
  schema: z.literal(1),
  revision,
  tasks: z.number().int().min(1).max(16),
  generation: z.number().int().min(1).max(16),
  localMedia: z.number().int().min(1).max(4),
})
const occupancy = z.object({
  maximum: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
})
export const workbenchConcurrencySchema = z.object({
  desired: workbenchLimitsSchema,
  connected: z.boolean(),
  pending: z.boolean(),
  runtime: z
    .object({
      schema: z.literal(1),
      source: z.literal('yunshu-workbench'),
      applied: workbenchLimitsSchema,
      channelRevision: revision,
      channelUpdatePending: z.boolean(),
      queue: z.object({
        concurrency: z.number().int().positive(),
        active: z.number().int().nonnegative(),
        queued: z.number().int().nonnegative(),
      }),
      generation: occupancy.extend({
        unresolved: z.number().int().nonnegative(),
        creationPaused: z.boolean(),
      }),
      localMedia: occupancy,
    })
    .optional(),
})
export const taskStatus = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
])
export const workbenchTaskSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string().min(1).max(160),
  collection: z.enum(['creativeJobs', 'jobs']),
  tool: z.string().max(160),
  status: taskStatus,
  progress: z.number().min(0).max(100),
  stage: z.string().max(160),
  modelId: z.string().max(160),
  mode: z.string().max(160),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
  outputCount: z.number().int().nonnegative(),
})
export const workbenchTasksSchema = z.object({
  schema: z.literal(1),
  source: z.literal('yunshu-workbench'),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
  total: z.number().int().nonnegative(),
  items: z.array(workbenchTaskSchema).max(100),
})
const integer = (maximum: number) =>
  z
    .string()
    .regex(/^[1-9]\d*$/, 'Enter a whole number in the allowed range')
    .refine(
      (value) => Number(value) <= maximum,
      'Enter a whole number in the allowed range'
    )
export const workbenchLimitFormSchema = z.object({
  tasks: integer(16),
  generation: integer(16),
  localMedia: integer(4),
})
export type WorkbenchConcurrency = z.infer<typeof workbenchConcurrencySchema>
export type WorkbenchTask = z.infer<typeof workbenchTaskSchema>
export type WorkbenchTasks = z.infer<typeof workbenchTasksSchema>
export type WorkbenchLimitForm = z.infer<typeof workbenchLimitFormSchema>
export type WorkbenchLimitUpdate = {
  expectedRevision: string
  tasks: number
  generation: number
  localMedia: number
}
