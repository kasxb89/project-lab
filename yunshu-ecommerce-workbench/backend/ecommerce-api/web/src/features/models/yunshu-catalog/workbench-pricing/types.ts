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

export const retailPriceSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)(\.\d{1,5})?$/)
  .refine(
    (value) => Number(value) > 0 && Number(value) <= 21474.83647,
    'Enter a price greater than zero, up to CNY 21474.83647, with at most five decimal places.'
  )
export const retailEntrySchema = z.object({
  id: z.string().min(1).max(512),
  kind: z.enum(['image', 'video', 'audio']),
  modelId: z.string().min(1).max(256),
  modelName: z.string().max(512).optional(),
  resolution: z.string().max(128).optional(),
  specId: z.string().max(512).optional(),
  offerId: z.string().max(512).optional(),
  unit: z.enum(['image', 'second', 'task', 'character']),
  priceCny: retailPriceSchema,
  params: z
    .record(
      z.string(),
      z.union([z.string(), z.number().finite(), z.boolean(), z.null()])
    )
    .optional(),
})
export const retailBookSchema = z
  .object({
    schema: z.literal(1),
    currency: z.literal('CNY'),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    entries: z.array(retailEntrySchema).max(1000),
  })
  .refine(
    (book) =>
      new Set(book.entries.map((entry) => entry.id)).size ===
      book.entries.length
  )
export type RetailBook = z.infer<typeof retailBookSchema>
export type RetailEntry = z.infer<typeof retailEntrySchema>
