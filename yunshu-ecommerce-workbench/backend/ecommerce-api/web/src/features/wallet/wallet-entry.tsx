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
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import type { SystemStatus } from '@/features/auth/types'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { statusQueryOptions } from '@/lib/status-query'

import { Wallet } from './index'

export function WalletEntry(props: { initialShowHistory?: boolean }) {
  const { t } = useTranslation()
  const query = useQuery({ ...statusQueryOptions, refetchOnMount: 'always' })
  const status = query.data as SystemStatus | null | undefined
  let content

  // A previous snapshot cannot authorize mounting the legacy wallet hooks.
  if (query.isPending || !query.isFetchedAfterMount) {
    content = <LoadingState message={t('Loading wallet settings...')} />
  } else if (query.isError) {
    content = (
      <ErrorState
        title={t('Wallet is unavailable')}
        description={getServerErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    )
  } else if (status?.wallet_mode === 'native') {
    return <Wallet initialShowHistory={props.initialShowHistory} />
  } else {
    let walletUrl: string | undefined
    const configuredUrl = status?.workbench_wallet_url
    if (
      status?.wallet_mode === 'workbench' &&
      typeof configuredUrl === 'string' &&
      configuredUrl &&
      !/[\s?#]/.test(configuredUrl)
    ) {
      try {
        const url = new URL(configuredUrl)
        if (
          url.protocol === 'https:' &&
          url.hostname &&
          !url.username &&
          !url.password
        ) {
          walletUrl = url.href
        }
      } catch {
        // Invalid server configuration remains a retryable error, never native.
      }
    }
    if (walletUrl) {
      content = (
        <Card>
          <CardHeader>
            <CardTitle>{t('Creation workbench wallet')}</CardTitle>
            <CardDescription>
              {t(
                'Recharge, check your balance and view orders in the creation workbench.'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-4'>
            <p className='text-muted-foreground'>
              {t(
                'Sign in with your creation workbench account to manage its wallet.'
              )}
            </p>
            <Button role='link' render={<a href={walletUrl} />}>
              {t('Open workbench wallet')}
            </Button>
          </CardContent>
        </Card>
      )
    } else {
      const description =
        status?.wallet_mode === 'workbench'
          ? t(
              'The workbench wallet address is missing or unsafe. Please retry or contact the administrator.'
            )
          : t(
              'The server did not provide a supported wallet mode. Please retry or contact the administrator.'
            )
      content = (
        <ErrorState
          title={t('Wallet is unavailable')}
          description={description}
          onRetry={() => void query.refetch()}
        />
      )
    }
  }

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Wallet')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='mx-auto w-full max-w-3xl'>{content}</div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
