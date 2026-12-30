'use strict'

import * as Common from '@common/common.js'
import { debounce, has } from 'turtledash'
import sbp from '@sbp/sbp'
import '@chelonia/lib'
import './model/sw-database.ts'
import type { SPMessage } from '@chelonia/lib/SPMessage'
import { NOTIFICATION_TYPE, PUBSUB_ERROR, PUBSUB_RECONNECTION_FAILED, PUBSUB_RECONNECTION_SCHEDULED, PUBSUB_RECONNECTION_SUCCEEDED, PUBSUB_STATE_CHANGED, PUBSUB_SUBSCRIPTION_FAILED, REQUEST_TYPE } from '@chelonia/lib/pubsub'
import { CONTRACTS_MODIFIED } from '@chelonia/lib/events'
import { groupContractsByType, syncContractsInOrder } from './controller/actions/utils.ts'
import { isContractDeletedError } from './controller/actions/namespaceCacheList.ts'
import { PUBSUB_INSTANCE } from './controller/instance-keys.js'
import type { ConnectionMonitor } from './controller/serviceworkers/connectionMonitor.ts'
import { createConnectionMonitor, createMissingContractsCheck, createPubsubHandlers } from './controller/serviceworkers/connectionMonitor.ts'
import type { ReconnectionPolicy } from './controller/serviceworkers/reconnectionPolicy.ts'
import { createReconnectionPolicy } from './controller/serviceworkers/reconnectionPolicy.ts'
import manifests from './model/contracts/manifests.json'
import { SETTING_CHELONIA_STATE, SETTING_CURRENT_USER } from './model/database.ts'
import { JOURNAL_REDACTIONS } from './model/journal/redactions.ts'
import { clearStaleJournals } from './model/journal/migration.ts'
import { PUBSUB_MAX_RECONNECTION_DELAY } from './utils/constants.ts'
import { callWithTimeout } from './utils/timers.ts'
import { CHATROOM_USER_STOP_TYPING, CHATROOM_USER_TYPING, CHELONIA_STATE_MODIFIED, CONNECTION_STATUS_CHANGED, LOGGING_OUT, LOGIN_COMPLETE, LOGOUT, SERIOUS_ERROR } from './utils/events.js'

// This module runs in both a browser window and the service worker, so `self` is
// a `Window` in one context and a `ServiceWorkerGlobalScope` in the other.
// Declaring it as `any` here is to satisfy the type checker.
declare const self: any

const diffContractVersion = (va?: Record<string, unknown>, vb?: Record<string, unknown>): boolean => {
  // If the types don't match, a different release has been made
  if (typeof va !== typeof vb) return true
  // Sort contracts by name
  const ea = Object.entries(va || {}).sort(([a], [b]) => a > b ? 1 : a === b ? 0 : -1)
  const eb = Object.entries(vb || {}).sort(([a], [b]) => a > b ? 1 : a === b ? 0 : -1)
  // If different number of contracts, contract version object is different
  if (ea.length !== eb.length) return true
  for (let i = 0; i < ea.length; i++) {
    // If either the name or the version don't match, contract version is different
    if (ea[i][0] !== eb[i][0] || ea[i][1] !== eb[i][1]) return true
  }
  return false
}

