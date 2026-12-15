import { describe, expect, it } from 'vitest'

import { VERSION, isV3Like, isV4, slugToVersion, versionLabel, versionToSlug } from './addresses'

describe('protocol version numbering', () => {
  it('numbers each version as users see it', () => {
    expect(VERSION).toEqual({ V2: 2, V3: 3, V4: 4 })
  })

  it('isV3Like is true only for V3', () => {
    expect(isV3Like(VERSION.V3)).toBe(true)
    expect(isV3Like(VERSION.V2)).toBe(false)
    expect(isV3Like(1)).toBe(false)
    // 4 was V3 before the renumbering; it is V4 now, and V4 is not V3-like.
    expect(isV3Like(4)).toBe(false)
    expect(isV3Like(VERSION.V4)).toBe(false)
    expect(isV3Like(undefined)).toBe(false)
    expect(isV3Like(null)).toBe(false)
  })

  it('isV4 is true only for V4', () => {
    expect(isV4(VERSION.V4)).toBe(true)
    expect(isV4(4)).toBe(true)
    for (const version of [VERSION.V2, VERSION.V3, 1, 5, undefined, null]) expect(isV4(version)).toBe(false)
  })

  it('labels versions', () => {
    expect(versionLabel(VERSION.V2)).toBe('V2')
    expect(versionLabel(VERSION.V3)).toBe('V3')
    expect(versionLabel(VERSION.V4)).toBe('V4')
    expect(versionLabel(1)).toBe('V1')
    expect(versionLabel(undefined)).toBe('V2')
  })

  it('writes canonical slugs', () => {
    expect(versionToSlug(VERSION.V2)).toBe('v2')
    expect(versionToSlug(VERSION.V3)).toBe('v3')
    expect(versionToSlug(VERSION.V4)).toBe('v4')
    expect(versionToSlug(undefined)).toBe('v2')
  })

  it('round-trips slugs', () => {
    for (const version of [VERSION.V2, VERSION.V3, VERSION.V4]) {
      expect(slugToVersion(versionToSlug(version))).toBe(version)
    }
  })

  it('keeps the pre-renumbering slug working as an alias of V3', () => {
    expect(slugToVersion('v3-official')).toBe(VERSION.V3)
  })

  it('reads 4 as V4 — no longer the V3 alias it was before V4 existed', () => {
    // useVersion turns a V4 selection into V3 on chains without V4, which is what
    // keeps a very old `?v=4` V3 link working (see useVersion.test.tsx).
    expect(slugToVersion('4')).toBe(VERSION.V4)
    expect(slugToVersion('v4')).toBe(VERSION.V4)
  })

  it('accepts raw numbers for current versions', () => {
    expect(slugToVersion('2')).toBe(VERSION.V2)
    expect(slugToVersion('3')).toBe(VERSION.V3)
    expect(slugToVersion('4')).toBe(VERSION.V4)
  })

  it('returns undefined for anything else, so the caller falls back to the toggle', () => {
    for (const slug of ['v3-pilot', 'v5', 'v1', '1', '5', '', 'V3', 'V4', null, undefined]) {
      expect(slugToVersion(slug)).toBeUndefined()
    }
  })
})
