import { createSlice, PayloadAction } from '@reduxjs/toolkit'
import { AppState } from 'state'
import { VERSION } from 'lib/sdk/constants/addresses'

/**
 * Numbering scheme of the persisted `version` value.
 *  - no `schema` field (legacy): 2 = V2, 3 = V3 Pilot (retired), 4 = V3.
 *  - schema 2: the number is the version users see (2 = V2, 3 = V3, 4 = V4).
 */
export const VERSION_STATE_SCHEMA = 2

export interface VersionState {
  version: number
  schema: typeof VERSION_STATE_SCHEMA
}

// V3 is the default: BrownFi V2 is archived. A V2 selection stored before the
// archive is deliberately NOT rewritten here — useVersion resolves it per chain
// (V3 where V3 is deployed, V2 only on chains that never got V3).
const initialState: VersionState = { version: VERSION.V3, schema: VERSION_STATE_SCHEMA }

/** Legacy stored number → current number. Anything not listed falls back to V3. */
const LEGACY_VERSION_MAP: Record<number, number> = {
  1: 1,
  2: VERSION.V2,
  3: VERSION.V3, // V3 Pilot is gone; its users land on V3
  4: VERSION.V3, // V3 was stored as 4 before the renumbering
}

/**
 * Bring a `version` slice loaded from localStorage up to the current schema.
 *
 * State written before the renumbering has no `schema` field and is translated
 * once. State already carrying the current schema is returned as it is, so
 * running this on every load is safe — which matters because the legacy `4`
 * (V3) must never be confused with a `4` written under the current schema.
 */
export function migrateVersionState(persisted: unknown): VersionState {
  if (typeof persisted !== 'object' || persisted === null) return initialState
  const { version, schema } = persisted as { version?: unknown; schema?: unknown }
  if (schema === VERSION_STATE_SCHEMA) {
    return typeof version === 'number' && Number.isFinite(version) ? (persisted as VersionState) : initialState
  }
  const migrated = typeof version === 'number' ? LEGACY_VERSION_MAP[version] : undefined
  return { version: migrated ?? VERSION.V3, schema: VERSION_STATE_SCHEMA }
}

export const versionSlice = createSlice({
  initialState,
  name: 'version',
  reducers: {
    switchVersion: (_state, { payload: version }: PayloadAction<number>): VersionState => {
      // Always written with the current schema, so it is never re-migrated.
      return { version, schema: VERSION_STATE_SCHEMA }
    },
  },
})

export const { switchVersion } = versionSlice.actions

export const versionSelector = ({ version }: AppState) => version
