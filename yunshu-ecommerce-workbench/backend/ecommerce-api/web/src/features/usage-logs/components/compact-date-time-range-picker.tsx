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
import { CalendarDays } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import type { DateRange } from 'react-day-picker'
import { enUS, fr, ja, ru, vi, zhCN, zhTW } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'

import { TimePicker } from '@/components/time-picker'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import dayjs from '@/lib/dayjs'
import { cn } from '@/lib/utils'

interface CompactDateTimeRangePickerProps {
  start?: Date
  end?: Date
  onChange: (range: { start?: Date; end?: Date }) => void
  className?: string
}
const calendarLocales = {
  en: enUS,
  zh: zhCN,
  zhCN,
  'zh-CN': zhCN,
  zhTW,
  'zh-TW': zhTW,
  fr,
  ru,
  ja,
  vi,
}

function dateText(value?: Date): string {
  return value && Number.isFinite(value.getTime())
    ? dayjs(value).format('YYYY-MM-DD')
    : ''
}
function timeText(value: Date | undefined, fallback: string): string {
  return value && Number.isFinite(value.getTime())
    ? dayjs(value).format('HH:mm:ss')
    : fallback
}
/** Strict local wall-clock input, including leap days and DST gaps. */
function localDateTime(
  date: string,
  time: string,
  original?: Date
): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined
  const parts = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time)
  if (!parts) return undefined
  const clock = `${parts[1].padStart(2, '0')}:${parts[2]}:${parts[3] ?? '00'}`
  // A repeated wall-clock hour does not identify its UTC offset. Keep an
  // untouched endpoint's exact instant rather than choosing the first fold.
  if (
    original &&
    Number.isFinite(original.getTime()) &&
    date === dateText(original) &&
    clock === timeText(original, '')
  ) {
    return new Date(original.getTime())
  }
  const parsed = new Date(`${date}T${clock}`)
  return Number.isFinite(parsed.getTime()) &&
    dayjs(parsed).format('YYYY-MM-DDTHH:mm:ss') === `${date}T${clock}`
    ? parsed
    : undefined
}

