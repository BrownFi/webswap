import { describe, expect, it } from 'vitest'

import { VERSION, isV3Like, slugToVersion, versionLabel, versionToSlug } from './addresses'

describe('protocol version numbering', () => {
  it('numbers each version as users see it', () => {
    expect(VERSION).toEqual({ V2: 2, V3: 3 })
  })

  it('isV3Like is true only for V3', () => {
    expect(isV3Like(VERSION.V3)).toBe(true)
    expect(isV3Like(VERSION.V2)).toBe(false)
    expect(isV3Like(1)).toBe(false)
    // 4 was V3 before the renumbering; it is not a V3 version any more.
    expect(isV3Like(4)).toBe(false)
    expect(isV3Like(undefined)).toBe(false)
    expect(isV3Like(null)).toBe(false)
  })

  it('labels versions', () => {
    expect(versionLabel(VERSION.V2)).toBe('V2')
    expect(versionLabel(VERSION.V3)).toBe('V3')
    expect(versionLabel(1)).toBe('V1')
    expect(versionLabel(undefined)).toBe('V2')
  })

  it('writes canonical slugs', () => {
    expect(versionToSlug(VERSION.V2)).toBe('v2')
    expect(versionToSlug(VERSION.V3)).toBe('v3')
    expect(versionToSlug(undefined)).toBe('v2')
  })

  it('round-trips slugs', () => {
    for (const version of [VERSION.V2, VERSION.V3]) {
      expect(slugToVersion(versionToSlug(version))).toBe(version)
    }
  })

  it('keeps pre-renumbering links working as aliases of V3', () => {
    expect(slugToVersion('v3-official')).toBe(VERSION.V3)
    expect(slugToVersion('4')).toBe(VERSION.V3)
  })

  it('accepts raw numbers for current versions', () => {
    expect(slugToVersion('2')).toBe(VERSION.V2)
    expect(slugToVersion('3')).toBe(VERSION.V3)
  })

  it('returns undefined for anything else, so the caller falls back to the toggle', () => {
    for (const slug of ['v3-pilot', 'v4', 'v1', '1', '5', '', 'V3', null, undefined]) {
      expect(slugToVersion(slug)).toBeUndefined()
    }
  })
})
