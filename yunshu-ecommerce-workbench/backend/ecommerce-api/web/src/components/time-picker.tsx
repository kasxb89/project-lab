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
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { cn } from '@/lib/utils'

interface TimePickerProps {
  value: string
  onChange: (value: string) => void
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
  disabled?: boolean
  className?: string
}

const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/
const hours = Array.from({ length: 24 }, (_, index) =>
  String(index).padStart(2, '0')
)
const minutesAndSeconds = Array.from({ length: 60 }, (_, index) =>
  String(index).padStart(2, '0')
)

export function TimePicker(props: TimePickerProps) {
  const { t } = useTranslation()
  const id = useId()
  const label = props['aria-label'] ?? t('Time')
  const valid = TIME_PATTERN.test(props.value)
  const parts = valid ? props.value.split(':') : ['00', '00', '00']
  const fields = [
    { label: t('Hour'), values: hours },
    { label: t('Minute'), values: minutesAndSeconds },
    { label: t('Second'), values: minutesAndSeconds },
  ]
  const invalid = props['aria-invalid'] || !valid

  return (
    <FieldGroup
      role='group'
      aria-label={label}
      aria-invalid={invalid}
      aria-describedby={props['aria-describedby']}
      className={cn('grid w-full min-w-0 grid-cols-3 gap-2', props.className)}
    >
      {fields.map((field, index) => (
        <Field
          key={field.label}
          data-disabled={props.disabled}
          data-invalid={invalid}
          className='min-w-0 gap-1'
        >
          <FieldLabel
            htmlFor={`${id}-${index}`}
            className='text-muted-foreground text-xs font-normal'
          >
            {field.label}
          </FieldLabel>
          <NativeSelect
            id={`${id}-${index}`}
            aria-label={`${field.label} ${label}`}
            aria-invalid={invalid}
            aria-describedby={props['aria-describedby']}
            disabled={props.disabled}
            value={parts[index]}
            className='w-full min-w-0 tabular-nums'
            onChange={(event) => {
              const next = [...parts]
              next[index] = event.target.value
              const value = next.join(':')
              if (
                !props.disabled &&
                TIME_PATTERN.test(value) &&
                value !== props.value
              ) {
                props.onChange(value)
              }
            }}
          >
            {field.values.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      ))}
    </FieldGroup>
  )
}
