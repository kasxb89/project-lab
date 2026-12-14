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

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import type { YunshuModelCatalog } from './types'

export function CatalogSummary(props: {
  catalog: YunshuModelCatalog
  refreshing: boolean
  onRefresh: () => void
}) {
  const { t } = useTranslation()
  const catalog = props.catalog
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center gap-2'>
        <Badge variant='secondary'>
          {t(
            '{{count}} models · {{texts}} text · {{images}} image · {{videos}} video · {{audios}} audio',
            {
              count: catalog.count,
              texts: catalog.models.filter((model) => model.kind === 'text')
                .length,
              images: catalog.models.filter((model) => model.kind === 'image')
                .length,
              videos: catalog.models.filter((model) => model.kind === 'video')
                .length,
              audios: catalog.models.filter((model) => model.kind === 'audio')
                .length,
            }
          )}
        </Badge>
        <Badge variant='outline'>{t('Source catalog (read only)')}</Badge>
        <Button
          variant='ghost'
          size='sm'
          disabled={props.refreshing}
          onClick={props.onRefresh}
        >
          {t('Refresh')}
        </Button>
      </div>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Source metadata only. Prices are shown only for connected workbench models above.'
        )}
      </p>
    </div>
  )
}
