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
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { DateTimePicker } from '../datetime-picker'

async function chooseTime(value: string) {
  const parts = value.split(':')
  for (const [index, label] of [
    'Hour Time',
    'Minute Time',
    'Second Time',
  ].entries()) {
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: label }),
      parts[index]
    )
  }
}

function expectTime(value: string) {
  const parts = value.split(':')
  for (const [index, label] of [
    'Hour Time',
    'Minute Time',
    'Second Time',
  ].entries()) {
    expect(screen.getByRole('combobox', { name: label })).toHaveValue(
      parts[index]
    )
  }
}

test('shows the complete selected local date and time in one trigger', () => {
  render(<DateTimePicker value={new Date(2026, 9, 11, 8, 30, 45)} />)
  expect(
    screen.getByRole('button', { name: '2026-10-11 08:30:45' })
  ).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByLabelText('Time')).not.toBeInTheDocument()
})

test('keeps clicked hours, minutes and seconds in a draft and commits exactly once on confirmation', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker value={new Date(2026, 9, 11, 8)} onChange={onChange} />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await chooseTime('08:30:45')
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    new Date(2026, 9, 11, 8, 30, 45)
  )
  expect(screen.getByRole('button', { name: /2026-10-11/ })).toHaveAttribute(
    'aria-expanded',
    'false'
  )
})

test('chooses zero seconds and confirms with the keyboard without typing a time', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker
      value={new Date(2026, 9, 11, 8, 0, 30)}
      onChange={onChange}
    />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await chooseTime('09:15:00')
  screen.getByRole('button', { name: 'Confirm' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    new Date(2026, 9, 11, 9, 15, 0)
  )
})

test.each(['Cancel', 'Escape'])(
  'discards the draft on %s and starts from the controlled value when reopened',
  async (action) => {
    const onChange = vi.fn()
    render(
      <DateTimePicker
        value={new Date(2026, 9, 11, 8, 30, 45)}
        onChange={onChange}
      />
    )
    const trigger = screen.getByRole('button', { name: /2026-10-11/ })
    await userEvent.click(trigger)
    await chooseTime('20:15:59')
    if (action === 'Cancel') {
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    } else {
      await userEvent.keyboard('{Escape}')
    }
    expect(onChange).not.toHaveBeenCalled()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(trigger)
    expectTime('08:30:45')
  }
)

test('rejects an invalid date with a valid selected clock without emitting an invalid Date', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker value={new Date(2026, 9, 11, 8)} onChange={onChange} />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2026-02-30' },
  })
  await chooseTime('08:30:45')
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Invalid date or time')
  expect(onChange).not.toHaveBeenCalled()
})

test('allows choosing time before date and retains both when a calendar day is selected', async () => {
  const onChange = vi.fn()
  render(<DateTimePicker onChange={onChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Select date' }))
  expect(screen.getByRole('combobox', { name: 'Hour Time' })).not.toBeDisabled()
  expect(
    screen.queryByRole('textbox', { name: 'Time' })
  ).not.toBeInTheDocument()
  await chooseTime('18:22:17')
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2026-10-11' },
  })
  const calendar = screen.getByRole('grid')
  await userEvent.click(
    within(calendar).getByRole('button', { name: /October 12/ })
  )
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    new Date(2026, 9, 12, 18, 22, 17)
  )
})

test('updates open drafts from external values and clears without retaining stale time', async () => {
  const onChange = vi.fn()
  const view = render(
    <DateTimePicker
      value={new Date(2026, 9, 11, 20, 30, 45)}
      onChange={onChange}
    />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await chooseTime('03:00:00')
  view.rerender(
    <DateTimePicker
      value={new Date(2026, 9, 12, 9, 15, 22)}
      onChange={onChange}
    />
  )
  expect(screen.getByLabelText('Date')).toHaveValue('2026-10-12')
  expectTime('09:15:22')
  view.rerender(<DateTimePicker value={undefined} onChange={onChange} />)
  expect(screen.getByLabelText('Date')).toHaveValue('')
  expectTime('00:00:00')
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2026-10-11' },
  })
  await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(undefined)
})

test('offers day boundary shortcuts without committing until Confirm', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker value={new Date(2026, 9, 11, 8)} onChange={onChange} />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Start of day' }))
  expectTime('00:00:00')
  await userEvent.click(screen.getByRole('button', { name: 'End of day' }))
  expectTime('23:59:59')
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    new Date(2026, 9, 11, 23, 59, 59)
  )
})

