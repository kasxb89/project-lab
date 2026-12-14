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
import { useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DataTableViewModeToggle,
  type DataTableViewMode,
} from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import {
  getArtifactLink,
  getArtifacts,
  type Artifact,
  type ArtifactFilters,
} from './api'
import { ArtifactLibraryFilters } from './components/artifact-filters'
import { ArtifactPreview } from './components/artifact-preview'
import { ArtifactResults } from './components/artifact-results'

export function ArtifactLibraryPage() {
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  if (!user || user.role !== ROLE.SUPER_ADMIN) {
    return <ErrorState title={t('Access denied')} />
  }
  return <ArtifactLibrary key={user.id} userId={user.id} />
}

function ArtifactLibrary(props: { userId: number }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<ArtifactFilters>({
    type: 'all',
    status: 'all',
    search: '',
  })
  const [filters, setFilters] = useState(draft)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [viewMode, setViewMode] = useState<DataTableViewMode>('card')
  const [preview, setPreview] = useState<Artifact | null>(null)
  const artifacts = useQuery({
    queryKey: ['artifact-library', props.userId, filters, pagination],
    queryFn: ({ signal }) =>
      getArtifacts(
        {
          ...filters,
          page: pagination.pageIndex + 1,
          pageSize: pagination.pageSize,
        },
        signal
      ),
    retry: false,
    meta: { errorToast: false },
  })
  const download = useMutation({
    mutationFn: (artifact: Artifact) => getArtifactLink(artifact.id, true),
    onSuccess: (link, artifact) => {
      const user = useAuthStore.getState().auth.user
      if (user?.id !== props.userId || user.role !== ROLE.SUPER_ADMIN) {
        return
      }
      const anchor = document.createElement('a')
      anchor.href = link.url
      anchor.download = artifact.name
      anchor.rel = 'noopener noreferrer'
      anchor.referrerPolicy = 'no-referrer'
      anchor.click()
    },
  })
  return (
    <SectionPageLayout fixedContent>
      <SectionPageLayout.Title>{t('Artifact library')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <Button
          variant='outline'
          disabled={artifacts.isFetching}
          onClick={() => void artifacts.refetch()}
        >
          <RefreshCw aria-hidden='true' />
          {t('Refresh')}
        </Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <div className='flex h-full min-h-0 flex-col gap-3'>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Generated artifacts are archived automatically. Local copies remain available for processing.'
            )}
          </p>
          <ArtifactLibraryFilters
            value={draft}
            onChange={setDraft}
            loading={artifacts.isFetching}
            onApply={() => {
              setFilters({ ...draft, search: draft.search.trim() })
              setPagination((current) => ({ ...current, pageIndex: 0 }))
            }}
          />
          <div className='flex justify-end'>
            <DataTableViewModeToggle value={viewMode} onChange={setViewMode} />
          </div>
          {artifacts.isError ? (
            <ErrorState
              title={t('Artifact library is unavailable')}
              onRetry={() => void artifacts.refetch()}
            />
          ) : (
            <ArtifactResults
              items={artifacts.data?.items ?? []}
              total={artifacts.data?.total ?? 0}
              pagination={pagination}
              onPaginationChange={setPagination}
              isLoading={artifacts.isPending}
              isFetching={artifacts.isFetching}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              downloading={download.isPending}
              onPreview={setPreview}
              onDownload={(artifact) => download.mutate(artifact)}
            />
          )}
          {preview && (
            <ArtifactPreview
              key={preview.id}
              artifact={preview}
              userId={props.userId}
              onClose={() => setPreview(null)}
            />
          )}
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
