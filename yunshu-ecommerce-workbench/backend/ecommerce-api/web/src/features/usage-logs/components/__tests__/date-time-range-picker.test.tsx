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
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'

import { CompactDateTimeRangePicker } from '../compact-date-time-range-picker'

function originalRange() {
  return {
    start: new Date(2026, 9, 10, 9, 30, 15),
    end: new Date(2026, 9, 12, 17, 45, 59),
  }
}

async function openRange(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^2026-/ }))
}

async function selectClock(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  value: string
) {
  const parts = value.split(':')
  for (const [index, unit] of ['Hour', 'Minute', 'Second'].entries()) {
    await user.selectOptions(
      screen.getByRole('combobox', { name: `${unit} ${label}` }),
      parts[index]
    )
  }
}
function expectClock(label: string, value: string) {
  const parts = value.split(':')
  for (const [index, unit] of ['Hour', 'Minute', 'Second'].entries()) {
    expect(
      screen.getByRole('combobox', { name: `${unit} ${label}` })
    ).toHaveValue(parts[index])
  }
}

it('selects endpoint hours, minutes and seconds without entering time text', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  expect(
    screen.queryByRole('textbox', { name: 'Start Time' })
  ).not.toBeInTheDocument()
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Hour Start Time' }),
    '08'
  )
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Minute Start Time' }),
    '12'
  )
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Second Start Time' }),
    '34'
  )
  expect(onChange).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: new Date(2026, 9, 10, 8, 12, 34),
    end: originalRange().end,
  })
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 27, 12, 34, 56))
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  await i18next.changeLanguage('en')
})

it('edits calendar dates and separate clock fields without publishing until confirmation', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)

  const startDate = screen.getByLabelText('Start date')
  await user.clear(startDate)
  await user.type(startDate, '2026-10-11')
  await selectClock(user, 'Start Time', '08:12:34')
  await selectClock(user, 'End Time', '18:23:45')

  expect(screen.getByLabelText('End date')).toHaveValue('2026-10-12')
  expect(onChange).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: new Date(2026, 9, 11, 8, 12, 34),
    end: new Date(2026, 9, 12, 18, 23, 45),
  })
  expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument()
})

it('preserves unedited instants and milliseconds across the repeated daylight-saving hour', async () => {
  vi.useRealTimers()
  const user = userEvent.setup()
  const onChange = vi.fn()
  const start = new Date('2026-11-01T06:30:45.123Z')
  const end = new Date('2026-11-01T06:45:59.987Z')
  render(
    <CompactDateTimeRangePicker start={start} end={end} onChange={onChange} />
  )
  await openRange(user)

  // Run this suite with TZ=America/New_York to exercise the real second
  // occurrence of 01:30 after the clock rolls back, without mocking Date.
  if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/New_York') {
    const firstOccurrence = new Date('2026-11-01T05:30:45.123Z')
    expect(firstOccurrence.getHours()).toBe(start.getHours())
    expect(firstOccurrence.getTimezoneOffset()).toBe(240)
    expect(start.getTimezoneOffset()).toBe(300)
    expectClock('Start Time', '01:30:45')
    expectClock('End Time', '01:45:59')
  }

  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ start, end })

  // Editing the other endpoint must not rebuild the unchanged repeated hour.
  await openRange(user)
  const editedEnd = new Date('2026-11-01T07:45:59.000Z')
  const editedEndTime = [
    editedEnd.getHours(),
    editedEnd.getMinutes(),
    editedEnd.getSeconds(),
  ]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
  await selectClock(user, 'End Time', editedEndTime)
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledTimes(2)
  expect(onChange).toHaveBeenLastCalledWith({ start, end: editedEnd })
})

it('rejects invalid dates and reversed times with visible validation before publishing', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  const startDate = screen.getByLabelText('Start date')
  const confirm = screen.getByRole('button', { name: 'Confirm' })

  fireEvent.change(startDate, { target: { value: '2026-02-30' } })
  expect(startDate).toHaveAttribute('aria-invalid', 'true')
  expect(confirm).toBeDisabled()
  expect(screen.getByRole('alert')).toBeVisible()

  fireEvent.change(startDate, { target: { value: '2026-10-10' } })
  expect(
    within(
      screen.getByRole('combobox', { name: 'Hour Start Time' })
    ).queryByRole('option', { name: '25' })
  ).not.toBeInTheDocument()

  fireEvent.change(startDate, { target: { value: '2026-10-12' } })
  await selectClock(user, 'Start Time', '18:00:00')
  expect(confirm).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Start time must be before end time'
  )
  await user.click(confirm)
  expect(onChange).not.toHaveBeenCalled()
})

it('allows clearing one endpoint while retaining the other endpoint and its seconds', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const range = originalRange()
  render(<CompactDateTimeRangePicker {...range} onChange={onChange} />)
  await openRange(user)
  await user.clear(screen.getByLabelText('End date'))
  expect(onChange).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: range.start,
    end: undefined,
  })
})

