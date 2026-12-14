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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PaginationState } from '@tanstack/react-table'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTablePage, useDataTable } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ComboboxInput } from '@/components/ui/combobox-input'
import { Field, FieldLabel } from '@/components/ui/field'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  cancelWorkbenchTask,
  canWriteWorkbench,
  currentWorkbenchScope,
  getWorkbenchTasks,
} from './api'
import type { WorkbenchTask } from './schema'
import { useWorkbenchTaskColumns } from './task-columns'

export function WorkbenchTasksPanel(props: { active: boolean; scope: string }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 20,
  })
  const [status, setStatus] = useState('all')
  const [pending, setPending] = useState<WorkbenchTask | null>(null)
  const canEdit = canWriteWorkbench(props.scope)
  const key = ['workbench-control', props.scope, 'tasks', pagination, status]
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getWorkbenchTasks(
        pagination.pageIndex + 1,
        pagination.pageSize,
        status,
        signal
      ),
    enabled: props.active,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const cancel = useMutation({
    mutationFn: (id: string) => cancelWorkbenchTask(id, props.scope),
    retry: false,
    meta: { errorToast: false },
    onSuccess: () => {
      if (
        currentWorkbenchScope() !== props.scope ||
        !canWriteWorkbench(props.scope)
      ) {
        return
      }
      setPending(null)
      void client.invalidateQueries({
        queryKey: ['workbench-control', props.scope],
      })
    },
    onError: (error) => {
      if (
        currentWorkbenchScope() !== props.scope ||
        !canWriteWorkbench(props.scope)
      ) {
        return
      }
      setPending(null)
      handleServerError(error, t('Failed to cancel workbench task'))
    },
  })
  const labels = {
    all: t('All'),
    queued: t('Queued'),
    running: t('Running'),
    succeeded: t('Succeeded'),
    failed: t('Failed'),
    cancelled: t('Cancelled'),
  }
  const columns = useWorkbenchTaskColumns({
    canEdit,
    busy: cancel.isPending,
    onCancel: setPending,
  })
  const { table } = useDataTable({
    data: query.data?.items ?? [],
    columns,
    totalCount: query.data?.total ?? 0,
    pagination,
    onPaginationChange: setPagination,
    manualPagination: true,
    manualFiltering: true,
    enableSorting: false,
    enableRowSelection: false,
    columnVisibilityStorageKey: false,
    columnSizingStorageKey: false,
  })
  return (
    <section aria-label={t('Workbench tasks')} className='space-y-4'>
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <Field className='max-w-60'>
          <FieldLabel htmlFor='workbench-task-status'>
            {t('Workbench task status')}
          </FieldLabel>
          <ComboboxInput
            id='workbench-task-status'
            aria-label={t('Workbench task status')}
            allowCustomValue={false}
            openOnFocus={false}
            value={status}
            options={Object.entries(labels).map(([value, label]) => ({
              value,
              label,
            }))}
            disabled={query.isFetching}
            onValueChange={(value) => {
              if (value in labels) {
                setStatus(value)
                setPagination((previous) => ({ ...previous, pageIndex: 0 }))
              }
            }}
          />
        </Field>
        <Button
          variant='outline'
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch()
          }}
        >
          {t('Refresh workbench tasks')}
        </Button>
      </div>
      {query.isError ? (
        <ErrorState
          title={t('Failed to load workbench tasks')}
          description={getServerErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch()
          }}
        />
      ) : (
        <DataTablePage
          table={table}
          columns={columns}
          isFetching={query.isFetching}
          emptyTitle={t('No workbench tasks')}
          toolbarProps={null}
          fixedHeight={false}
          paginationInFooter={false}
          applyHeaderSize
          className='min-w-0'
          getColumnClassName={() => 'align-top py-3'}
        />
      )}
      {cancel.isError && (
        <Alert variant='destructive'>
          <AlertDescription>
            {getServerErrorMessage(
              cancel.error,
              t('Failed to cancel workbench task')
            )}
          </AlertDescription>
        </Alert>
      )}
      <ConfirmDialog
        open={pending !== null && canEdit}
        onOpenChange={(open) => {
          if (!open && !cancel.isPending) setPending(null)
        }}
        title={t('Cancel workbench task')}
        desc={t(
          'Stop local execution and waiting? Submitted provider tasks may continue running and charging. Keep the original task to check its result.'
        )}
        confirmText={t('Cancel task')}
        destructive
        isLoading={cancel.isPending}
        handleConfirm={() => {
          if (pending && canWriteWorkbench(props.scope)) {
            cancel.mutate(pending.id)
          }
        }}
      />
    </section>
  )
}
