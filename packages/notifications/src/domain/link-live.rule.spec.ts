import { describe, expect, it } from 'vitest'

import { identityIdFactory } from '@workspace/ids'

import { linkLive } from './link-live.rule'

const NOW = Date.parse('2026-12-04T10:00:00Z')
const LATER = NOW + 60_000
const EARLIER = NOW - 1
const identity = identityIdFactory.create()
const to = 'ada@example.test'

describe('linkLive', () => {
  describe('a verification link', () => {
    const check = { link: 'verification', identity, expiresAt: LATER } as const

    it('is live while unexpired, its email is the account’s and the account is unverified', () => {
      expect(
        linkLive(check, to, { link: 'verification', account: { email: to, verified: false } }, NOW),
      ).toBe(true)
    })

    it('is dead once expired, verified, moved to another email, or with the account gone', () => {
      const live = {
        link: 'verification',
        account: { email: to, verified: false },
      } as const

      expect(linkLive({ ...check, expiresAt: NOW }, to, live, NOW)).toBe(false)
      expect(
        linkLive(check, to, { link: 'verification', account: { email: to, verified: true } }, NOW),
      ).toBe(false)
      expect(
        linkLive(
          check,
          to,
          {
            link: 'verification',
            account: { email: 'b@example.test', verified: false },
          },
          NOW,
        ),
      ).toBe(false)
      expect(linkLive(check, to, { link: 'verification', account: undefined }, NOW)).toBe(false)
    })
  })

  describe('a reset link', () => {
    const check = { link: 'reset-password', identity, token: 't' } as const

    it('is live while its row is the account’s and unexpired', () => {
      expect(
        linkLive(
          check,
          to,
          {
            link: 'reset-password',
            row: { value: identity, expiresAt: LATER },
          },
          NOW,
        ),
      ).toBe(true)
    })

    it('is dead once spent or superseded (no row), expired, or held by another account', () => {
      expect(linkLive(check, to, { link: 'reset-password', row: undefined }, NOW)).toBe(false)
      expect(
        linkLive(
          check,
          to,
          {
            link: 'reset-password',
            row: { value: identity, expiresAt: EARLIER },
          },
          NOW,
        ),
      ).toBe(false)
      expect(
        linkLive(
          check,
          to,
          {
            link: 'reset-password',
            row: { value: identityIdFactory.create(), expiresAt: LATER },
          },
          NOW,
        ),
      ).toBe(false)
    })
  })

  describe.each(['confirm-email', 'delete-account'] as const)('a %s link', (link) => {
    const check = { link, identity, jti: 'j1' } as const

    it('is live while the account’s pending row holds its jti, unexpired', () => {
      expect(linkLive(check, to, { link, row: { value: 'j1', expiresAt: LATER } }, NOW)).toBe(true)
    })

    it('is dead once spent, replaced by a newer one, or expired', () => {
      expect(linkLive(check, to, { link, row: undefined }, NOW)).toBe(false)
      expect(linkLive(check, to, { link, row: { value: 'j2', expiresAt: LATER } }, NOW)).toBe(false)
      expect(linkLive(check, to, { link, row: { value: 'j1', expiresAt: NOW } }, NOW)).toBe(false)
    })
  })

  describe('an invitation link', () => {
    const check = {
      link: 'invitation',
      invitation: 'inv_x',
      token: 'k1',
    } as const

    it('is live while the invitation holds its token, unexpired', () => {
      expect(
        linkLive(
          check,
          to,
          { link: 'invitation', invitation: { token: 'k1', expiresAt: LATER } },
          NOW,
        ),
      ).toBe(true)
    })

    it('is dead once accepted or withdrawn, replaced, or expired', () => {
      expect(linkLive(check, to, { link: 'invitation', invitation: undefined }, NOW)).toBe(false)
      expect(
        linkLive(
          check,
          to,
          { link: 'invitation', invitation: { token: 'k2', expiresAt: LATER } },
          NOW,
        ),
      ).toBe(false)
      expect(
        linkLive(
          check,
          to,
          {
            link: 'invitation',
            invitation: { token: 'k1', expiresAt: EARLIER },
          },
          NOW,
        ),
      ).toBe(false)
    })
  })

  it('is dead when the state read is of another link than the check', () => {
    expect(
      linkLive(
        { link: 'confirm-email', identity, jti: 'j1' },
        to,
        { link: 'delete-account', row: { value: 'j1', expiresAt: LATER } },
        NOW,
      ),
    ).toBe(false)
  })
})