it('stages Clear until confirmation instead of changing the applied range immediately', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  await user.click(screen.getByRole('button', { name: 'Clear' }))
  expect(screen.getByLabelText('Start date')).toHaveValue('')
  expect(screen.getByLabelText('End date')).toHaveValue('')
  expect(onChange).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: undefined,
    end: undefined,
  })
})

it('discards drafts on Cancel and Escape and reopens from the latest controlled props', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  const view = render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  await user.clear(screen.getByLabelText('Start date'))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument()
  await openRange(user)
  expect(screen.getByLabelText('Start date')).toHaveValue('2026-10-10')
  await user.clear(screen.getByLabelText('End date'))
  await user.keyboard('{Escape}')
  expect(screen.queryByLabelText('End date')).not.toBeInTheDocument()

  view.rerender(
    <CompactDateTimeRangePicker
      start={new Date(2026, 9, 20, 1, 2, 3)}
      end={new Date(2026, 9, 21, 4, 5, 6)}
      onChange={onChange}
    />
  )
  await openRange(user)
  expect(screen.getByLabelText('Start date')).toHaveValue('2026-10-20')
  expectClock('Start Time', '01:02:03')
  expect(screen.getByLabelText('End date')).toHaveValue('2026-10-21')
  expectClock('End Time', '04:05:06')
  expect(onChange).not.toHaveBeenCalled()
})

it.each([
  {
    name: 'Today',
    start: new Date(2026, 9, 27),
    end: new Date(2026, 9, 27, 23, 59, 59, 999),
  },
  {
    name: 'Yesterday',
    start: new Date(2026, 9, 26),
    end: new Date(2026, 9, 26, 23, 59, 59, 999),
  },
  {
    name: 'Last 24 hours',
    start: new Date(2026, 9, 26, 12, 34, 56),
    end: new Date(2026, 9, 27, 12, 34, 56),
  },
])(
  'immediately applies $name with its local calendar or rolling-hour boundaries',
  async ({ name, start, end }) => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
    )
    await openRange(user)
    await user.click(screen.getByRole('button', { name }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ start, end })
    expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument()
  }
)

it('uses the Chinese calendar Monday boundary for the current-week preset', async () => {
  i18next.addResourceBundle('zhCN', 'translation', zh.translation, true, true)
  await i18next.changeLanguage('zhCN')
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  await user.click(screen.getByRole('button', { name: '本周' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: new Date(2026, 9, 26),
    end: new Date(2026, 10, 1, 23, 59, 59, 999),
  })
})

it('preserves existing endpoint clocks when a day is selected directly on the range calendar', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <CompactDateTimeRangePicker {...originalRange()} onChange={onChange} />
  )
  await openRange(user)
  await user.click(
    screen.getByRole('button', { name: /Wednesday, October 14th, 2026/ })
  )
  expectClock('Start Time', '09:30:15')
  expectClock('End Time', '17:45:59')
  expect(onChange).not.toHaveBeenCalled()
})

it('selects a complete calendar range with full-day default clocks when the range starts empty', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<CompactDateTimeRangePicker onChange={onChange} />)
  await user.click(screen.getByRole('button', { name: 'Date Range' }))
  await user.click(
    screen.getByRole('button', { name: /Wednesday, October 14th, 2026/ })
  )
  await user.click(
    screen.getByRole('button', { name: /Friday, October 16th, 2026/ })
  )
  expect(onChange).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    start: new Date(2026, 9, 14, 0, 0, 0),
    end: new Date(2026, 9, 16, 23, 59, 59),
  })
})

it('opens one full-width calendar with bounded scrolling and reachable confirm actions', async () => {
  const user = userEvent.setup()
  render(
    <CompactDateTimeRangePicker
      {...originalRange()}
      onChange={() => undefined}
    />
  )
  const trigger = screen.getByRole('button', { name: /^2026-/ })
  expect(trigger).toHaveClass('h-9')
  await user.click(trigger)
  expect(screen.getAllByRole('grid')).toHaveLength(1)
  const calendar = screen.getByRole('grid').closest('[data-slot="calendar"]')
  expect(calendar).toHaveClass('w-full')
  expect(calendar).not.toHaveClass('w-fit')
  const panel = document.querySelector('[data-range-panel]')
  const scroll = document.querySelector('[data-range-scroll]')
  expect(panel).toHaveClass('overflow-hidden')
  expect(scroll).toHaveClass('overflow-y-auto')
  expect(panel).toContainElement(
    screen.getByRole('button', { name: 'Confirm' })
  )
  expect(scroll).not.toContainElement(
    screen.getByRole('button', { name: 'Confirm' })
  )
  expect(screen.getByRole('group', { name: 'Start Time' })).toBeVisible()
  expect(screen.getByRole('group', { name: 'End Time' })).toBeVisible()
})
