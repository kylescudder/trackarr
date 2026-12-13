import { Link, useLocation } from '@tanstack/react-router'
import type { CSSProperties } from 'react'
import { buttonVariants } from '@/components/ui/button'
import { MINUTE_PX } from '../../shared/timeline'

// An unknown address: a blank strip of chart paper, torn off, with the way
// back to the timeline.
export function NotFound() {
  const { pathname } = useLocation()
  return (
    <main className='mx-auto max-w-[760px] px-4 pb-20 sm:px-8'>
      <p className='wide pt-6 pb-5 text-[26px] leading-none font-black tracking-[-0.02em] sm:pt-10'>
        Trackarr
      </p>
      <div
        aria-hidden='true'
        className='chart-paper border-rule h-36 border-l-2'
        style={{ '--minute': `${MINUTE_PX}px` } as CSSProperties}
      />
      <div className='break-line' aria-hidden='true' />
      <h1 className='narrow mt-8 text-[40px] leading-none font-extrabold'>
        There’s no page here
      </h1>
      <p className='text-muted-foreground mt-3 max-w-[60ch] text-[15px] break-words'>
        Nothing in Trackarr lives at {pathname}.
      </p>
      <Link to='/' className={buttonVariants({ className: 'mt-6' })}>
        Back to the timeline
      </Link>
    </main>
  )
}
