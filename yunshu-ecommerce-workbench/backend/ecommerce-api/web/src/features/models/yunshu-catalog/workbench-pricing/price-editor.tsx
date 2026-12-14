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
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { retailPriceSchema, type RetailEntry } from './types'

const formSchema = z.object({ priceCny: retailPriceSchema })
export function PriceEditor(props: {
  entry: RetailEntry
  revision: string
  saving: boolean
  error: string | null
  unit: string
  onSave: (price: string) => Promise<void>
  onReload: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { priceCny: props.entry.priceCny },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.saving) props.onClose()
      }}
      title={t('Edit workbench sale price')}
      description={props.entry.modelName || props.entry.modelId}
      footer={
        <>
          <Button
            variant='outline'
            disabled={props.saving}
            onClick={props.onClose}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='workbench-price-editor'
            disabled={props.saving}
          >
            {props.saving ? t('Saving...') : t('Save sale price')}
          </Button>
        </>
      }
    >
      <form
        id='workbench-price-editor'
        className='space-y-4'
        onSubmit={form.handleSubmit(async (values) =>
          props.onSave(values.priceCny)
        )}
      >
        <dl className='space-y-2 text-sm'>
          <div>
            <dt className='text-muted-foreground'>{t('Web model ID')}</dt>
            <dd className='break-all'>{props.entry.modelId}</dd>
          </div>
          {props.entry.resolution && (
            <div>
              <dt className='text-muted-foreground'>{t('Resolution')}</dt>
              <dd>{props.entry.resolution}</dd>
            </div>
          )}
          {props.entry.params && (
            <div>
              <dt className='text-muted-foreground'>{t('Parameters')}</dt>
              <dd className='break-words'>
                {Object.entries(props.entry.params)
                  .map(([key, value]) => `${key}: ${String(value)}`)
                  .join(' · ')}
              </dd>
            </div>
          )}
          <div>
            <dt className='text-muted-foreground'>
              {t('Effective price version')}
            </dt>
            <dd title={props.revision} className='font-mono'>
              {props.revision.slice(0, 12)}
            </dd>
          </div>
        </dl>
        <div className='space-y-2'>
          <Label htmlFor='workbench-price'>
            {t('Sale price (CNY)')} · {props.unit}
          </Label>
          <Input
            id='workbench-price'
            inputMode='decimal'
            maxLength={16}
            aria-invalid={Boolean(form.formState.errors.priceCny)}
            aria-describedby='workbench-price-help workbench-price-error'
            disabled={props.saving}
            {...form.register('priceCny')}
          />
          <p
            id='workbench-price-help'
            className='text-muted-foreground text-xs'
          >
            {t(
              'Enter a price greater than zero, up to CNY 21474.83647, with at most five decimal places.'
            )}
          </p>
          {form.formState.errors.priceCny && (
            <p
              id='workbench-price-error'
              role='alert'
              className='text-destructive text-sm'
            >
              {t(
                'Enter a price greater than zero, up to CNY 21474.83647, with at most five decimal places.'
              )}
            </p>
          )}
        </div>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Price changes apply only to newly confirmed tasks. Existing tasks keep their confirmed price version.'
          )}
        </p>
        {props.error && (
          <div role='alert' className='space-y-2 text-sm'>
            <p className='text-destructive'>{props.error}</p>
            <Button
              type='button'
              variant='outline'
              disabled={props.saving}
              onClick={props.onReload}
            >
              {t('Reload current prices')}
            </Button>
          </div>
        )}
      </form>
    </Dialog>
  )
}
