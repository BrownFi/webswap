import { load } from 'redux-localstorage-simple'

import { migrateVersionState, versionSlice } from './versionSlice'

/**
 * Load the persisted slices from localStorage, then renumber a `version`
 * selection saved before the version renumbering (see migrateVersionState).
 * Nothing stored for the slice → it is left out, so its own initial state applies.
 */
export function loadPersistedState(states: string[]): Record<string, unknown> {
  const persisted = load({ states }) as Record<string, unknown>
  if (persisted[versionSlice.name] === undefined) return persisted
  return { ...persisted, [versionSlice.name]: migrateVersionState(persisted[versionSlice.name]) }
}