test('bounds the accessible panel to the viewport and provides direct date and 24-hour time labels', async () => {
  render(<DateTimePicker />)
  await userEvent.click(screen.getByRole('button', { name: 'Select date' }))
  const panel = screen.getByRole('dialog')
  expect(panel).toHaveClass(
    'w-[20rem]',
    'max-w-[calc(100vw-1.5rem)]',
    'overflow-y-auto'
  )
  const calendar = screen.getByRole('grid').closest('[data-slot=calendar]')
  expect(calendar).toHaveClass('w-full')
  expect(calendar).not.toHaveClass('w-fit')
  expect(screen.getByLabelText('Date')).toHaveAttribute(
    'placeholder',
    'YYYY-MM-DD'
  )
  expect(screen.getByRole('group', { name: 'Time' })).toHaveClass(
    'grid-cols-3',
    'min-w-0'
  )
  expectTime('00:00:00')
  expect(screen.getByText('Local time')).toBeVisible()
})

test('Today preserves the chosen time and Now fills both local fields without committing', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 27, 12, 30, 45))
  try {
    const onChange = vi.fn()
    render(
      <DateTimePicker
        value={new Date(2026, 9, 11, 8, 15, 22)}
        onChange={onChange}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(screen.getByLabelText('Date')).toHaveValue('2026-10-27')
    expectTime('08:15:22')
    await userEvent.click(screen.getByRole('button', { name: 'Now' }))
    expectTime('12:30:45')
    expect(onChange).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      new Date(2026, 9, 27, 12, 30, 45)
    )
  } finally {
    vi.useRealTimers()
  }
})

test('preserves an unchanged exact timestamp including milliseconds during a repeated local hour', async () => {
  const onChange = vi.fn()
  const value = new Date('2026-11-01T06:30:45.321Z')
  render(<DateTimePicker value={value} onChange={onChange} />)
  await userEvent.click(screen.getByRole('button'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(value)
})

test('accepts an edited valid noon on a date with a Sao Paulo midnight DST gap', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker value={new Date(2018, 10, 3, 8)} onChange={onChange} />
  )
  await userEvent.click(screen.getByRole('button'))
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2018-11-04' },
  })
  await chooseTime('12:30:45')
  expect(screen.getByLabelText('Date')).toHaveAttribute('aria-invalid', 'false')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    new Date(2018, 10, 4, 12, 30, 45)
  )
})

test('rejects edited midnight in Sao Paulo DST gap and accepts it where that local clock exists', async () => {
  const onChange = vi.fn()
  render(
    <DateTimePicker value={new Date(2018, 10, 3, 8)} onChange={onChange} />
  )
  await userEvent.click(screen.getByRole('button'))
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2018-11-04' },
  })
  await chooseTime('00:00:00')
  if (process.env.TZ === 'America/Sao_Paulo') {
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(screen.getByRole('group', { name: 'Time' })).toHaveAttribute(
      'aria-invalid',
      'true'
    )
    expect(onChange).not.toHaveBeenCalled()
  } else {
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(new Date(2018, 10, 4))
  }
})

test('fills the available trigger width by default and permits className width overrides', () => {
  const view = render(<DateTimePicker />)
  expect(screen.getByRole('button')).toHaveClass('w-full')
  view.rerender(<DateTimePicker className='w-64' />)
  expect(screen.getByRole('button')).toHaveClass('w-64')
  expect(screen.getByRole('button')).not.toHaveClass('w-full')
})

test('blocks a clicked clock in the New York spring DST gap while retaining valid calendar selection', async () => {
  const onChange = vi.fn()
  render(<DateTimePicker value={new Date(2026, 2, 7, 8)} onChange={onChange} />)
  await userEvent.click(screen.getByRole('button'))
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2026-03-08' },
  })
  await chooseTime('02:30:45')
  if (process.env.TZ === 'America/New_York') {
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(screen.getByRole('group', { name: 'Time' })).toHaveAttribute(
      'aria-invalid',
      'true'
    )
    expect(onChange).not.toHaveBeenCalled()
  } else {
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      new Date(2026, 2, 8, 2, 30, 45)
    )
  }
})
