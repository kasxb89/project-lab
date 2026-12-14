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
import { Calendar03Icon, Clock01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import * as React from 'react'
import { enUS, fr, ja, ru, vi, zhCN, zhTW } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'

import { TimePicker } from '@/components/time-picker'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import dayjs from '@/lib/dayjs'
import { formatDateStr, formatDateTimeStr } from '@/lib/format'
import { cn } from '@/lib/utils'

const calendarLocales = { en: enUS, zhCN, zhTW, fr, ru, ja, vi } as const

interface DateTimePickerProps {
  value?: Date
  onChange?: (date: Date | undefined) => void
  placeholder?: string
  className?: string
  'aria-label'?: string
}

function parseLocalDateTime(date: string, time: string): Date | undefined {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)
  ) {
    return undefined
  }
  const [year, month, day] = date.split('-').map(Number)
  const [hours, minutes, seconds = 0] = time.split(':').map(Number)
  const result = new Date(0)
  result.setFullYear(year, month - 1, day)
  result.setHours(hours, minutes, seconds, 0)
  // Round-trip each local field: invalid days and DST gaps must not roll forward.
  if (
    result.getFullYear() !== year ||
    result.getMonth() !== month - 1 ||
    result.getDate() !== day ||
    result.getHours() !== hours ||
    result.getMinutes() !== minutes ||
    result.getSeconds() !== seconds
  ) {
    return undefined
  }
  return result
}

export function DateTimePicker(props: DateTimePickerProps) {
  const { t, i18n } = useTranslation()
  const inputId = React.useId()
  const selectedTime = props.value?.getTime()
  const valueTime = Number.isFinite(selectedTime) ? selectedTime : undefined
  const selected = valueTime === undefined ? undefined : new Date(valueTime)
  const [open, setOpen] = React.useState(false)
  const [dateText, setDateText] = React.useState(
    selected ? formatDateStr(selected) : ''
  )
  const [timeText, setTimeText] = React.useState(
    selected ? dayjs(selected).format('HH:mm:ss') : '00:00:00'
  )
  const [month, setMonth] = React.useState(selected ?? new Date())
  const calendarLocale =
    calendarLocales[i18n.language as keyof typeof calendarLocales] ?? enUS
  const currentYear = new Date().getFullYear()
  // Some dates have no local midnight but still contain valid daytime hours.
  const calendarDate = parseLocalDateTime(dateText, '12:00:00')
  const unchangedDraft =
    selected &&
    dateText === formatDateStr(selected) &&
    timeText === dayjs(selected).format('HH:mm:ss')
  // Preserve the exact instant (including repeated DST hours and milliseconds)
  // when the displayed fields were not edited.
  const draft = unchangedDraft
    ? selected
    : parseLocalDateTime(dateText, timeText)
  const invalidDate = dateText !== '' && !calendarDate
  const invalidTime = !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(timeText)
  const invalid = invalidDate || invalidTime || Boolean(calendarDate && !draft)

  React.useEffect(() => {
    const current = valueTime === undefined ? undefined : new Date(valueTime)
    setDateText(current ? formatDateStr(current) : '')
    setTimeText(current ? dayjs(current).format('HH:mm:ss') : '00:00:00')
    setMonth(current ?? new Date())
  }, [valueTime])

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setDateText(selected ? formatDateStr(selected) : '')
      setTimeText(selected ? dayjs(selected).format('HH:mm:ss') : '00:00:00')
      setMonth(selected ?? new Date())
    }
    setOpen(next)
  }

  const confirm = () => {
    if (!draft) return
    props.onChange?.(draft)
    setOpen(false)
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      confirm()
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            aria-label={props['aria-label']}
            className={cn(
              'w-full min-w-0 justify-start gap-2 font-normal',
              !selected && 'text-muted-foreground',
              props.className
            )}
          />
        }
      >
        <HugeiconsIcon
          icon={Calendar03Icon}
          aria-hidden='true'
          data-icon='inline-start'
        />
        <span className='min-w-0 truncate tabular-nums'>
          {selected
            ? formatDateTimeStr(selected)
            : (props.placeholder ?? t('Select date'))}
        </span>
        <HugeiconsIcon
          icon={Clock01Icon}
          aria-hidden='true'
          data-icon='inline-end'
          className='ms-auto opacity-60'
        />
      </PopoverTrigger>
      <PopoverContent
        align='start'
        collisionPadding={12}
        className='max-h-[calc(100dvh-2rem)] w-[20rem] max-w-[calc(100vw-1.5rem)] gap-3 overflow-y-auto p-3'
      >
        <PopoverHeader>
          <PopoverTitle>{t('Select date')}</PopoverTitle>
          <PopoverDescription>{t('Local time')}</PopoverDescription>
        </PopoverHeader>
        <Calendar
          mode='single'
          selected={calendarDate}
          month={month}
          onMonthChange={setMonth}
          captionLayout='dropdown'
          onSelect={(date) => {
            setDateText(date ? formatDateStr(date) : '')
            if (date) setMonth(date)
          }}
          locale={calendarLocale}
          startMonth={new Date(currentYear - 100, 0)}
          endMonth={new Date(currentYear + 100, 11)}
          className='mx-auto p-0 [--cell-size:--spacing(8)]'
          classNames={{ root: 'w-full' }}
        />
        <Separator />
        <FieldGroup className='gap-3'>
          <Field data-invalid={invalidDate} className='min-w-0 gap-1.5'>
            <FieldLabel htmlFor={`${inputId}-date`}>{t('Date')}</FieldLabel>
            <Input
              id={`${inputId}-date`}
              type='text'
              autoComplete='off'
              placeholder='YYYY-MM-DD'
              value={dateText}
              aria-invalid={invalidDate}
              aria-describedby={invalid ? `${inputId}-error` : undefined}
              onChange={(event) => {
                setDateText(event.target.value)
                const date = parseLocalDateTime(event.target.value, '12:00:00')
                if (date) setMonth(date)
              }}
              onKeyDown={handleInputKeyDown}
              className='tabular-nums'
            />
          </Field>
          <TimePicker
            value={timeText}
            onChange={setTimeText}
            aria-label={t('Time')}
            aria-invalid={invalidTime || Boolean(calendarDate && !draft)}
            aria-describedby={invalid ? `${inputId}-error` : undefined}
          />
        </FieldGroup>
        {invalid && (
          <FieldError id={`${inputId}-error`}>
            {t('Invalid date or time')}
          </FieldError>
        )}
        <div className='flex flex-wrap gap-1.5'>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => {
              const today = new Date()
              setDateText(formatDateStr(today))
              setMonth(today)
            }}
          >
            {t('Today')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => {
              const now = new Date()
              setDateText(formatDateStr(now))
              setTimeText(dayjs(now).format('HH:mm:ss'))
              setMonth(now)
            }}
          >
            {t('Now')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => setTimeText('00:00:00')}
          >
            {t('Start of day')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => setTimeText('23:59:59')}
          >
            {t('End of day')}
          </Button>
        </div>
        <Separator />
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            type='button'
            size='sm'
            variant='ghost'
            onClick={() => {
              setDateText('')
              setTimeText('00:00:00')
              props.onChange?.(undefined)
              setOpen(false)
            }}
          >
            {t('Clear')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            className='ms-auto'
            onClick={() => setOpen(false)}
          >
            {t('Cancel')}
          </Button>
          <Button type='button' size='sm' disabled={!draft} onClick={confirm}>
            {t('Confirm')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
