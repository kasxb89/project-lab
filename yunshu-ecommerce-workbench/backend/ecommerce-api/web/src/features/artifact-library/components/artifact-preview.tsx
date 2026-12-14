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
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'

import { getArtifactLink, type Artifact } from '../api'

export function ArtifactPreview(props: {
  artifact: Artifact
  userId: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const link = useQuery({
    queryKey: ['artifact-library-link', props.userId, props.artifact.id],
    queryFn: ({ signal }) => getArtifactLink(props.artifact.id, false, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const mime = props.artifact.mime
  const supported =
    (props.artifact.type === 'image' &&
      [
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
        'image/avif',
      ].includes(mime)) ||
    (props.artifact.type === 'video' && mime.startsWith('video/')) ||
    (props.artifact.type === 'audio' && mime.startsWith('audio/'))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t('Artifact preview')}
      description={props.artifact.name}
      contentClassName='sm:max-w-4xl'
    >
      {link.isPending && <LoadingState message={t('Loading')} />}
      {(link.isError || failed) && (
        <ErrorState
          title={t('Failed to load artifact preview')}
          onRetry={() => {
            setFailed(false)
            void link.refetch()
          }}
        />
      )}
      {link.data && !failed && supported && (
        <div className='bg-muted/30 flex min-h-40 items-center justify-center overflow-hidden rounded-lg'>
          {props.artifact.type === 'image' && (
            <img
              src={link.data.url}
              alt={props.artifact.name}
              referrerPolicy='no-referrer'
              className='max-h-[65dvh] max-w-full object-contain'
              onError={() => setFailed(true)}
            />
          )}
          {props.artifact.type === 'video' && (
            <video
              src={link.data.url}
              controls
              preload='metadata'
              aria-label={props.artifact.name}
              className='max-h-[65dvh] w-full'
              onError={() => setFailed(true)}
            />
          )}
          {props.artifact.type === 'audio' && (
            <audio
              src={link.data.url}
              controls
              preload='metadata'
              aria-label={props.artifact.name}
              className='w-full'
              onError={() => setFailed(true)}
            />
          )}
        </div>
      )}
      {link.data && !supported && (
        <p>
          {t(
            'Preview is unavailable for this file type. Download the artifact to view it.'
          )}
        </p>
      )}
      <p className='text-muted-foreground mt-3 text-xs'>
        {t('Preview links expire shortly. Reopen the preview to renew access.')}
      </p>
    </Dialog>
  )
}