// `confirmed` tells whether the server confirmed the deletion (a deletion
// notification or a 410). Otherwise (a 404), the contract may still exist, so
// `_ondeleted` handlers should avoid changes that other devices would pick up.
const handleDeletedContract = async (contractID: string, { confirmed }: { confirmed: boolean }) => {
  const { cheloniaState, contractState } = sbp('chelonia/contract/fullState', contractID)
  if (!cheloniaState) return

  await sbp('chelonia/contract/remove', contractID, { permanent: true })

  const type = cheloniaState.type?.replace(/^gi\.contracts\//, 'gi.actions/')
  const handler = type && sbp('sbp/selectors/fn', `${type}/_ondeleted`)

  const currentIdentityState = sbp('state/vuex/getters').currentIdentityState
  // Delete redudant file deletion tokens. If a contract has been deleted, so
  // have been the files it contained, and therefore we no longer need to
  // hold on to their file deletion tokens.
  if (currentIdentityState.fileDeleteTokens) {
    const manifestCids = Object.entries(currentIdentityState.fileDeleteTokens).filter(([, { billableContractID }]: [string, any]) => {
      return billableContractID === contractID
    }).map(([cid]) => cid)
    await sbp('gi.actions/identity/removeFiles', {
      manifestCids,
      option: {
        shouldDeleteToken: true
      }
    }).catch(e => {
      console.error('[handleDeletedContract] Error deleting saved tokens for deleted contract', contractID, e)
    })
  }

  // Note: when multiple contracts are deleted, the order in which the `handler`
  // is called isn't guaranteed. The `_ondeleted` handlers should be written in
  // such a way that the order in which they're called is of no consequence.
  // For example, a group might use `_ondeleted` to remove it from its associated
  // identity contract, since this is safe. If the identity contract is also being
  // removed, this is at worst redudant, but still safe, since removal of the
  // identity contract also deletes the same information.
  if (typeof handler === 'function') {
    await handler(contractID, contractState, { confirmed }).catch(e => {
      console.error('[handleDeletedContract] Error handling deletion of contract', contractID, e)
    })
  } else {
    console.warn('[handleDeletedContract] Received contract deletion notification for contract without a declared deletion handler', contractID, cheloniaState.type)
  }
}

let logoutInProgress = false
const saveChelonia = () => sbp('okTurtles.eventQueue/queueEvent', SETTING_CHELONIA_STATE, () => {
  if (logoutInProgress) return
  return sbp('gi.db/settings/save', SETTING_CHELONIA_STATE, sbp('chelonia/rootState'))
})
const saveCheloniaDebounced = debounce(saveChelonia, 200)

// Foreign identity contracts are never slot-owned: the identity KV slots'
// `match` predicate (`onOwnIdentity`) is false for any identity contract that
// isn't the logged-in user's own, so the slot layer never sends a filter
// frame for them. Without an explicit empty filter the pubsub server defaults
// to "receive all keys" (see @chelonia/lib docs/api.md), which means every
// client receives the KV frames (unreadMessages / preferences / notifications
// writes) for every other member's identity contract it has synced. The frames
// are dropped client-side (no attached slot), but the bandwidth and server
// fan-out cost scales with group size × chat activity. The own identity is
// excluded because `rootState.loggedIn` is populated by `chelonia/reset`
// during `gi.actions/identity/login` before the identity contract sync emits
// `CONTRACTS_MODIFIED`, so the slot layer owns it.
const filterOutForeignIdentityKv = (contractIDs: string[]) => {
  const rootState = sbp('chelonia/rootState')
  const ownIdentity = rootState.loggedIn?.identityContractID
  contractIDs.forEach((cID) => {
    if (rootState.contracts?.[cID]?.type === 'gi.contracts/identity' && cID !== ownIdentity) {
      sbp('chelonia/kv/setFilter', cID, [])
    }
  })
}

// The health of the pubsub connection, which tabs use to show the connection
// banner (`sw/connection/status` and `CONNECTION_STATUS_CHANGED`). It also
// requests again the subscriptions the pubsub client lost.
export const connectionMonitor: ConnectionMonitor = createConnectionMonitor({
  getLibStatus: () => sbp('chelonia/pubsub/status'),
  heal: () => sbp('chelonia/pubsub/update'),
  emit: (status) => sbp('okTurtles.events/emit', CONNECTION_STATUS_CHANGED, status),
  // A contract the server refuses to subscribe to may have been deleted: one
  // the server confirms was deleted (a 410) is removed, as when the server
  // notifies the deletion
  checkMissing: createMissingContractsCheck({
    latestHEADInfo: (id) => sbp('chelonia/out/latestHEADInfo', id),
    isDeleted: isContractDeletedError,
    onDeleted: handleDeletedContract,
    // Once logged out, nothing is wanted: this only covers the logout until
    // `chelonia/reset` ends
    isLoggingOut: () => logoutInProgress || !sbp('chelonia/rootState').loggedIn
  })
})

// When the pubsub client keeps retrying and when a new cycle starts: it's
// paused while no page is open, and restarted by a page that opens
// (`sw-primary.ts`, on `ready`), a tab that becomes visible and the
// connection banner's "Retry now" button (`sw/connection/restart`). A page
// that opens and "Retry now" also replace an open connection whose
// subscriptions the server keeps refusing.
export const reconnectionPolicy: ReconnectionPolicy = createReconnectionPolicy({
  getClient: () => sbp('okTurtles.data/get', PUBSUB_INSTANCE),
  // Only the connection: once the new socket opens, Chelonia subscribes it
  // and syncs each contract as its subscription succeeds. A full sync while
  // the server is unreachable would only log one error per contract.
  reconnect: () => connectPubsub(),
  resetHealBackoff: () => connectionMonitor.resetHealBackoff(),
  getStatus: () => connectionMonitor.getStatus(),
  // Only service workers have window clients; in a browsing context, Chelonia
  // always has a page
  countPages: typeof self === 'object' && typeof self.clients?.matchAll === 'function'
    ? () => self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => list.length)
    : undefined,
  isOffline: () => typeof navigator === 'object' && navigator.onLine === false
})

