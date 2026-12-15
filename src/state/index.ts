import { configureStore, getDefaultMiddleware } from '@reduxjs/toolkit'
import { save } from 'redux-localstorage-simple'

import application from './application/reducer'
import { updateVersion } from './global/actions'
import user from './user/reducer'
import transactions from './transactions/reducer'
import swap from './swap/reducer'
import mint from './mint/reducer'
import lists from './lists/reducer'
import burn from './burn/reducer'
import multicall from './multicall/reducer'
import { chainSlice } from './chainSlice'
import { versionSlice } from './versionSlice'
import { loadPersistedState } from './persistedState'

const PERSISTED_KEYS: string[] = ['user', 'transactions', 'lists', chainSlice.name, versionSlice.name]

const store = configureStore({
  reducer: {
    application,
    user,
    transactions,
    swap,
    mint,
    burn,
    multicall,
    lists,
    [chainSlice.name]: chainSlice.reducer,
    [versionSlice.name]: versionSlice.reducer,
  },
  middleware: [...getDefaultMiddleware({ thunk: false }), save({ states: PERSISTED_KEYS })],
  preloadedState: loadPersistedState(PERSISTED_KEYS),
})

store.dispatch(updateVersion())

export default store

export type AppState = ReturnType<typeof store.getState>
export type AppDispatch = typeof store.dispatch
