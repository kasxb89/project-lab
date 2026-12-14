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

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'

import {
  workbenchLimitFormSchema,
  type WorkbenchConcurrency,
  type WorkbenchLimitForm,
  type WorkbenchLimitUpdate,
} from './schema'

export function WorkbenchLimitForm(props: {
  snapshot: WorkbenchConcurrency
  canEdit: boolean
  busy: boolean
  onSave: (input: WorkbenchLimitUpdate) => void
}) {
  const { t } = useTranslation()
  const desired = props.snapshot.desired
  const form = useForm<WorkbenchLimitForm>({
    resolver: zodResolver(workbenchLimitFormSchema),
    defaultValues: {
      tasks: String(desired.tasks),
      generation: String(desired.generation),
      localMedia: String(desired.localMedia),
    },
  })
  const fields = [
    {
      name: 'tasks' as const,
      label: t('Workbench task concurrency'),
      maximum: 16,
    },
    {
      name: 'generation' as const,
      label: t('Workbench media generation concurrency'),
      maximum: 16,
    },
    {
      name: 'localMedia' as const,
      label: t('Workbench local processing concurrency'),
      maximum: 4,
    },
  ]
  return (
    <Form {...form}>
      <form
        noValidate
        className='space-y-4'
        onSubmit={form.handleSubmit((values) => {
          if (!props.canEdit || props.busy) return
          props.onSave({
            expectedRevision: desired.revision,
            tasks: Number(values.tasks),
            generation: Number(values.generation),
            localMedia: Number(values.localMedia),
          })
        })}
      >
        <div className='grid gap-4 sm:grid-cols-3'>
          {fields.map((item) => (
            <FormField
              key={item.name}
              control={form.control}
              name={item.name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{item.label}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      inputMode='numeric'
                      disabled={!props.canEdit || props.busy}
                      aria-describedby={`workbench-${item.name}-range`}
                    />
                  </FormControl>
                  <p
                    id={`workbench-${item.name}-range`}
                    className='text-muted-foreground text-xs'
                  >
                    {t('Allowed range: 1–{{maximum}}', {
                      maximum: item.maximum,
                    })}
                  </p>
                  <FormMessage>
                    {form.formState.errors[item.name] &&
                      t('Enter a whole number in the allowed range')}
                  </FormMessage>
                </FormItem>
              )}
            />
          ))}
        </div>
        {props.canEdit && (
          <Button
            type='submit'
            disabled={props.busy || !form.formState.isDirty}
          >
            {t('Save workbench concurrency')}
          </Button>
        )}
      </form>
    </Form>
  )
}