// Event listeners set up by `initialize`. Registered only once, even if
// `initialize` is retried after failing.
let listenersRegistered = false
const registerListeners = () => {
  if (listenersRegistered) return
  listenersRegistered = true

  sbp('okTurtles.events/on', LOGIN_COMPLETE, () => {
    const state = sbp('chelonia/rootState')
    if (!state.loggedIn) {
      console.warn('Received LOGIN_COMPLETE event but state.loggedIn is not an object')
      return
    }

    sbp('gi.actions/identity/kv/load').catch(e => {
      console.error("Error from 'gi.actions/identity/kv/load' during login:", e)
    })

    saveChelonia().catch(e => {
      console.error('LOGIN_COMPLETE handler: Error saving Chelonia state', e)
    })
  })

  sbp('okTurtles.events/on', CHELONIA_STATE_MODIFIED, () => {
    saveChelonia().catch(e => {
      console.error('CHELONIA_STATE_MODIFIED handler: Error saving Chelonia state', e)
    })
  })

  // The first argument lists the contracts Chelonia processes events for, i.e.,
  // those the pubsub client should be subscribed to (there's no other way to read it)
  sbp('okTurtles.events/on', CONTRACTS_MODIFIED, (subscribedIDs, { added }) => {
    connectionMonitor.setWanted(subscribedIDs)
    if (added.length) filterOutForeignIdentityKv(added) // see `filterOutForeignIdentityKv`
  })
  sbp('okTurtles.events/on', PUBSUB_STATE_CHANGED, () => connectionMonitor.update())
  // Every time the socket opens. The translations are still missing if this
  // started without a network.
  sbp('okTurtles.events/on', PUBSUB_RECONNECTION_SUCCEEDED, () => loadTranslations())
  sbp('okTurtles.events/on', PUBSUB_SUBSCRIPTION_FAILED, () => connectionMonitor.update())
  // Pauses reconnecting while no page is open, once an attempt failed (the
  // event's `nth` tells a failed attempt from a lost connection)
  sbp('okTurtles.events/on', PUBSUB_RECONNECTION_SCHEDULED, (client, detail) => reconnectionPolicy.onReconnectionScheduled(client, detail))
  // The client gave up after `maxRetries` attempts, which `Infinity` makes
  // unreachable. It's then left closed rather than re-created right away,
  // which would restart the back-off from its shortest delays: the next page
  // opened, tab shown or "Retry now" click re-creates it
  // (`reconnectionPolicy`).
  sbp('okTurtles.events/on', PUBSUB_RECONNECTION_FAILED, (client) => {
    if (client !== sbp('okTurtles.data/get', PUBSUB_INSTANCE)) return
    console.warn('[connection] the pubsub client stopped reconnecting; waiting for a page to restart the reconnection cycle')
  })
  // Before `connectAndSync` creates the pubsub client, so that a restarted
  // service worker tells the open tabs that it has no connection yet
  // (`closed` without `since`, which they show as a connection being made)
  connectionMonitor.start()

  sbp('okTurtles.events/on', LOGGING_OUT, () => {
    logoutInProgress = true
  })

  sbp('okTurtles.events/on', LOGOUT, () => {
    // TODO: [SW] This is to be done by the SW
    saveCheloniaDebounced.clear()
    Promise.all([
      sbp('chelonia/reset'),
      sbp('gi.db/settings/delete', SETTING_CHELONIA_STATE)
    ]).catch(e => {
      console.error('Logout event: error deleting Chelonia state:', e)
    }).finally(() => {
      logoutInProgress = false
    })
  })
}

