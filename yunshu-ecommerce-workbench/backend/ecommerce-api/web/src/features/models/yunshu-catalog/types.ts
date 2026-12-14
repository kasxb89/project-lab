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

const sourceFile = z.object({
  file: z.string().max(256),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  version: z.number().int().positive(),
})
const issueSchema = z.object({
  evidenceSource: z.string().max(64),
  id: z.string().optional(),
  modelId: z.string().optional(),
  mode: z.string().optional(),
  scope: z.string().optional(),
  status: z.string(),
  message: z.string().optional(),
  reason: z.string().optional(),
})
export const yunshuModelSchema = z.object({
  id: z.string().max(256).startsWith('ycapi-'),
  upstreamModelId: z.string().min(1).max(250),
  upstreamPublicId: z.string().optional(),
  kind: z.enum(['image', 'video', 'text', 'audio']),
  name: z.string().max(512),
  catalogName: z.string().optional(),
  nameEn: z.string().optional(),
  nameZh: z.string().optional(),
  provider: z.string().max(128),
  description: z.string(),
  descriptionEn: z.string().optional(),
  descriptionZh: z.string().optional(),
  inputHintZh: z.string().optional(),
  catalogBillingMode: z.string().max(128),
  catalogBillingUnit: z.string().max(128),
  iconKey: z.string().optional(),
  tags: z.array(z.string()),
  capabilities: z.array(z.string()),
  maxPromptChars: z.number().nonnegative().optional(),
  paramSchema: z.record(z.string(), z.unknown()),
  linkages: z.array(z.unknown()),
  frameReferenceExclusive: z.boolean().optional(),
  priceRows: z
    .array(
      z.object({
        modelId: z.string(),
        quoteId: z.string().optional(),
        direction: z.enum(['input', 'output']).optional(),
        params: z.record(z.string(), z.unknown()),
        unit: z.string(),
        procurementCny: z.number().nonnegative(),
        retailCny: z.number().nonnegative(),
        officialCny: z.number().positive(),
        procurementZhe: z.number().nonnegative(),
        retailZhe: z.number().nonnegative().lt(10),
        laneId: z.string().max(500),
        nativeQuantity: z.number().positive().optional(),
        retailTotalCny: z.number().nonnegative().optional(),
        procurementTotalCny: z.number().nonnegative().optional(),
        officialTotalCny: z.number().positive().optional(),
        source: z.string().url().startsWith('https://'),
        officialConditions: z.string().optional(),
        rateVerifiedAt: z.string(),
      })
    )
    .optional(),
})

export const yunshuCatalogSchema = z
  .object({
    schema: z.literal(1),
    count: z.number().int().min(1).max(1000),
    source: z.object({
      catalog: sourceFile.extend({
        checkedAt: z.string(),
        upstreamSha256: z.string(),
        url: z.string(),
      }),
      contract: sourceFile.extend({ updatedAt: z.string() }),
    }),
    execution: z.object({
      owner: z.literal('node'),
      gatewayAvailability: z.literal('not-implied-by-catalog'),
      quoteAvailableHere: z.literal(false),
      submitAvailableHere: z.literal(false),
      nodeRoutes: z.record(z.string(), z.string()),
      submitRequires: z.array(z.string()),
      mjBlendTransport: z.record(z.string(), z.unknown()).optional(),
    }),
    pricing: z.object({
      authority: z.literal('node'),
      applyMarkupHere: z.literal(false),
      version: z.string(),
      currency: z.literal('CNY'),
      markupPerImage: z.literal(0.1),
      markupPerOutputSecond: z.literal(0.1),
      image: z.string(),
      video: z.string(),
      nativeCreditConversion: z.string(),
      tokenMetered: z.string(),
      h3Composition: z.string(),
      precision: z.number(),
    }),
    verification: z.object({
      scope: z.literal('snapshot-free-validation-only'),
      generationCallsThisSync: z.literal(0),
      paidGenerationAllModelsVerified: z.literal(false),
      currentAccountAvailability: z.literal('unknown'),
      generationVerification: z.string(),
      sourceChecks: z.record(z.string(), z.unknown()),
      catalogIntegrationChecks: z.record(z.string(), z.unknown()).optional(),
      knownIssues: z.array(issueSchema),
    }),
    models: z.array(yunshuModelSchema).max(1000),
  })
  .superRefine((catalog, context) => {
    if (
      catalog.models.length !== catalog.count ||
      new Set(catalog.models.map((model) => model.id)).size !== catalog.count
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Invalid catalog identities',
      })
    }
    if (
      catalog.models.some(
        (model) => model.id !== `ycapi-${model.upstreamModelId}`
      )
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Invalid Web model identity',
      })
    }
  })

export type YunshuModel = z.infer<typeof yunshuModelSchema>
export type YunshuModelCatalog = z.infer<typeof yunshuCatalogSchema>
