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
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, expect, test, vi } from 'vitest'

import { DatePicker } from '../date-picker'
import { DateTimePicker } from '../datetime-picker'

const selected = new Date(2026, 9, 11)

async function setInterfaceLanguage(language: string) {
  if (!i18next.hasResourceBundle(language, 'translation')) {
    i18next.addResourceBundle(language, 'translation', {})
  }
  await act(() => i18next.changeLanguage(language))
}

afterEach(async () => {
  await act(() => i18next.changeLanguage('en'))
  vi.useRealTimers()
})

test.each([
  ['en', 'Oct'],
  ['zhCN', '10月'],
  ['zhTW', '10月'],
  ['fr', 'oct.'],
  ['ru', 'окт.'],
  ['ja', '10月'],
  ['vi', 'Tháng 10'],
])(
  'uses the %s calendar month names in both date pickers',
  async (language, month) => {
    await setInterfaceLanguage(language)
    const date = render(
      <DatePicker selected={selected} onSelect={() => undefined} />
    )
    await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
    expect(
      screen.getByRole('option', { name: month, selected: true })
    ).toBeInTheDocument()
    date.unmount()
    render(<DateTimePicker value={selected} />)
    await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
    expect(
      screen.getByRole('option', { name: month, selected: true })
    ).toBeInTheDocument()
  }
)

test('updates an open calendar after switching language and falls back for unknown languages', async () => {
  render(<DatePicker selected={selected} onSelect={() => undefined} />)
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await setInterfaceLanguage('fr')
  expect(
    screen.getByRole('option', { name: 'oct.', selected: true })
  ).toBeInTheDocument()
  await setInterfaceLanguage('unknown-language')
  expect(
    screen.getByRole('option', { name: 'Oct', selected: true })
  ).toBeInTheDocument()
})

test('direct date entry immediately selects a valid date and Enter closes the panel without repeating selection', async () => {
  const onSelect = vi.fn()
  render(<DatePicker selected={selected} onSelect={onSelect} />)
  const trigger = screen.getByRole('button', { name: /2026-10-11/ })
  await userEvent.click(trigger)
  fireEvent.change(screen.getByLabelText('Date'), {
    target: { value: '2026-10-12' },
  })
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(new Date(2026, 9, 12))
  await userEvent.type(screen.getByLabelText('Date'), '{Enter}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(onSelect).toHaveBeenCalledTimes(1)
})

test.each(['1899-12-31', '9999-12-31', '2026-02-30'])(
  'rejects %s and keeps existing date bounds for direct input',
  async (date) => {
    const onSelect = vi.fn()
    render(<DatePicker selected={selected} onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: date } })
    expect(screen.getByLabelText('Date')).toHaveAttribute(
      'aria-invalid',
      'true'
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid date or time')
    expect(onSelect).not.toHaveBeenCalled()
  }
)

test('provides month and year jumps with a 1900 lower bound and immediately selects a calendar day', async () => {
  const onSelect = vi.fn()
  render(<DatePicker selected={selected} onSelect={onSelect} />)
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  expect(
    screen.getByRole('combobox', { name: 'Choose the Year' })
  ).toBeInTheDocument()
  expect(screen.getByRole('option', { name: '1900' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: '1899' })).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('combobox', { name: 'Choose the Month' }), {
    target: { value: '8' },
  })
  expect(
    screen.getByRole('option', { name: 'Sep', selected: true })
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /September 12/ }))
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(new Date(2026, 8, 12))
})

test('preserves a compact accessible trigger and keeps the panel within a mobile viewport', async () => {
  render(
    <DatePicker
      compact
      aria-label='Choose start date'
      selected={selected}
      onSelect={() => undefined}
    />
  )
  const trigger = screen.getByRole('button', { name: 'Choose start date' })
  expect(trigger).toHaveClass('size-9', 'shrink-0')
  await userEvent.click(trigger)
  expect(screen.getByRole('dialog')).toHaveClass(
    'max-w-[calc(100vw-1.5rem)]',
    'overflow-y-auto'
  )
  expect(screen.getByLabelText('Date')).toHaveValue('2026-10-11')
})

test('Today and Clear immediately update the date and external clearing resets direct input', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 27, 12, 30, 45))
  const onSelect = vi.fn()
  const view = render(<DatePicker selected={selected} onSelect={onSelect} />)
  await userEvent.click(screen.getByRole('button', { name: /2026-10-11/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(onSelect).toHaveBeenLastCalledWith(new Date(2026, 9, 27))
  view.rerender(
    <DatePicker selected={new Date(2026, 9, 27)} onSelect={onSelect} />
  )
  await userEvent.click(screen.getByRole('button', { name: /2026-10-27/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(onSelect).toHaveBeenLastCalledWith(undefined)
  view.rerender(<DatePicker selected={undefined} onSelect={onSelect} />)
  await userEvent.click(screen.getByRole('button', { name: 'Pick a date' }))
  expect(screen.getByLabelText('Date')).toHaveValue('')
})