// This function is tasked with most common tasks related to setting up Chelonia
// for Group Income. If Chelonia is running in a service worker, the service
// worker should call this function. On the other hand, if Chelonia is running
// in the browsing context, the browsing context is the one that should call this
// function.
// It runs once; connecting to the server is done separately by
// `connectAndSync`, which is re-run after pubsub errors.
const initialize = async (): Promise<void> => {
  // Load Chelonia state (this needs to be done in the SW when Chelonia is
  // running there)
  // We only load Chelonia state when SETTING_CURRENT_USER is set because,
  // currently, Chelonia only has meaningful persistent state when there's
  // an active session. If there's no logged in user, it means that there's
  // no state to restore.
  // Note that `gi.app/identity/login` and `gi.actions/identity/login` also
  // load Chelonia state. The difference between this and that case is that
  // the code immediately below loads Chelonia state when there already is
  // an active sessin (e.g., when refreshing the page). On the other hand, the
  // login functions _replace_ the Chelonia state with a saved state when a
  // fresh session is started. For example, when logging back in on a device.
  // In short:
  //   - Active session on this device: load state from CHELONIA_STATE directly.
  //   - Completely fresh session (no saved state): fresh state (not loaded from
  //     anywhere).
  //   - Fresh session with saved state: /login logic, CHELONIA_STATE is
  //     decrypyted from the saved state and loaded. This is also saved in
  //     CHELONIA_STATE so that refreshing the page works.
  // Difference between Chelonia state (chelonia/rootState) and Vuex state
  // (state/vuex/state):
  //   1. Chelonia state is authoritative for Chelonia
  //   2. Vuex state is authoritative for Vue
  //   3. There is a single Chelonia state, but there could be many different
  //      instances of Vuex state. (E.g., with a SW, Chelonia is running in a
  //      SW and has a single state there, but each tab has a different Vuex
  //      state)
  //   4. A copy of (parts of) Chelonia state is kept in Vuex state so that
  //      the application can react to contract state changes. However, these
  //      copies are to be considered a cache and are not authoritative.
  //   5. Vuex state is _not_ copied to Chelonia state (i.e., the copying is
  //      in a single direction: Chelonia -> Vuex)
  registerListeners()
  await sbp('okTurtles.eventQueue/queueEvent', SETTING_CHELONIA_STATE, () => sbp('gi.db/settings/load', SETTING_CHELONIA_STATE).then(async (cheloniaState) => {
    if (!cheloniaState) return
    const identityContractID = await sbp('gi.db/settings/load', SETTING_CURRENT_USER)
    if (!identityContractID) return
    await sbp('chelonia/reset', cheloniaState)
    // Before connecting, so that the first SUB to the identity contract already
    // proves who the user is. See `gi.actions/identity/login`.
    sbp('chelonia/pubsub/setIdentity', identityContractID)
    // [SW] If there's an active session, we need to start capture now
    if (typeof WorkerGlobalScope === 'function') {
      await sbp('swLogs/startCapture', identityContractID)
    }
  }))

  // Used in 'chelonia/configure' hooks to emit an error notification.
  const errorNotification = (activity: string, error: Error, message: SPMessage, msgMeta?: Record<string, unknown>) => {
    sbp('gi.notifications/emit', 'CHELONIA_ERROR', { createdDate: new Date().toISOString(), activity, error, message, msgMeta })
    // Since a runtime error just occured, we likely want to persist app logs to local storage now.
    sbp('appLogs/save').catch(e => {
      console.error('Error saving logs during error notification', e)
    })
  }

  // When running in a SW, this call here needs to be moved to be made from the
  // SW itself
  await sbp('chelonia/configure', {
    connectionURL: sbp('okTurtles.data/get', 'API_URL'),
    // The pubsub client retries forever (while a page is open, see
    // `reconnectionPolicy`), backed off up to 10 minutes. Merged key by key
    // with Chelonia's defaults, so `reconnectOnTimeout` is kept. `maxRetries`
    // is Chelonia's default too, set here so as not to depend on it.
    connectionOptions: {
      maxRetries: Infinity,
      maxReconnectionDelay: PUBSUB_MAX_RECONNECTION_DELAY
    },
    // Because Chelonia state is kept separately from Vuex state, there is
    // no need to override stateSelector. However, `reactiveSet` and `reactiveDel`
    // are still needed to persist Chelonia state (this separation means that
    // Chelonia state and Vuex state need to be persisted separately).
    // // stateSelector: 'state/vuex/state',
    reactiveSet: (o: Record<string, unknown>, k: string, v: unknown) => {
      if (o[k] !== v) {
        o[k] = v
        saveCheloniaDebounced()
      }
    },
    reactiveDel: (o: Record<string, unknown>, k: string) => {
      if (has(o, k)) {
        delete o[k]
        saveCheloniaDebounced()
      }
    },
    contracts: {
      ...manifests,
      defaults: {
        modules: { '@common/common.js': Common },
        allowedSelectors: [
          'namespace/lookup', 'namespace/lookupCached',
          // TODO: [SW] the `state/` selectors should _not_ be used from contracts
          // since they refer to Vuex (i.e., tab / window) state and not to
          // Chelonia state.
          'state/vuex/state', 'state/vuex/settings', 'state/vuex/commit', 'state/vuex/getters',
          'chelonia/rootState', 'chelonia/contract/state', 'chelonia/contract/sync', 'chelonia/contract/isSyncing', 'chelonia/contract/remove', 'chelonia/contract/retain', 'chelonia/contract/release', 'controller/router',
          'chelonia/contract/suitableSigningKey', 'chelonia/contract/currentKeyIdByName',
          'chelonia/contract/foreignKeysByContractID',
          'chelonia/contract/setPendingKeyRevocation',
          'chelonia/storeSecretKeys', 'chelonia/crypto/keyId',
          'chelonia/queueInvocation', 'chelonia/contract/wait',
          'chelonia/out/deleteContract',
          'chelonia/contract/waitingForKeyShareTo',
          'chelonia/contract/successfulKeySharesByContractID',
          'gi.actions/group/removeOurselves', 'gi.actions/group/groupProfileUpdate', 'gi.actions/group/displayMincomeChangedPrompt', 'gi.actions/group/addChatRoom',
          'gi.actions/group/join', 'gi.actions/group/joinChatRoom',
          'gi.actions/identity/addJoinDirectMessageKey', 'gi.actions/identity/leaveGroup',
          'gi.actions/chatroom/delete',
          'gi.notifications/emit',
          'gi.actions/out/rotateKeys', 'gi.actions/group/shareNewKeys', 'gi.actions/chatroom/shareNewKeys', 'gi.actions/identity/shareNewPEK',
          'chelonia/out/keyDel',
          'chelonia/contract/disconnect',
          'gi.actions/identity/removeFiles',
          'gi.actions/chatroom/join', 'gi.actions/chatroom/leave',
          'chelonia/contract/hasKeysToPerformOperation',
          'gi.actions/identity/kv/initChatRoomUnreadMessages', 'gi.actions/identity/kv/deleteChatRoomUnreadMessages',
          'gi.actions/identity/kv/setChatRoomReadUntil',
          'gi.actions/identity/kv/addChatRoomUnreadMessage', 'gi.actions/identity/kv/removeChatRoomUnreadMessage',
          'gi.actions/group/findAndRequestMissingGroupKeys',
          'gi.actions/chatroom/findAndRequestMissingChatroomKeys',
          'gi.actions/chatroom/accept'
        ],
        allowedDomains: ['okTurtles.data', 'okTurtles.events', 'okTurtles.eventQueue', 'gi.db', 'gi.contracts'],
        preferSlim: true,
        exposedGlobals: {
          Intl: self.Intl,
          Set,
          // note: needs to be written this way and not simply "Notification"
          // because that breaks on mobile where Notification is undefined
          Notification: self.Notification
        }
      }
    },
    hooks: {
      syncContractError: (e, contractID) => {
        if (!e) return
        if (e.name === 'ChelErrorResourceGone') {
          console.info('[syncContractError] Contract ID ' + contractID + ' has been deleted')
          handleDeletedContract(contractID, { confirmed: isContractDeletedError(e) }).catch(e => {
            console.error('[syncContractError] Error handling contract deletion', e)
          })
        }
        if (['ChelErrorUnrecoverable', 'ChelErrorForkedChain'].includes(e.name)) {
          sbp('okTurtles.events/emit', SERIOUS_ERROR, e, { contractID })
        }
      },
      handleEventError: (e: Error, message: SPMessage) => {
        if (['ChelErrorUnrecoverable', 'ChelErrorForkedChain'].includes(e?.name)) {
          const contractID = message.contractID()
          sbp('okTurtles.events/emit', SERIOUS_ERROR, e, { contractID, message })
        }
        if (sbp('okTurtles.data/get', 'sideEffectError') !== message.hash()) {
          // Avoid duplicate notifications for the same message.
          errorNotification('handleEvent', e, message)
        }
      },
      processError: (e: Error, message: SPMessage, msgMeta: { signingKeyId: string, signingContractID: string, innerSigningKeyId: string, innerSigningContractID: string, index?: number }) => {
        if (e.name === 'GIErrorIgnoreAndBan') {
          sbp('okTurtles.eventQueue/queueEvent', message.contractID(), [
            'gi.actions/group/autobanUser', message, e, msgMeta
          ])
        }
        // For now, we ignore all missing keys errors
        if (e.name === 'ChelErrorDecryptionKeyNotFound') {
          return
        }
        // We also ignore errors related to outgoing messages
        if (message.direction() === 'outgoing') {
          console.warn('Ignoring error on outgoing message', message, e)
          return
        }
        errorNotification('process', e, message, msgMeta)
      },
      sideEffectError: (e: Error, message: SPMessage) => {
        const contractID = message.contractID()
        sbp('okTurtles.events/emit', SERIOUS_ERROR, e, { contractID, message })
        sbp('okTurtles.data/set', 'sideEffectError', message.hash())
        errorNotification('sideEffect', e, message)
      }
    },
    journal: {
      enabled: true,
      snapshotInterval: 75,
      redactions: JOURNAL_REDACTIONS
    }
  })

  // The state restored above may have been saved by an older app version, with
  // journals recorded under older redaction rules (an SW restart after an
  // update). Logins run the same check in `gi.actions/identity/login`.
  clearStaleJournals()

  sbp('chelonia.persistentActions/configure', {
    databaseKey: '_private_persistent_actions'
  })
  await sbp('chelonia.persistentActions/load')
}

