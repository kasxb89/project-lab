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
import type { ColumnDef } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import { useMediaFormat } from '../lib/format'
import type { WorkbenchTask } from './schema'

export function useWorkbenchTaskColumns(props: {
  canEdit: boolean
  busy: boolean
  onCancel: (task: WorkbenchTask) => void
}): ColumnDef<WorkbenchTask>[] {
  const { t } = useTranslation()
  const format = useMediaFormat()
  const labels = {
    queued: t('Queued'),
    running: t('Running'),
    succeeded: t('Succeeded'),
    failed: t('Failed'),
    cancelled: t('Cancelled'),
  }
  return [
    {
      accessorKey: 'id',
      header: t('Task'),
      cell: ({ row }) => (
        <div className='max-w-64 min-w-40 space-y-1'>
          <p className='font-mono text-xs break-all'>{row.original.id}</p>
          <p className='text-muted-foreground text-xs'>
            {row.original.tool} ·{' '}
            {row.original.modelId || t('Local processing')}
          </p>
        </div>
      ),
    },
    {
      accessorKey: 'ownerId',
      header: t('Workspace owner'),
      cell: ({ row }) => (
        <span className='font-mono text-xs break-all'>
          {row.original.ownerId}
        </span>
      ),
    },
    {
      accessorKey: 'status',
      header: t('Status'),
      cell: ({ row }) => (
        <Badge
          variant={row.original.status === 'failed' ? 'destructive' : 'outline'}
        >
          {labels[row.original.status]}
        </Badge>
      ),
    },
    {
      accessorKey: 'progress',
      header: t('Progress'),
      cell: ({ row }) => `${format.count(Math.round(row.original.progress))}%`,
    },
    {
      accessorKey: 'outputCount',
      header: t('Outputs'),
      cell: ({ row }) => format.count(row.original.outputCount),
    },
    {
      accessorKey: 'createdAt',
      header: t('Created time'),
      cell: ({ row }) => {
        const time = Date.parse(row.original.createdAt)
        return Number.isFinite(time) ? format.time(time / 1000) : t('Unknown')
      },
    },
    {
      id: 'actions',
      header: t('Actions'),
      cell: ({ row }) =>
        props.canEdit && ['queued', 'running'].includes(row.original.status) ? (
          <Button
            variant='outline'
            size='sm'
            disabled={props.busy}
            aria-label={t('Cancel workbench task {{id}}', {
              id: row.original.id,
            })}
            onClick={() => props.onCancel(row.original)}
          >
            {t('Cancel')}
          </Button>
        ) : null,
    },
  ]
}
