import { createFileRoute } from '@tanstack/react-router'
import { ApiError, isPosterId, poster, respond } from '../../../server/emby'
import { requireMember } from '@/server/auth'

export const Route = createFileRoute('/api/poster/$id')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await requireMember(request)
          const url = new URL(request.url)
          // Read from the URL itself, so a name with a slash in it
          // ("film:Face/Off") arrives whole and decoded once.
          let id = ''
          try {
            id = decodeURIComponent(
              url.pathname.slice(url.pathname.lastIndexOf('/api/poster/') + 12)
            )
          } catch {
            // Malformed percent-encoding falls through to "unknown title".
          }
          if (!isPosterId(id)) throw new ApiError('Unknown title.', 404)
          const width = url.searchParams.get('size') === '500' ? 500 : 250
          return await poster(id, width)
        } catch (error) {
          // Same JSON errors (and no-store) as the other API routes.
          return respond(() => Promise.reject(error))
        }
      }
    }
  }
})