// Creates the pubsub client (replacing the current one, if any). Unlike
// `initialize`, this is re-run after pubsub errors, and when a page restarts
// the reconnection cycle (`reconnectionPolicy`).
const connectPubsub = () => {
  // must create the connection before we call login
  sbp('okTurtles.data/set', PUBSUB_INSTANCE, sbp('chelonia/connect', {
    messageHandlers: {
      [NOTIFICATION_TYPE.VERSION_INFO] (msg) {
        const ourVersion = process.env.APP_VERSION
        // TODO REMOVEME: Transitional legacy version info support
        // The GI_VERSION field has been renamed, but kept here in the
        // check for backwards-compatibility.
        // This fallback (` || msg.data.GI_VERSION`) should be removed in a future release
        const theirVersion = msg.data.appVersion || msg.data.GI_VERSION

        const ourContractsVersion = process.env.CONTRACTS_VERSION
        // TODO REMOVEME: Transitional legacy version info support
        // The GI_VERSION field has been renamed, but kept here in the
        // check for backwards-compatibility.
        // This fallback (` || msg.data.CONTRACTS_VERSION`) should be removed in a future release
        const theirContractsVersion = msg.data.contractsVersion || msg.data.CONTRACTS_VERSION

        const isContractVersionDiff = diffContractVersion(ourContractsVersion, theirContractsVersion)
        const isAppVersionDiff = ourVersion !== theirVersion
        // We only compare appVersion in development mode so that the page auto-refreshes if `grunt dev` is re-run
        // This check cannot be done in production mode as it would lead to an infinite page refresh bug
        // when using `grunt deploy` with `grunt serve`
        console.info('VERSION_INFO received:', {
          ourVersion,
          theirVersion,
          ourContractsVersion,
          theirContractsVersion
        })
        if (isContractVersionDiff || isAppVersionDiff) {
          // TODO REMOVEME: Transitional legacy version info support
          // The GI_VERSION field has been renamed, but kept here in the
          // check for backwards-compatibility.
          // This fallback (`{ ...msg.data, GI_VERSION, CONTRACTS_VERSION }`) should be removed in a future release and replaced with just `msg.data`
          sbp('okTurtles.events/emit', NOTIFICATION_TYPE.VERSION_INFO, {
            ...msg.data,
            GI_VERSION: theirVersion,
            CONTRACTS_VERSION: theirContractsVersion
          })
        }
      },
      [REQUEST_TYPE.PUSH_ACTION] (msg) {
        sbp('okTurtles.events/emit', REQUEST_TYPE.PUSH_ACTION, { data: msg.data })
      },
      [NOTIFICATION_TYPE.PUB] (msg) {
        const { contractID, innerSigningContractID, data } = msg

        switch (data[0]) {
          case 'gi.contracts/chatroom/user-typing-event': {
            sbp('okTurtles.events/emit', CHATROOM_USER_TYPING, { contractID, innerSigningContractID })
            break
          }
          case 'gi.contracts/chatroom/user-stop-typing-event': {
            sbp('okTurtles.events/emit', CHATROOM_USER_STOP_TYPING, { contractID, innerSigningContractID })
            break
          }
          default: {
            console.log(`[pubsub] Received data from channel ${contractID}:`, data)
          }
        }
      },
      [NOTIFICATION_TYPE.KV] () {
        // KV pubsub frames are handled by the `@chelonia/lib` slot dispatcher
        // (`chelonia/kv/_handleRemote`), which mirrors values and fires
        // `CHELONIA_KV_UPDATED`. No GI-side translation is required.
      },
      [NOTIFICATION_TYPE.DELETION] (contractID) {
        console.info('[messageHandler] Contract ID ' + contractID + ' has been deleted')
        handleDeletedContract(contractID, { confirmed: true }).catch(e => {
          console.error('[messageHandler] Error handling contract deletion', e)
        })
      }
    },
    handlers: createPubsubHandlers({
      monitor: connectionMonitor,
      emitEvent: (name) => sbp('okTurtles.events/emit', name)
    })
  }))
  // The connection status depends on the client, which was just replaced
  connectionMonitor.update()
  // `chelonia/connect` replaces the socket, but Chelonia still considers the
  // contracts it has synced to be subscribed, so syncing them won't subscribe
  // the new socket. Subscribe it explicitly (a no-op on the first connection).
  // The new socket keeps the KV filters of Chelonia's KV slots but not the
  // ones set by `filterOutForeignIdentityKv`, so set those first: subscription
  // requests carry them.
  filterOutForeignIdentityKv(Object.keys(sbp('chelonia/rootState').contracts || {}))
  sbp('chelonia/pubsub/update')
}

