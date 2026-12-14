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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { TimePicker } from '../time-picker'

test('shows a compact three-part 24-hour picker with every minute and second available', () => {
  render(<TimePicker value='23:59:58' onChange={vi.fn()} />)
  const picker = screen.getByRole('group', { name: 'Time' })
  expect(picker).toHaveClass('grid-cols-3', 'w-full', 'min-w-0')
  const hours = within(picker).getByRole('combobox', { name: 'Hour Time' })
  const minutes = within(picker).getByRole('combobox', { name: 'Minute Time' })
  const seconds = within(picker).getByRole('combobox', { name: 'Second Time' })
  expect(hours).toHaveValue('23')
  expect(minutes).toHaveValue('59')
  expect(seconds).toHaveValue('58')
  expect(within(hours).getAllByRole('option')).toHaveLength(24)
  expect(within(minutes).getAllByRole('option')).toHaveLength(60)
  expect(within(seconds).getAllByRole('option')).toHaveLength(60)
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})

test('clicking each part emits one padded time while retaining the other selected parts', async () => {
  const onChange = vi.fn()
  function ControlledTime() {
    const [value, setValue] = useState('23:59:58')
    return (
      <TimePicker
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange(next)
        }}
      />
    )
  }
  render(<ControlledTime />)
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Hour Time' }),
    '00'
  )
  expect(onChange).toHaveBeenLastCalledWith('00:59:58')
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Minute Time' }),
    '01'
  )
  expect(onChange).toHaveBeenLastCalledWith('00:01:58')
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Second Time' }),
    '02'
  )
  expect(onChange).toHaveBeenLastCalledWith('00:01:02')
  expect(onChange).toHaveBeenCalledTimes(3)
})

test('uses distinct accessible part names and supports tab navigation', async () => {
  render(
    <TimePicker value='08:30:45' onChange={vi.fn()} aria-label='Start time' />
  )
  expect(screen.getByRole('group', { name: 'Start time' })).toBeVisible()
  await userEvent.tab()
  expect(
    screen.getByRole('combobox', { name: 'Hour Start time' })
  ).toHaveFocus()
  await userEvent.tab()
  expect(
    screen.getByRole('combobox', { name: 'Minute Start time' })
  ).toHaveFocus()
  await userEvent.tab()
  expect(
    screen.getByRole('combobox', { name: 'Second Start time' })
  ).toHaveFocus()
})

test('reflects controlled updates without emitting callbacks and disables every part together', async () => {
  const onChange = vi.fn()
  const view = render(<TimePicker value='08:30:45' onChange={onChange} />)
  view.rerender(<TimePicker value='17:22:19' onChange={onChange} disabled />)
  const parts = screen.getAllByRole('combobox')
  expect(parts.map((part) => (part as HTMLSelectElement).value)).toEqual([
    '17',
    '22',
    '19',
  ])
  for (const part of parts) expect(part).toBeDisabled()
  await userEvent.selectOptions(parts[0], '01')
  expect(onChange).not.toHaveBeenCalled()
})

test('recovers from an invalid external string with selectable valid parts and no mount callback', async () => {
  const onChange = vi.fn()
  render(<TimePicker value='24:80:99' onChange={onChange} />)
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Minute Time' }),
    '15'
  )
  expect(onChange).toHaveBeenCalledExactlyOnceWith('00:15:00')
})
