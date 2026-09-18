import { describe, expect, it } from 'vitest'

import { isStaleAnswer, logSourceKey, sameLogSource } from './log-source'

const current = (container: string) => ({ container, previous: false })
const previous = (container: string) => ({ container, previous: true })

describe('logSourceKey', () => {
  it('separates the current run from the previous run of one container', () => {
    expect(logSourceKey(current('api'))).not.toBe(logSourceKey(previous('api')))
  })

  it('separates containers', () => {
    expect(logSourceKey(current('api'))).not.toBe(logSourceKey(current('sidecar')))
  })

  it('is stable for the same source', () => {
    expect(logSourceKey(current('api'))).toBe(logSourceKey(current('api')))
  })

  it('cannot be confused by a container name that looks like the key format', () => {
    // A separator that can appear in a container name would let two different
    // sources collide. Container names cannot contain this one.
    expect(logSourceKey(current('previous-api'))).not.toBe(logSourceKey(previous('api')))
  })
})

describe('isStaleAnswer', () => {
  it('keeps an answer from the source on screen', () => {
    expect(isStaleAnswer(current('api'), current('api'))).toBe(false)
  })

  it('drops the previous run answering after the reader went back to the current one', () => {
    // The exact shape that put a finished fetch's error over live output.
    expect(isStaleAnswer(previous('api'), current('api'))).toBe(true)
  })

  it('drops an answer for a container the reader has switched away from', () => {
    expect(isStaleAnswer(current('sidecar'), current('api'))).toBe(true)
  })
})

describe('sameLogSource', () => {
  it('compares by value, not identity', () => {
    expect(sameLogSource({ container: 'api', previous: false }, current('api'))).toBe(true)
  })
})
