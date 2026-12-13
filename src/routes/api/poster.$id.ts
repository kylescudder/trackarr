import { createFileRoute } from '@tanstack/react-router'
import { ApiError, isItemId, poster, respond } from '../../../server/emby'
import { requireMember } from '@/server/auth'

export const Route = createFileRoute('/api/poster/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await requireMember(request)
          if (!isItemId(params.id)) throw new ApiError('Unknown title.', 404)
          const width =
            new URL(request.url).searchParams.get('size') === '500' ? 500 : 250
          return await poster(params.id, width)
        } catch (error) {
          // Same JSON errors (and no-store) as the other API routes.
          return respond(() => Promise.reject(error))
        }
      }
    }
  }
})
