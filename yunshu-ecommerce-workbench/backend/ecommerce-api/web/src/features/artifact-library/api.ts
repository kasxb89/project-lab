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

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

const artifactSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  sourceId: z.string().max(64),
  ownerId: z.string().max(128),
  namespace: z.enum(['assets', 'outputs']),
  resourceId: z.string().max(128),
  type: z.enum(['image', 'video', 'audio']),
  mime: z.string().max(128),
  name: z.string().max(1024),
  size: z.number().int().nonnegative(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  duration: z.number().positive().optional(),
  status: z.enum(['pending', 'archiving', 'failed', 'archived']),
  createdAt: z.string(),
  uploadedAt: z.string().nullable(),
  refs: z.object({
    taskId: z.string().max(256).optional(),
    projectId: z.string().max(256).optional(),
    tool: z.string().max(256).optional(),
    collection: z.enum(['jobs', 'creativeJobs']).optional(),
  }),
})

const listSchema = z.object({
  items: z.array(artifactSchema).max(100),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
  since: z.string(),
})

const linkSchema = z.object({
  url: z
    .string()
    .max(8192)
    .refine((value) => {
      try {
        const url = new URL(value)
        return (
          url.protocol === 'https:' &&
          url.host === __YUNSHU_ARTIFACT_HOST__ &&
          !url.username &&
          !url.password &&
          !url.hash
        )
      } catch {
        return false
      }
    }),
  expiresAt: z.string().refine((value) => {
    const expires = Date.parse(value)
    return expires > Date.now() && expires <= Date.now() + 15 * 60 * 1000
  }),
})

export type Artifact = z.infer<typeof artifactSchema>
export interface ArtifactFilters {
  type: 'all' | Artifact['type']
  status: 'all' | Artifact['status']
  search: string
}

export async function getArtifacts(
  params: ArtifactFilters & { page: number; pageSize: number },
  signal?: AbortSignal
) {
  const response = await api.get('/api/yunshu-video/artifacts', {
    params,
    signal,
  })
  return listSchema.parse(requireServerSuccess(response.data).data)
}

export async function getArtifactLink(
  id: string,
  download: boolean,
  signal?: AbortSignal
) {
  const response = await api.get(
    `/api/yunshu-video/artifacts/${encodeURIComponent(id)}/link`,
    {
      params: { download: download ? '1' : '0', method: 'GET' },
      signal,
      disableDuplicate: true,
    }
  )
  return linkSchema.parse(requireServerSuccess(response.data).data)
}
