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
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@/components/ui/collapsible'

import { useYunshuCatalog } from './api'
import { CatalogSummary } from './catalog-summary'
import { CatalogTable } from './catalog-table'
import { WorkbenchPricing } from './workbench-pricing'

export function YunshuCatalog() {
  const { t } = useTranslation()
  const query = useYunshuCatalog()
  if (!query.allowed) return <ErrorState title={t('Access denied')} />
  return (
    <div key={query.userId} className='min-w-0 space-y-6 pb-4'>
      <WorkbenchPricing />
      <Collapsible className='space-y-4'>
        <CollapsibleTrigger render={<Button variant='outline' />}>
          {t('Source catalog (read only)')}
        </CollapsibleTrigger>
        <CollapsibleContent className='space-y-4'>
          {query.isPending && (
            <LoadingState message={t('Loading Web model catalog')} />
          )}
          {query.isError && (
            <ErrorState
              title={t('Failed to load Web model catalog')}
              onRetry={() => void query.refetch()}
            />
          )}
          {!query.isPending && !query.isError && !query.data && (
            <EmptyState
              title={t('Web model catalog is unavailable in this deployment.')}
            />
          )}
          {!query.isError && query.data && (
            <>
              <CatalogSummary
                catalog={query.data}
                refreshing={query.isFetching}
                onRefresh={() => void query.refetch()}
              />
              <section aria-label={t('Web model catalog')}>
                <CatalogTable models={query.data.models} />
              </section>
            </>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
