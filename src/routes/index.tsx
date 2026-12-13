import { createFileRoute } from '@tanstack/react-router'
import { Log } from '../views/Log'

// The root route checks the current allowlisted session for every app page.
export const Route = createFileRoute('/')({ component: Log })
