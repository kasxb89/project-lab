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
import type {
  ColumnDef,
  OnChangeFn,
  PaginationState,
} from '@tanstack/react-table'
import { Download, Eye } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import {
  DataTablePage,
  useDataTable,
  type DataTableViewMode,
} from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { Artifact } from '../api'

export function ArtifactResults(props: {
  items: Artifact[]
  total: number
  pagination: PaginationState
  onPaginationChange: OnChangeFn<PaginationState>
  isLoading: boolean
  isFetching: boolean
  viewMode: DataTableViewMode
  onViewModeChange: (value: DataTableViewMode) => void
  downloading: boolean
  onPreview: (artifact: Artifact) => void
  onDownload: (artifact: Artifact) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const statusLabels = {
    pending: t('Pending'),
    archiving: t('Archiving'),
    archived: t('Archived'),
    failed: t('Failed'),
  }
  const typeLabels = { image: t('Image'), video: t('Video'), audio: t('Audio') }
  const sizeText = (artifact: Artifact) =>
    `${formatNumber(artifact.size / (1024 * 1024), locale)} MB`
  const dimensions = (artifact: Artifact) =>
    artifact.width && artifact.height
      ? `${formatNumber(artifact.width, locale)} × ${formatNumber(artifact.height, locale)}`
      : '—'
  const dateText = (value: string) =>
    Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString(locale)
      : '—'
  const actions = (artifact: Artifact) => (
    <div className='flex flex-wrap gap-2'>
      <Button
        variant='outline'
        size='sm'
        disabled={artifact.status !== 'archived'}
        onClick={() => props.onPreview(artifact)}
      >
        <Eye aria-hidden='true' />
        {t('Preview')}
      </Button>
      <Button
        variant='outline'
        size='sm'
        disabled={artifact.status !== 'archived' || props.downloading}
        onClick={() => props.onDownload(artifact)}
      >
        <Download aria-hidden='true' />
        {t('Download')}
      </Button>
    </div>
  )
  const columns: ColumnDef<Artifact, unknown>[] = [
    {
      accessorKey: 'name',
      header: t('Name'),
      meta: { mobileTitle: true },
      cell: ({ row }) => (
        <span className='block max-w-64 truncate' title={row.original.name}>
          {row.original.name}
        </span>
      ),
    },
    {
      accessorKey: 'type',
      header: t('Type'),
      cell: ({ row }) => typeLabels[row.original.type],
    },
    {
      accessorKey: 'status',
      header: t('Status'),
      meta: { mobileBadge: true },
      cell: ({ row }) => (
        <Badge variant='outline'>{statusLabels[row.original.status]}</Badge>
      ),
    },
    {
      id: 'size',
      header: t('Size'),
      cell: ({ row }) => sizeText(row.original),
    },
    {
      id: 'dimensions',
      header: t('Dimensions'),
      cell: ({ row }) => dimensions(row.original),
    },
    { accessorKey: 'sourceId', header: t('Source') },
    {
      accessorKey: 'createdAt',
      header: t('Created At'),
      cell: ({ row }) => dateText(row.original.createdAt),
    },
    {
      id: 'task',
      header: t('Task ID'),
      cell: ({ row }) => (
        <span
          className='block max-w-40 truncate'
          title={row.original.refs.taskId}
        >
          {row.original.refs.taskId || '—'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('Actions'),
      cell: ({ row }) => actions(row.original),
    },
  ]
  const { table } = useDataTable({
    data: props.items,
    columns,
    totalCount: props.total,
    manualPagination: true,
    manualFiltering: true,
    pagination: props.pagination,
    onPaginationChange: props.onPaginationChange,
    getRowId: (artifact) => artifact.id,
    enableRowSelection: false,
  })
  return (
    <DataTablePage
      table={table}
      columns={columns}
      isLoading={props.isLoading}
      isFetching={props.isFetching}
      toolbarProps={null}
      enableCardView
      viewMode={props.viewMode}
      onViewModeChange={props.onViewModeChange}
      emptyTitle={t('No artifacts yet')}
      emptyDescription={t(
        'Future generated images, videos and audio will appear here automatically. Local processing files are retained.'
      )}
      cardGridClassName='grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3'
    />
  )
}
