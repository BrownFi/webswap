import { afterEach, describe, expect, it } from 'vitest'
import { configureStore } from '@reduxjs/toolkit'
import { save } from 'redux-localstorage-simple'
import { VERSION } from 'lib/sdk/constants/addresses'

import { VERSION_STATE_SCHEMA, migrateVersionState, switchVersion, versionSlice, type VersionState } from './versionSlice'
import { loadPersistedState } from './persistedState'

const current = (version: number): VersionState => ({ version, schema: VERSION_STATE_SCHEMA })

describe('migrateVersionState', () => {
  it('renumbers a legacy selection (no schema field)', () => {
    // Before the renumbering: 2 = V2, 3 = V3 Pilot, 4 = V3.
    expect(migrateVersionState({ version: 4 })).toEqual(current(VERSION.V3))
    expect(migrateVersionState({ version: 3 })).toEqual(current(VERSION.V3))
    expect(migrateVersionState({ version: 2 })).toEqual(current(VERSION.V2))
    expect(migrateVersionState({ version: 1 })).toEqual(current(1))
  })

  it('pins the stored numbers, so a renamed constant cannot hide a regression', () => {
    expect(migrateVersionState({ version: 4 })).toEqual({ version: 3, schema: 2 })
    expect(migrateVersionState({ version: 2 })).toEqual({ version: 2, schema: 2 })
  })

  it('falls back to V3 for anything unknown (V2 is archived)', () => {
    for (const version of [0, 5, 99, -1, 2.5, NaN, '4', '3', null, undefined, {}]) {
      expect(migrateVersionState({ version })).toEqual(current(VERSION.V3))
    }
    for (const persisted of [undefined, null, 4, 'v3', []]) {
      expect(migrateVersionState(persisted)).toEqual(current(VERSION.V3))
    }
  })

  it('does not rewrite a stored V2 selection: useVersion resolves it per chain', () => {
    expect(migrateVersionState({ version: 2 })).toEqual(current(VERSION.V2))
    const stored = current(VERSION.V2)
    expect(migrateVersionState(stored)).toBe(stored)
  })

  it('leaves state on the current schema alone', () => {
    // 4 under the current schema is NOT the legacy V3 — it must survive as 4.
    for (const version of [1, 2, 3, 4]) {
      const state = current(version)
      expect(migrateVersionState(state)).toBe(state)
    }
  })

  it('keeps a V4 selection stored under the current schema as V4', () => {
    // The same number without the schema field is a legacy V3 selection.
    expect(migrateVersionState({ version: 4, schema: 2 })).toEqual({ version: VERSION.V4, schema: 2 })
    expect(migrateVersionState({ version: 4 })).toEqual({ version: VERSION.V3, schema: 2 })
  })

  it('is idempotent', () => {
    for (const version of [1, 2, 3, 4, 7, 'x']) {
      const once = migrateVersionState({ version })
      expect(migrateVersionState(once)).toEqual(once)
      expect(migrateVersionState(JSON.parse(JSON.stringify(once)))).toEqual(once)
    }
  })

  it('repairs a current-schema state whose version is not a number', () => {
    expect(migrateVersionState({ version: 'v3', schema: VERSION_STATE_SCHEMA })).toEqual(current(VERSION.V3))
  })
})

describe('versionSlice', () => {
  it('starts on V3 with the current schema', () => {
    expect(versionSlice.reducer(undefined, { type: '@@INIT' })).toEqual(current(VERSION.V3))
  })

  it('switchVersion keeps the schema, so the selection is never re-migrated', () => {
    const next = versionSlice.reducer(current(VERSION.V2), switchVersion(VERSION.V3))
    expect(next).toEqual(current(VERSION.V3))
    expect(migrateVersionState(next)).toEqual(next)
  })
})

describe('store boot with a persisted version', () => {
  const KEY = 'redux_localstorage_simple_version'
  const STATES = [versionSlice.name]

  afterEach(() => {
    localStorage.clear()
  })

  // Same wiring as state/index.ts, reduced to the version slice.
  const bootStore = (stored?: string) => {
    localStorage.clear()
    if (stored !== undefined) localStorage.setItem(KEY, stored)
    const store = configureStore({
      reducer: { [versionSlice.name]: versionSlice.reducer },
      middleware: [save({ states: STATES })],
      preloadedState: loadPersistedState(STATES),
    })
    store.dispatch({ type: 'boot' }) // the app dispatches updateVersion() on boot
    return store
  }

  it('migrates a legacy V3 selection (4) and writes the new schema back', () => {
    const store = bootStore(JSON.stringify({ version: 4 }))
    expect(store.getState().version).toEqual({ version: 3, schema: 2 })
    expect(JSON.parse(localStorage.getItem(KEY) as string)).toEqual({ version: 3, schema: 2 })
  })

  it('migrates a legacy V3 Pilot selection (3) to V3', () => {
    const store = bootStore(JSON.stringify({ version: 3 }))
    expect(store.getState().version).toEqual({ version: 3, schema: 2 })
    expect(JSON.parse(localStorage.getItem(KEY) as string)).toEqual({ version: 3, schema: 2 })
  })

  it('does not migrate twice: a reload keeps the migrated value', () => {
    bootStore(JSON.stringify({ version: 4 }))
    const rewritten = localStorage.getItem(KEY) as string
    const store = bootStore(rewritten)
    expect(store.getState().version).toEqual({ version: 3, schema: 2 })
  })

  it('keeps a V4 selection as V4 across reloads', () => {
    const first = bootStore(JSON.stringify({ version: 2, schema: 2 }))
    first.dispatch(switchVersion(VERSION.V4))
    const store = bootStore(localStorage.getItem(KEY) as string)
    expect(store.getState().version).toEqual({ version: 4, schema: 2 })
  })

  it('boots a stored schema-2 V4 selection as V4, not as the legacy V3', () => {
    const store = bootStore(JSON.stringify({ version: 4, schema: 2 }))
    expect(store.getState().version).toEqual({ version: VERSION.V4, schema: 2 })
    expect(JSON.parse(localStorage.getItem(KEY) as string)).toEqual({ version: 4, schema: 2 })
  })

  it('uses the initial state when nothing is stored', () => {
    const store = bootStore()
    expect(store.getState().version).toEqual({ version: 3, schema: 2 })
  })

  it('leaves the other persisted slices untouched', () => {
    localStorage.setItem('redux_localstorage_simple_user', JSON.stringify({ userDeadline: 600 }))
    localStorage.setItem(KEY, JSON.stringify({ version: 4 }))
    expect(loadPersistedState(['user', versionSlice.name])).toEqual({
      user: { userDeadline: 600 },
      version: { version: 3, schema: 2 },
    })
  })
})
