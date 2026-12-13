import { createFileRoute } from '@tanstack/react-router'
import { ALLOWED_DAYS } from '../../../shared/activity'
import { activity, ApiError, respond } from '../../../server/emby'
import { requireMember } from '@/server/auth'

export const Route = createFileRoute('/api/activity')({
  server: {
    handlers: {
      GET: ({ request }) =>
        respond(async () => {
          await requireMember(request)
          const days = Number(
            new URL(request.url).searchParams.get('days') ?? ALLOWED_DAYS[0]
          )
          if (!(ALLOWED_DAYS as readonly number[]).includes(days))
            throw new ApiError(
              `Choose ${ALLOWED_DAYS.join(', ')} days of activity.`,
              400
            )
          return activity(days)
        })
    }
  }
})
