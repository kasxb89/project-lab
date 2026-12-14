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
import { Calendar03Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import * as React from 'react'
import { enUS, fr, ja, ru, vi, zhCN, zhTW } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { formatDateStr } from '@/lib/format'

const calendarLocales = { en: enUS, zhCN, zhTW, fr, ru, ja, vi } as const

type DatePickerProps = {
  selected: Date | undefined
  onSelect: (date: Date | undefined) => void
  placeholder?: string
  compact?: boolean
  'aria-label'?: string
}

function parseSelectableDate(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const [year, month, day] = value.split('-').map(Number)
  const result = new Date(year, month - 1, day)
  if (
    result.getFullYear() !== year ||
    result.getMonth() !== month - 1 ||
    result.getDate() !== day ||
    result < new Date(1900, 0, 1) ||
    result > new Date()
  ) {
    return undefined
  }
  return result
}

export function DatePicker(props: DatePickerProps) {
  const { t, i18n } = useTranslation()
  const inputId = React.useId()
  const selectedTime = props.selected?.getTime()
  const valueTime = Number.isFinite(selectedTime) ? selectedTime : undefined
  const selected = valueTime === undefined ? undefined : new Date(valueTime)
  const [open, setOpen] = React.useState(false)
  const [dateText, setDateText] = React.useState(
    selected ? formatDateStr(selected) : ''
  )
  const [month, setMonth] = React.useState(selected ?? new Date())
  const calendarLocale =
    calendarLocales[i18n.language as keyof typeof calendarLocales] ?? enUS
  const invalid = dateText !== '' && !parseSelectableDate(dateText)

  React.useEffect(() => {
    const current = valueTime === undefined ? undefined : new Date(valueTime)
    setDateText(current ? formatDateStr(current) : '')
    setMonth(current ?? new Date())
  }, [valueTime])

  const select = (date: Date | undefined) => {
    setDateText(date ? formatDateStr(date) : '')
    if (date) setMonth(date)
    props.onSelect(date)
    setOpen(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDateText(selected ? formatDateStr(selected) : '')
          setMonth(selected ?? new Date())
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            aria-label={
              props['aria-label'] ??
              (props.compact
                ? (props.placeholder ?? t('Select date'))
                : undefined)
            }
            data-empty={!selected}
            className={
              props.compact
                ? 'size-9 shrink-0 px-2'
                : 'data-[empty=true]:text-muted-foreground w-[240px] max-w-full justify-start text-start font-normal'
            }
          />
        }
      >
        {!props.compact &&
          (selected
            ? formatDateStr(selected)
            : (props.placeholder ?? t('Pick a date')))}
        <HugeiconsIcon
          icon={Calendar03Icon}
          aria-hidden='true'
          data-icon='inline-end'
          className={props.compact ? 'opacity-70' : 'ms-auto opacity-50'}
        />
      </PopoverTrigger>
      <PopoverContent
        align='start'
        collisionPadding={12}
        className='max-h-[calc(100dvh-2rem)] w-80 max-w-[calc(100vw-1.5rem)] gap-3 overflow-y-auto p-3'
      >
        <PopoverHeader>
          <PopoverTitle>{t('Select date')}</PopoverTitle>
        </PopoverHeader>
        <Calendar
          mode='single'
          month={month}
          onMonthChange={setMonth}
          captionLayout='dropdown'
          selected={selected}
          onSelect={select}
          locale={calendarLocale}
          startMonth={new Date(1900, 0)}
          endMonth={new Date()}
          disabled={(date: Date) =>
            date > new Date() || date < new Date(1900, 0, 1)
          }
          className='mx-auto w-full p-0 [--cell-size:--spacing(8)]'
        />
        <Separator />
        <Field data-invalid={invalid} className='gap-1.5'>
          <FieldLabel htmlFor={inputId}>{t('Date')}</FieldLabel>
          <Input
            id={inputId}
            type='text'
            autoComplete='off'
            placeholder='YYYY-MM-DD'
            value={dateText}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${inputId}-error` : undefined}
            onChange={(event) => {
              const value = event.target.value
              setDateText(value)
              const date = parseSelectableDate(value)
              if (date) {
                setMonth(date)
                props.onSelect(date)
              } else if (!value) props.onSelect(undefined)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                if (parseSelectableDate(dateText)) setOpen(false)
              }
            }}
            className='tabular-nums'
          />
          {invalid && (
            <FieldError id={`${inputId}-error`}>
              {t('Invalid date or time')}
            </FieldError>
          )}
        </Field>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => {
              const today = new Date()
              today.setHours(0, 0, 0, 0)
              select(today)
            }}
          >
            {t('Today')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='ghost'
            onClick={() => select(undefined)}
          >
            {t('Clear')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
