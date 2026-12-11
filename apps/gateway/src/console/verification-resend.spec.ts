import { describe, expect, it } from 'vitest'

import type { AuthInstance } from '../auth/auth-instance'

import { verificationResend } from './verification-resend'

/** Better Auth's handler, answering `status` (or throwing) and keeping each request. */
function handlerAnswering(status: number | 'throws') {
  const seen: Request[] = []
  const auth: Pick<AuthInstance, 'handler'> = {
    handler: async (request: Request) => {
      seen.push(request)

      if (status === 'throws') {
        throw new Error('the handler failed')
      }

      return new Response(null, { status })
    },
  }

  return { auth, seen }
}

const REQUEST = { origin: 'http://gateway.test', signal: new AbortController().signal }

describe('verificationResend', () => {
  it("asks Better Auth to send the email's verification mail as a visitor asks it", async () => {
    const { auth, seen } = handlerAnswering(200)

    expect((await verificationResend(auth)('a@example.test', REQUEST))._unsafeUnwrap()).toBe('sent')

    expect(seen).toHaveLength(1)

    const [request] = seen

    expect(request?.url).toBe('http://gateway.test/backend/auth/send-verification-email')
    expect(request?.method).toBe('POST')
    expect(request?.headers.get('content-type')).toBe('application/json')
    expect(request?.headers.get('authorization')).toBeNull()
    expect(request?.headers.get('x-perch-device')).toBeNull()
    expect(await request?.text()).toBe('{"email":"a@example.test"}')
  })

  it('passes the asking call’s signal on', async () => {
    const { auth, seen } = handlerAnswering(200)
    const controller = new AbortController()

    const sent = await verificationResend(auth)('a@example.test', {
      ...REQUEST,
      signal: controller.signal,
    })

    expect(sent.isOk()).toBe(true)
    controller.abort()

    expect(seen[0]?.signal.aborted).toBe(true)
  })

  it('fails with a write failure naming the status when Better Auth answers otherwise', async () => {
    const { auth } = handlerAnswering(400)
    const error = (await verificationResend(auth)('a@example.test', REQUEST))._unsafeUnwrapErr()

    expect(error.code).toBe('data:WRITE_FAILED')
    expect(error.message).toContain('400')
  })

  it('fails with a write failure when Better Auth throws', async () => {
    const { auth } = handlerAnswering('throws')
    const error = (await verificationResend(auth)('a@example.test', REQUEST))._unsafeUnwrapErr()

    expect(error.code).toBe('data:WRITE_FAILED')
  })
})
