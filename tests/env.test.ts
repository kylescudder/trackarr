import { expect, test } from 'bun:test'
import { readEmbyEnv } from '../server/env'
import { ApiError } from '../server/errors'

const failure = (read: () => unknown) => {
  try {
    read()
  } catch (error) {
    return error as ApiError
  }
  throw new Error('expected a configuration error')
}

test('a missing key names the setting without stopping the server', () => {
  const error = failure(() =>
    readEmbyEnv({ EMBY_URL: 'http://emby:8096', EMBY_API_KEY: '' })
  )
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(503)
  expect(error.message).toContain('EMBY_API_KEY')
})

test('an Emby URL with credentials is rejected without echoing it', () => {
  const error = failure(() =>
    readEmbyEnv({
      EMBY_URL: 'http://user:secret-value@emby:8096',
      EMBY_API_KEY: 'key'
    })
  )
  expect(error.message).toContain('EMBY_URL')
  expect(error.message).not.toContain('secret-value')
})

test('an Emby URL with a query string is rejected', () => {
  const error = failure(() =>
    readEmbyEnv({
      EMBY_URL: 'http://emby:8096/?api_key=secret-value',
      EMBY_API_KEY: 'key'
    })
  )
  expect(error.message).toContain('EMBY_URL')
  expect(error.message).not.toContain('secret-value')
})

test('Emby URL keeps its URL base and drops trailing slashes', () => {
  expect(
    readEmbyEnv({
      EMBY_URL: 'http://emby:8096/emby/',
      EMBY_API_KEY: ' key '
    })
  ).toEqual({ EMBY_URL: 'http://emby:8096/emby', EMBY_API_KEY: 'key' })
})
