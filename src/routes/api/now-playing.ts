import { createFileRoute } from '@tanstack/react-router'
import { nowPlaying, respond } from '../../../server/emby'
import { requireMember } from '@/server/auth'

export const Route = createFileRoute('/api/now-playing')({
  server: {
    handlers: {
      GET: ({ request }) =>
        respond(async () => {
          await requireMember(request)
          return {
            sessions: await nowPlaying(),
            checkedAt: new Date().toISOString()
          }
        })
    }
  }
})
