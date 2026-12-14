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

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import type { ArtifactFilters } from '../api'

export function ArtifactLibraryFilters(props: {
  value: ArtifactFilters
  loading: boolean
  onChange: (value: ArtifactFilters) => void
  onApply: () => void
}) {
  const { t } = useTranslation()
  return (
    <form
      aria-label={t('Artifact filters')}
      className='flex flex-wrap items-end gap-2'
      onSubmit={(event) => {
        event.preventDefault()
        props.onApply()
      }}
    >
      <label className='min-w-36 flex-1 space-y-1 text-sm'>
        <span>{t('Search')}</span>
        <Input
          value={props.value.search}
          maxLength={256}
          onChange={(event) =>
            props.onChange({ ...props.value, search: event.target.value })
          }
          placeholder={t('Search artifacts')}
        />
      </label>
      <label className='space-y-1 text-sm'>
        <span>{t('Type')}</span>
        <NativeSelect
          aria-label={t('Type')}
          value={props.value.type}
          onChange={(event) =>
            props.onChange({
              ...props.value,
              type: event.target.value as ArtifactFilters['type'],
            })
          }
        >
          <NativeSelectOption value='all'>{t('All')}</NativeSelectOption>
          <NativeSelectOption value='image'>{t('Image')}</NativeSelectOption>
          <NativeSelectOption value='video'>{t('Video')}</NativeSelectOption>
          <NativeSelectOption value='audio'>{t('Audio')}</NativeSelectOption>
        </NativeSelect>
      </label>
      <label className='space-y-1 text-sm'>
        <span>{t('Status')}</span>
        <NativeSelect
          aria-label={t('Status')}
          value={props.value.status}
          onChange={(event) =>
            props.onChange({
              ...props.value,
              status: event.target.value as ArtifactFilters['status'],
            })
          }
        >
          <NativeSelectOption value='all'>{t('All')}</NativeSelectOption>
          <NativeSelectOption value='pending'>
            {t('Pending')}
          </NativeSelectOption>
          <NativeSelectOption value='archiving'>
            {t('Archiving')}
          </NativeSelectOption>
          <NativeSelectOption value='archived'>
            {t('Archived')}
          </NativeSelectOption>
          <NativeSelectOption value='failed'>{t('Failed')}</NativeSelectOption>
        </NativeSelect>
      </label>
      <Button type='submit' variant='outline' disabled={props.loading}>
        {t('Apply')}
      </Button>
    </form>
  )
}
