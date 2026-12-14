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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { SettingsCard } from '@/features/system-settings/components/settings-card'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'

import { useMediaFormat } from '../lib/format'
import {
  canWriteWorkbench,
  currentWorkbenchScope,
  getWorkbenchConcurrency,
  saveWorkbenchConcurrency,
} from './api'
import { WorkbenchLimitForm } from './limit-form'
import type { WorkbenchLimitUpdate } from './schema'

export function WorkbenchConcurrencyPanel(props: {
  active: boolean
  scope: string
}) {
  const { t } = useTranslation()
  const format = useMediaFormat()
  const client = useQueryClient()
  const key = ['workbench-control', props.scope, 'concurrency']
  const [pending, setPending] = useState<WorkbenchLimitUpdate | null>(null)
  const canEdit = canWriteWorkbench(props.scope)
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getWorkbenchConcurrency(signal),
    enabled: props.active,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const save = useMutation({
    mutationFn: (request: WorkbenchLimitUpdate) =>
      saveWorkbenchConcurrency(request, props.scope),
    retry: false,
    meta: { errorToast: false },
    onSuccess: (result) => {
      if (
        currentWorkbenchScope() !== props.scope ||
        !canWriteWorkbench(props.scope)
      ) {
        return
      }
      client.setQueryData(key, result)
      setPending(null)
    },
    onError: (error) => {
      if (
        currentWorkbenchScope() !== props.scope ||
        !canWriteWorkbench(props.scope)
      ) {
        return
      }
      setPending(null)
      handleServerError(error, t('Failed to save workbench concurrency'))
    },
  })
  const data = query.data
  return (
    <section aria-label={t('Workbench concurrency')} className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='font-semibold'>{t('Workbench concurrency')}</h2>
        <Button
          variant='outline'
          disabled={query.isFetching || save.isPending}
          onClick={() => {
            save.reset()
            void query.refetch()
          }}
        >
          {t('Reload configuration')}
        </Button>
      </div>
      {query.isLoading && (
        <LoadingState inline message={t('Loading workbench concurrency')} />
      )}
      {query.isError && (
        <ErrorState
          title={t('Failed to load workbench concurrency')}
          description={getServerErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch()
          }}
        />
      )}
      {save.isError && (
        <Alert variant='destructive'>
          <AlertDescription>
            {getServerErrorMessage(
              save.error,
              t('Failed to save workbench concurrency')
            )}
          </AlertDescription>
        </Alert>
      )}
      {data && !query.isError && (
        <>
          {(!data.connected || data.pending) && (
            <Alert variant='destructive'>
              <AlertDescription>
                {t(
                  'The concurrency settings are saved and waiting for the workbench to reconnect.'
                )}
              </AlertDescription>
            </Alert>
          )}
          {data.runtime?.channelUpdatePending && (
            <Alert>
              <AlertDescription>
                {t(
                  'Channel changes are waiting for accepted tasks to finish. New submissions are paused; existing tasks keep their original credentials.'
                )}
              </AlertDescription>
            </Alert>
          )}
          <SettingsCard
            title={t('Workbench scheduling limits')}
            description={t(
              'Limits apply to the creation workbench. Lowering a limit preserves running tasks and only delays new work.'
            )}
          >
            <WorkbenchLimitForm
              key={data.desired.revision}
              snapshot={data}
              canEdit={canEdit}
              busy={query.isFetching || save.isPending || pending !== null}
              onSave={setPending}
            />
          </SettingsCard>
          {data.runtime && (
            <SettingsCard title={t('Live workbench occupancy')}>
              <dl className='grid gap-3 text-sm sm:grid-cols-3'>
                <div>
                  <dt className='text-muted-foreground'>
                    {t('Workbench task concurrency')}
                  </dt>
                  <dd>
                    {t(
                      'Running {{active}}, queued {{queued}}, limit {{limit}}',
                      {
                        active: format.count(data.runtime.queue.active),
                        queued: format.count(data.runtime.queue.queued),
                        limit: format.count(data.runtime.queue.concurrency),
                      }
                    )}
                  </dd>
                </div>
                <div>
                  <dt className='text-muted-foreground'>
                    {t('Workbench media generation concurrency')}
                  </dt>
                  <dd>
                    {t(
                      'Running {{active}}, queued {{queued}}, limit {{limit}}',
                      {
                        active: format.count(data.runtime.generation.active),
                        queued: format.count(data.runtime.generation.queued),
                        limit: format.count(data.runtime.generation.maximum),
                      }
                    )}
                  </dd>
                  <dd>
                    {t('Unconfirmed remote tasks: {{amount}}', {
                      amount: format.count(data.runtime.generation.unresolved),
                    })}
                  </dd>
                </div>
                <div>
                  <dt className='text-muted-foreground'>
                    {t('Workbench local processing concurrency')}
                  </dt>
                  <dd>
                    {t(
                      'Running {{active}}, queued {{queued}}, limit {{limit}}',
                      {
                        active: format.count(data.runtime.localMedia.active),
                        queued: format.count(data.runtime.localMedia.queued),
                        limit: format.count(data.runtime.localMedia.maximum),
                      }
                    )}
                  </dd>
                </div>
              </dl>
            </SettingsCard>
          )}
          {!canEdit && (
            <p className='text-muted-foreground text-sm'>
              {t(
                'Only root administrators can change workbench concurrency or cancel tasks.'
              )}
            </p>
          )}
          {save.isSuccess && (
            <p role='status'>{t('Workbench concurrency saved')}</p>
          )}
        </>
      )}
      <ConfirmDialog
        open={pending !== null && canEdit}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setPending(null)
        }}
        title={t('Save workbench concurrency')}
        desc={t(
          'Apply the new workbench limits? Running tasks and unresolved upstream submissions will be preserved.'
        )}
        confirmText={t('Confirm')}
        isLoading={save.isPending}
        handleConfirm={() => {
          if (pending && canWriteWorkbench(props.scope)) save.mutate(pending)
        }}
      />
    </section>
  )
}