export function CompactDateTimeRangePicker(
  props: CompactDateTimeRangePickerProps
) {
  const { t, i18n } = useTranslation()
  const id = useId()
  const calendarLocale =
    calendarLocales[i18n.language as keyof typeof calendarLocales] ?? enUS
  const [open, setOpen] = useState(false)
  const [startDate, setStartDate] = useState(dateText(props.start))
  const [endDate, setEndDate] = useState(dateText(props.end))
  const [startTime, setStartTime] = useState(timeText(props.start, '00:00:00'))
  const [endTime, setEndTime] = useState(timeText(props.end, '23:59:59'))
  const [month, setMonth] = useState(props.start ?? props.end ?? new Date())
  const draftStart = localDateTime(startDate, startTime, props.start)
  const draftEnd = localDateTime(endDate, endTime, props.end)
  const invalidStart = Boolean(startDate && !draftStart)
  const invalidEnd = Boolean(endDate && !draftEnd)
  const reversed = Boolean(draftStart && draftEnd && draftStart > draftEnd)
  const invalid = invalidStart || invalidEnd || reversed
  const errorId = `${id}-error`
  const currentYear = new Date().getFullYear()
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const selected: DateRange | undefined =
    draftStart || draftEnd ? { from: draftStart, to: draftEnd } : undefined
  const label = useMemo(() => {
    if (!props.start && !props.end) return t('Date Range')
    const start = props.start
      ? dayjs(props.start).format('YYYY-MM-DD HH:mm:ss')
      : '-'
    const end = props.end ? dayjs(props.end).format('YYYY-MM-DD HH:mm:ss') : '-'
    return `${start} ~ ${end}`
  }, [props.start, props.end, t])
  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setStartDate(dateText(props.start))
      setEndDate(dateText(props.end))
      setStartTime(timeText(props.start, '00:00:00'))
      setEndTime(timeText(props.end, '23:59:59'))
      setMonth(props.start ?? props.end ?? new Date())
    }
    setOpen(nextOpen)
  }
  function applyDraft() {
    if (invalid) return
    props.onChange({ start: draftStart, end: draftEnd })
    setOpen(false)
  }
  function applyPreset(
    kind: 'today' | 'yesterday' | '24h' | '7d' | 'week' | '30d' | 'month'
  ) {
    const now = dayjs()
    const weekStart = calendarLocale.options?.weekStartsOn ?? 0
    const week = now
      .subtract((now.day() - weekStart + 7) % 7, 'day')
      .startOf('day')
    const ranges = {
      today: { start: now.startOf('day'), end: now.endOf('day') },
      yesterday: {
        start: now.subtract(1, 'day').startOf('day'),
        end: now.subtract(1, 'day').endOf('day'),
      },
      '24h': { start: now.subtract(24, 'hour'), end: now },
      '7d': {
        start: now.subtract(6, 'day').startOf('day'),
        end: now.endOf('day'),
      },
      week: { start: week, end: week.add(6, 'day').endOf('day') },
      '30d': {
        start: now.subtract(29, 'day').startOf('day'),
        end: now.endOf('day'),
      },
      month: { start: now.startOf('month'), end: now.endOf('month') },
    }
    const range = ranges[kind]
    props.onChange({ start: range.start.toDate(), end: range.end.toDate() })
    setOpen(false)
  }
  const presets = [
    { value: 'today', label: t('Today') },
    { value: 'yesterday', label: t('Yesterday') },
    { value: '24h', label: t('Last 24 hours') },
    { value: '7d', label: t('7 Days') },
    { value: 'week', label: t('This week') },
    { value: '30d', label: t('30 Days') },
    { value: 'month', label: t('Current month') },
  ] as const
  const endpoints = [
    {
      key: 'start',
      date: startDate,
      time: startTime,
      dateLabel: t('Start date'),
      timeLabel: t('Start Time'),
      invalid: invalidStart,
      parsed: draftStart,
      setDate: setStartDate,
      setTime: setStartTime,
    },
    {
      key: 'end',
      date: endDate,
      time: endTime,
      dateLabel: t('End date'),
      timeLabel: t('End Time'),
      invalid: invalidEnd,
      parsed: draftEnd,
      setDate: setEndDate,
      setTime: setEndTime,
    },
  ]
  const triggerText = [props.start, props.end]
    .map((value) => (value ? dayjs(value).format('YYYY/MM/DD HH:mm') : '—'))
    .join(' – ')
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            aria-label={label}
            title={label}
            className={cn(
              'h-9 w-full min-w-0 justify-start gap-2 px-2.5 text-start font-normal',
              props.className
            )}
          />
        }
      >
        <CalendarDays className='text-muted-foreground size-4 shrink-0' />
        <span className='truncate text-xs tabular-nums'>
          {props.start || props.end ? triggerText : t('Date Range')}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align='start'
        collisionPadding={12}
        data-range-panel=''
        className='max-h-[min(36rem,calc(100dvh-1.5rem),var(--available-height,100dvh))] w-88 max-w-[calc(100vw-1.5rem)] gap-0 overflow-hidden p-0'
      >
        <div className='flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2'>
          <PopoverTitle className='font-semibold'>
            {t('Select time range')}
          </PopoverTitle>
          <span
            className='text-muted-foreground truncate text-xs'
            title={timezone}
          >
            {t('Local time')}
          </span>
        </div>
        <div className='bg-muted/20 flex shrink-0 flex-wrap gap-1 border-b p-2'>
          {presets.map((preset) => (
            <Button
              key={preset.value}
              type='button'
              variant='ghost'
              size='sm'
              className='h-7 px-2 text-xs'
              onClick={() => applyPreset(preset.value)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <div
          data-range-scroll=''
          className='min-h-0 overflow-y-auto overscroll-contain p-3'
        >
          <Calendar
            mode='range'
            numberOfMonths={1}
            selected={selected}
            month={month}
            onMonthChange={setMonth}
            onSelect={(range) => {
              setStartDate(dateText(range?.from))
              setEndDate(dateText(range?.to))
            }}
            locale={calendarLocale}
            captionLayout='dropdown'
            startMonth={new Date(currentYear - 100, 0)}
            endMonth={new Date(currentYear + 100, 11)}
            className='w-full p-0 [--cell-size:2rem] [&_.rdp-day]:aspect-auto [&_[data-day]]:aspect-auto [&_[data-day]]:h-8'
            classNames={{
              root: 'rdp-root w-full',
              months: 'rdp-months relative flex w-full flex-col',
              month: 'rdp-month flex w-full min-w-0 flex-col gap-2',
              week: 'rdp-week mt-1 flex w-full',
            }}
          />
          <div
            className='mt-3 space-y-2 border-t pt-3'
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                event.target instanceof HTMLInputElement
              ) {
                event.preventDefault()
                applyDraft()
              }
            }}
          >
            {endpoints.map((endpoint) => (
              <div
                key={endpoint.key}
                className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-end gap-2 max-[359px]:grid-cols-1'
              >
                <div className='min-w-0 space-y-1'>
                  <Label
                    htmlFor={`${id}-${endpoint.key}-date`}
                    className='text-xs'
                  >
                    {endpoint.dateLabel}
                  </Label>
                  <Input
                    id={`${id}-${endpoint.key}-date`}
                    aria-label={endpoint.dateLabel}
                    placeholder='YYYY-MM-DD'
                    autoComplete='off'
                    value={endpoint.date}
                    aria-invalid={endpoint.invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    onChange={(event) => endpoint.setDate(event.target.value)}
                    onBlur={() => {
                      if (endpoint.parsed) setMonth(endpoint.parsed)
                    }}
                    className='h-8 min-w-0 px-2 text-xs tabular-nums'
                  />
                </div>
                <div className='min-w-0 space-y-1'>
                  <span className='text-muted-foreground block text-xs'>
                    {endpoint.timeLabel}
                  </span>
                  <TimePicker
                    value={endpoint.time}
                    onChange={endpoint.setTime}
                    aria-label={endpoint.timeLabel}
                    aria-invalid={endpoint.invalid || reversed}
                    aria-describedby={invalid ? errorId : undefined}
                    className='[&_[data-slot=native-select-icon]]:right-1 [&_[data-slot=native-select-icon]]:size-3 [&_select]:h-8 [&_select]:pr-5 [&_select]:pl-1.5 [&_select]:text-xs'
                  />
                </div>
              </div>
            ))}
          </div>
          {invalid && (
            <p
              id={errorId}
              role='alert'
              className='text-destructive mt-2 text-xs'
            >
              {reversed
                ? t('Start time must be before end time')
                : t('Invalid date or time')}
            </p>
          )}
        </div>
        <div className='bg-muted/20 flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2'>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            onClick={() => {
              setStartDate('')
              setEndDate('')
              setStartTime('00:00:00')
              setEndTime('23:59:59')
            }}
          >
            {t('Clear')}
          </Button>
          <div className='flex gap-2'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => setOpen(false)}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              disabled={invalid}
              onClick={applyDraft}
            >
              {t('Confirm')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