// Syncs the logged-in user's contracts
const syncLoggedInContracts = () => {
  // this should be done here and not in LOGIN_COMPLETE because:
  // If the SW awakens but it's not a navigation event, you'll skip the code syncing all
  // contracts, which will remove all contracts from the push subscription. So, the second
  // time the SW wakes up it'll have no contracts
  sbp('gi.db/settings/load', SETTING_CURRENT_USER).then(async (identityContractID) => {
    // This loads CHELONIA_STATE when _not_ running as a service worker
    const cheloniaState = await sbp('chelonia/rootState')
    if (!cheloniaState || !identityContractID) return
    if (cheloniaState.loggedIn?.identityContractID !== identityContractID) return
    // it is important we first login before syncing any contracts here since that will load the
    // state and the contract sideEffects will sometimes need that state, e.g. loggedIn.identityContractID
    await sbp('chelonia/contract/sync', identityContractID).then(async () => {
      const contractIDs = groupContractsByType(cheloniaState.contracts)
      await syncContractsInOrder(contractIDs)
    }).catch(e => {
      console.error('[setupChelonia] Error syncing identity contract and groups', e)
    })
  }).catch(e => {
    console.error('[setupChelonia] Error loading the current user to sync their contracts', e)
  })
}

// Connects to the server and syncs the logged-in user's contracts. Unlike
// `initialize`, this is re-run after pubsub errors.
const connectAndSync = () => {
  connectPubsub()
  syncLoggedInContracts()
}

