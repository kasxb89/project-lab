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
import { Pause, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

import { useAmbientMotion } from './ambient-motion-context'

export function AmbientMotionToggle() {
  const motion = useAmbientMotion()
  const { t } = useTranslation()
  if (!motion) return null

  let label = t('Pause background animation')
  if (motion.reducedMotion) {
    label = t('Background animation follows reduced motion preference')
  } else if (motion.paused) {
    label = t('Resume background animation')
  }

  return (
    <Button
      variant='ghost'
      size='icon'
      type='button'
      aria-label={label}
      aria-pressed={motion.paused}
      title={label}
      disabled={motion.reducedMotion}
      onClick={motion.toggle}
      className='ambient-motion-toggle shrink-0'
    >
      {motion.paused || motion.reducedMotion ? (
        <Play aria-hidden='true' className='size-4' />
      ) : (
        <Pause aria-hidden='true' className='size-4' />
      )}
    </Button>
  )
}
