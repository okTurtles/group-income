'use strict'

import { CONNECTION_DEGRADED_GRACE, CONNECTION_MAX_HEAL_DELAY } from './connectionMonitor.ts'
import type { ConnectionStatus } from './connectionMonitor.ts'

// What restarts the reconnection cycle: a page opened or refreshed (its
// `ready` message), a tab becoming visible, and the connection banner's
// "Retry now" button. Used in the log lines; `page-opened` and `retry-button`
// also replace an open connection whose subscriptions are refused (limited,
// see `createReconnectionPolicy()`).
export type RestartReason = 'page-opened' | 'tab-visible' | 'retry-button'

// What `restart()` did: re-created the pubsub client (also to replace an open
// connection whose subscriptions are refused), asked for the missing
// subscriptions of a degraded connection (one degraded by pending
// subscriptions only has nothing to ask for), or neither
export type RestartResult = 'reconnecting' | 'healing' | 'nothing-to-do'

// The second argument of `PUBSUB_RECONNECTION_SCHEDULED`: the attempt's delay
// and number. `nth` is 1 for the first attempt after an open connection was
// lost and after the device came back online.
export type ReconnectionScheduledDetail = { delay?: unknown, nth?: unknown, [key: string]: unknown }

export type ReconnectionPolicy = {
  restart: (reason: RestartReason) => RestartResult,
  onReconnectionScheduled: (client: unknown, detail?: ReconnectionScheduledDetail | null | undefined) => void
}