// Notifications are put into words where Chelonia runs, so the service worker
// needs the user's language too, and a push can wake it up with no page open.
// Waited for before connecting, which brings the events that make
// notifications, but not for long, since the app has to work offline too:
// English is better than nothing. It does nothing once they have loaded. In a
// queue, because periodic notifications wait for all of them.
const TRANSLATIONS_TIMEOUT = 3e3
const loadTranslations = () => sbp('okTurtles.eventQueue/queueEvent', 'translations/init', () => callWithTimeout(
  () => sbp('translations/init', navigator.language),
  TRANSLATIONS_TIMEOUT,
  'Timed out loading translations'
).catch((e) => {
  console.warn('[setupChelonia] Going on without translations', e)
}))

// This implements a 'singleton promise' or 'lazy intialization' of setupChelonia.
// The idea is that `setupChelonia` be called only once, regardless of how many
// actual invocations actually happen (unless the last invocation resolved
// and rejected)
// Since a page opening calls it too (the `ready` message), it can't be what
// restarts a connection that is down: the service worker does that once it
// resolves, through `reconnectionPolicy.restart('page-opened')`.
export default ((() => {
  let initPromise
  let promise
  const ensureInitialized = () => {
    if (!initPromise) {
      initPromise = initialize().catch((e) => {
        initPromise = undefined // Retry on the next call
        throw e
      })
    }
    return initPromise
  }
  const singletonFn = () => {
    if (!promise) {
      // Restoring the session doesn't wait for the network: tabs may be using it
      promise = Promise.all([loadTranslations(), ensureInitialized()]).then(connectAndSync).catch((e) => {
        console.error('[setupChelonia] Error during chelonia setup', e)
        promise = undefined // Reset on error
        throw e // Re-throw the error
      })
    }
    return promise
  }

  // Listen for `PUBSUB_ERROR` events. These cause the WS to be destroyed
  // When this happens, if `setupChelonia` has been called, we will reset
  // `promise` and then call `singletonFn` after a short delay. Initialization
  // (loading the saved state, configuring Chelonia and registering event
  // listeners) isn't repeated; only connecting and syncing are.
  // A client paused while no page is open, or one that gave up retrying,
  // doesn't emit `PUBSUB_ERROR`: the next page opened or other restart signal
  // re-creates it (see `reconnectionPolicy`), without a full sync.
  sbp('okTurtles.events/on', PUBSUB_ERROR, () => {
    if (!promise) return
    promise = undefined
    setTimeout(() => singletonFn().catch((e) => {
      console.error('[PUBSUB_ERROR handler] Error setting up Chelonia', e)
    }), 100)
  })

  return singletonFn
})() as () => Promise<void>)
