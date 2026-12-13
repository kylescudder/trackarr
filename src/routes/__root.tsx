import { createRootRoute, redirect } from '@tanstack/react-router'
import { getViewer } from '@/lib/viewer'
import styles from '@/styles.css?url'
import { NotFound } from '../views/NotFound'
import { RootComponent, RootDocument } from '../views/RootLayout'

export const Route = createRootRoute({
  // Guard every application page before SSR and client navigation, including
  // Profile and unknown URLs. Authentication and recovery must stay reachable.
  beforeLoad: async ({ location }) => {
    if (location.pathname.startsWith('/auth/')) return
    if (!(await getViewer())) {
      throw redirect({
        statusCode: 302,
        href:
          '/auth/sign-in?redirectTo=' +
          encodeURIComponent(location.pathname + location.searchStr)
      })
    }
  },
  head: () => ({
    meta: [
      { charSet: 'UTF-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1.0' },
      { name: 'theme-color', content: '#edf1ea' },
      { title: 'Trackarr · What everyone watched' }
    ],
    links: [
      { rel: 'stylesheet', href: styles },
      { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '32x32',
        href: '/favicon-32x32.png'
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '16x16',
        href: '/favicon-16x16.png'
      },
      {
        rel: 'apple-touch-icon',
        sizes: '180x180',
        href: '/apple-touch-icon.png'
      }
    ]
  }),
  component: RootComponent,
  shellComponent: RootDocument,
  notFoundComponent: NotFound
})