// When the service worker's pubsub connection retries, and when it starts a
// new cycle:
//   1. While at least one page is open, the pubsub client keeps retrying,
//      backed off (up to `PUBSUB_MAX_RECONNECTION_DELAY`). With no page open,
//      it's paused (destroyed) at its first failed attempt: nobody would see
//      the connection, and push notifications don't need it. Losing an open
//      connection (e.g., a server restart) or coming back online isn't a
//      failed attempt: the connection is retried once first.
//   2. A restart signal re-creates a client that is waiting out a back-off or
//      that was destroyed (paused, or given up), so that the new cycle starts
//      with short delays instead of continuing the long ones. A tab becoming
//      visible doesn't re-create one waiting out a back-off less than
//      `CONNECTION_DEGRADED_GRACE` after the last replacement (for any
//      reason), the floor the monitor also keeps between requests for
//      missing subscriptions: otherwise each tab switch would start a new
//      cycle, with an attempt right away. A destroyed one doesn't retry on
//      its own, so it's always re-created. While the connection is open but
//      degraded, it asks for the missing subscriptions again instead
//      (pending-only degradation has nothing to ask for).
//   3. While the connection is open but subscriptions stay refused (`refused`
//      in the connection status), "Retry now" and a page that opens replace
//      it with a new one, which is subscribed to every wanted contract: a new
//      socket may reach a server process that accepts them. Not a tab
//      becoming visible, which happens on every tab switch: a replacement
//      costs a sync of each contract subscribed, a time request, KV slot
//      reloads, a push re-report, and "Trying to reconnect..." briefly in
//      tabs already showing a banner. So a page that opens replaces it once
//      per refusal, and "Retry now" at most once per
//      `CONNECTION_MAX_HEAL_DELAY` (the longest the monitor waits before
//      asking for a refused subscription again). The refusal continues while
//      a contract that wasn't subscribed at the replacement still isn't, as
//      seen by a restart while open: `refused` alone is false again for the
//      monitor's grace period after the new socket opens.
// The dependencies:
//   - `getClient()`: the current pubsub client (`PUBSUB_INSTANCE`).
//   - `reconnect(reason)`: replaces it with a new one that connects right away
//     (`chelonia/connect`, through `connectPubsub` in setupChelonia.ts).
//   - `resetHealBackoff()` and `getStatus()`: the connection monitor's.
//   - `countPages()`: how many pages (window clients) are open, or
//     `undefined` without a clients API (a browsing context, which always has
//     a page).
//   - `isOffline()`: whether the device is known to be offline.
//   - `monotonicNow()`: measures the time since the last replacement.
// None of the methods throw: `restart()` answers the tabs' requests, and
// `onReconnectionScheduled()` is called from a pubsub event listener.
export function createReconnectionPolicy ({
  getClient,
  reconnect,
  resetHealBackoff,
  getStatus,
  countPages,
  isOffline,
  monotonicNow = () => performance.now()
}: {
  getClient: () => unknown,
  reconnect: (reason: RestartReason) => unknown,
  resetHealBackoff: () => unknown,
  getStatus: () => ConnectionStatus,
  countPages?: (() => Promise<number> | number) | null | undefined,
  isOffline: () => boolean,
  monotonicNow?: () => number
}): ReconnectionPolicy {
  const offline = (): boolean => {
    try {
      return isOffline() === true
    } catch (e) {
      // Trying to connect is the safe default
      console.warn('[connection] Error checking whether the device is offline', e)
      return false
    }
  }

  // The contracts not subscribed when an open connection whose subscriptions
  // are refused was last replaced, and when (`monotonicNow()`)
  let replacedFor: { ids: string[], at: number } | null = null
  // When the client was last replaced, for any reason (`monotonicNow()`)
  let lastReplacedAt: number | null = null

  const stateOf = (client: unknown): unknown =>
    client && typeof client === 'object' ? (client as any).state : undefined

  const replaceClient = (reason: RestartReason, at: number): RestartResult => {
    const warn = (e: unknown) => console.warn(`[connection] Error restarting the reconnection cycle (${reason})`, e)
    try {
      const result: any = reconnect(reason)
      if (typeof result?.catch === 'function') result.catch(warn)
    } catch (e) {
      warn(e)
      return 'nothing-to-do'
    }
    lastReplacedAt = at
    return 'reconnecting'
  }

  return {
    restart (reason: RestartReason): RestartResult {
      try {
        const client = getClient()
        // `@chelonia/lib` updates the state in its event handlers and in
        // `getStatus()` only, and it can change without an event (e.g., back
        // online without an `online` event, or a socket that started closing)
        if (typeof (client as any)?.getStatus === 'function') (client as any).getStatus()
        const state = stateOf(client)
        const local = (client as any)?.isLocal === true
        // `connecting` (an attempt is running) is left alone: this also
        // coalesces several tabs restored at once and repeated clicks, since
        // the first restart makes the state `connecting`. So are `offline` and
        // `reconnecting` on an offline device: the client's own `online`
        // listener starts a fresh cycle once the network is back. A `closed`
        // client has none (`destroy()` removes it, and it would ignore the
        // event anyway), so it's re-created even offline: its first attempt
        // fails, which leaves the new client `offline`, with that listener.
        // A local server (`isLocal`) is reachable offline, and the client
        // keeps retrying it, backed off, while its state is `offline`: it's
        // re-created as if `reconnecting`. Less than
        // `CONNECTION_DEGRADED_GRACE` after the last replacement, a tab
        // becoming visible only re-creates a `closed` client (see 2. above).
        if (state === 'reconnecting' || state === 'closed' || (state === 'offline' && local)) {
          if (state === 'reconnecting' && offline() && !local) return 'nothing-to-do'
          const at = monotonicNow()
          if (
            reason === 'tab-visible' && state !== 'closed' &&
            lastReplacedAt !== null && at - lastReplacedAt < CONNECTION_DEGRADED_GRACE
          ) return 'nothing-to-do'
          console.info(`[connection] ${reason} while ${state}; restarting the reconnection cycle`)
          return replaceClient(reason, at)
        }
        if (state === 'open') {
          const status = getStatus()
          const unsubscribed = status.missing.concat(status.pending)
          // Subscribed or no longer wanted: the refusal ended
          if (replacedFor && !replacedFor.ids.some(id => unsubscribed.includes(id))) replacedFor = null
          const at = monotonicNow()
          if (
            status.refused && (reason === 'retry-button' || reason === 'page-opened') &&
            (!replacedFor || (reason === 'retry-button' && at - replacedFor.at >= CONNECTION_MAX_HEAL_DELAY))
          ) {
            console.info(`[connection] ${reason} while subscriptions are refused; replacing the connection`)
            const result = replaceClient(reason, at)
            if (result === 'reconnecting') replacedFor = { ids: unsubscribed, at }
            return result
          }
          // Degraded by pending subscriptions only (a slow server): the
          // requests are already on their way, and asking again does nothing
          // (the monitor doesn't heal those either)
          if (status.degraded && status.missing.length > 0) {
            console.info(`[connection] ${reason} while degraded; re-subscribing now`)
            resetHealBackoff()
            return 'healing'
          }
        }
      } catch (e) {
        console.warn(`[connection] Error handling a restart of the reconnection cycle (${reason})`, e)
      }
      return 'nothing-to-do'
    },
    // Called on `PUBSUB_RECONNECTION_SCHEDULED`, with its arguments. Besides
    // after a failed attempt, the library schedules one with `nth: 1` when an
    // open connection is lost (closed by the server, a ping timeout) and when
    // the device comes back online. So an attempt failed if `nth` is greater
    // than 1 (the previous socket never opened), or if a connection is
    // replaced for leaving its requests unanswered a second time in a row
    // (each of those sockets opened, which keeps `nth` at 1). A missing or
    // invalid `nth` (`@chelonia/lib` 2.2.0 always sends one) doesn't count as
    // a failed attempt: retrying is the safe default, as before pausing
    // existed.
    // Pausing destroys the client, whose state becomes `closed` (broadcast to
    // the tabs by the connection monitor, as usual); the next page opened
    // restarts the cycle.
    onReconnectionScheduled (client: unknown, detail?: ReconnectionScheduledDetail | null | undefined): void {
      const pages = countPages
      if (!pages) return
      const nth = detail && typeof detail === 'object' ? detail.nth : undefined
      const unanswered = client && typeof client === 'object' ? (client as any).unansweredReplacements : undefined
      const failed = (typeof nth === 'number' && nth > 1) ||
        (typeof unanswered === 'number' && unanswered > 1)
      if (!failed) return
      const pause = (count: unknown) => {
        // Retrying is the safe default, e.g., for an unexpected answer
        if (count !== 0) return
        try {
          // Checked once the answer is in: meanwhile, the client may have
          // been replaced (a restart, a pubsub error) or have connected. One
          // that is already `closed` was paused (or destroyed) already.
          if (getClient() !== client) return
          const state = stateOf(client)
          if (state === 'open' || state === 'connecting' || state === 'closed') return
          console.info('[connection] no open pages; pausing reconnection until a page is opened')
          ;(client as any).destroy()
        } catch (e) {
          console.warn('[connection] Error pausing reconnection', e)
        }
      }
      // `countPages()` throwing is a rejection
      new Promise((resolve) => resolve(pages())).then(pause, (e) => {
        console.warn('[connection] Error counting the open pages; not pausing reconnection', e)
      })
    }
  }
}
