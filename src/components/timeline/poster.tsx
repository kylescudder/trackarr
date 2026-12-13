import { FilmIcon } from 'lucide-react'
import { useState } from 'react'

// A title's poster from Emby, or a plain card when Emby has none (or it fails
// to load). Fixed 2:3 frame so a bar never jumps as its poster arrives.
export function Poster({
  posterId,
  title,
  size,
  className = '',
  eager = false
}: {
  posterId: string | null
  title: string
  size: 250 | 500
  className?: string
  eager?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const frame = `relative aspect-[2/3] shrink-0 overflow-hidden bg-muted ${className}`
  if (!posterId || failed)
    return (
      <div
        className={`${frame} flex items-center justify-center`}
        aria-hidden='true'
      >
        <FilmIcon className='text-muted-foreground/60 size-1/3' />
      </div>
    )
  return (
    <img
      src={`/api/poster/${encodeURIComponent(posterId)}${size === 500 ? '?size=500' : ''}`}
      alt={`Poster for ${title}`}
      width={size === 500 ? 500 : 250}
      height={size === 500 ? 750 : 375}
      loading={eager ? 'eager' : 'lazy'}
      decoding='async'
      onError={() => setFailed(true)}
      className={`${frame} object-cover`}
    />
  )
}
