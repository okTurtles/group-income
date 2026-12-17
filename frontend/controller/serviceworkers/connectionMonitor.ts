'use strict'

import { OFFLINE, ONLINE, RECONNECTING, RECONNECTION_FAILED } from '../../utils/events.js'

// How long a wanted contract may stay unsubscribed while the connection is
// open before the connection is considered degraded.
export const CONNECTION_DEGRADED_GRACE = 10 * 1000
// Degradation depends on time alone, so the status is also recomputed
// periodically.
export const CONNECTION_TICK_INTERVAL = 5 * 1000
// The monitor's own re-subscription requests in a degraded episode are backed
// off, doubling from `CONNECTION_DEGRADED_GRACE` up to this delay. This doesn't
// limit what a server that keeps refusing a subscription receives: the
// library's reconcile timer (`pubsubReconcileInterval`, 1 min by default)
// requests every missing contract again about once a minute regardless.
export const CONNECTION_MAX_HEAL_DELAY = 5 * 60 * 1000
// A wanted contract still unsubscribed once the last of this many
// re-subscription requests has been answered (e.g., one the server refuses) is
// still requested, backed off, but makes the connection `refused` instead of
// degraded until it's subscribed or no longer wanted: the banner can't promise
// a resynchronization that doesn't happen, but it must not hide that updates
// aren't arriving either.
export const CONNECTION_MAX_DEGRADED_HEALS = 3
// How many missing contracts are checked over HTTP at a time
// (`createMissingContractsCheck`). Below the 6 connections per server that
// browsers open over HTTP/1.1, which the service worker shares with the
// pages: a burst of checks on a slow server would otherwise make every other
// request of the app wait for all of them, and a server that doesn't answer
// them would stop the app's requests altogether.
export const MISSING_CONTRACTS_CHECK_CONCURRENCY = 4

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'offline' | 'closed'

export type ConnectionStatus = {
  at: number,
  // `app`: the fallback, when the library's status couldn't be read yet
  source: 'chelonia' | 'app',
  state: ConnectionState,
  since: number | null,
  wanted: number,
  missing: string[],
  pending: string[],
  oldestPendingSince: number | null,
  unsubscribedSince: number | null,
  degraded: boolean,
  refused: boolean,
  heals: number
}

export type ConnectionMonitor = {
  setWanted: (ids: unknown) => void,
  update: () => void,
  onReconnected: () => void,
  resetHealBackoff: () => void,
  getStatus: () => ConnectionStatus,
  start: () => void
}

const CONNECTION_STATES: ConnectionState[] = ['connecting', 'open', 'reconnecting', 'offline', 'closed']

const onlyStrings = (list: ReadonlyArray<unknown>): string[] => list.filter(id => typeof id === 'string') as any

// The answer of `chelonia/pubsub/status`, or `null` if it doesn't have the
// expected shape
const normalizeLibStatus = (status: any): { state: ConnectionState, since: number | null, wanted: number | null | undefined, missing: string[], pending: string[], oldestPendingSince: number | null } | null | undefined => {
  if (
    !status || typeof status !== 'object' ||
    !CONNECTION_STATES.includes(status.state) ||
    !Array.isArray(status.missing) || !Array.isArray(status.pending)
  ) {
    return null
  }
  return {
    state: status.state,
    since: typeof status.since === 'number' ? status.since : null,
    wanted: typeof status.wanted === 'number' ? status.wanted : null,
    missing: onlyStrings(status.missing),
    pending: onlyStrings(status.pending),
    oldestPendingSince: typeof status.oldestPendingSince === 'number' ? status.oldestPendingSince : null
  }
}

// Keeps, for each ID in `ids`, the first time it was seen, and forgets the
// others
const trackFirstSeen = (map: Map<string, number>, ids: string[], at: number) => {
  const current = new Set(ids)
  for (const id of map.keys()) {
    if (!current.has(id)) map.delete(id)
  }
  for (const id of current) {
    if (!map.has(id)) map.set(id, at)
  }
}

const oldest = (map: Map<string, number>, include: (id: string) => boolean = () => true): number | null => {
  let result = null
  for (const [id, at] of map) {
    if (include(id) && (result === null || at < result)) result = at
  }
  return result
}

// Tracks the health of the service worker's pubsub connection: its state and
// whether the contracts Chelonia processes events for (the wanted set) are
// subscribed. A connection that is open while a wanted contract stays
// unsubscribed for `graceMs` is degraded; re-subscription is then requested
// (through `heal`), backed off. A contract found missing again once the last
// of `maxDegradedHeals` requests was answered keeps being requested, but no
// longer counts toward `degraded`: once it has been unsubscribed for `graceMs`
// (counted again after a reconnection), the connection is `refused` instead,
// until the contract is subscribed or no longer wanted.
//   - `getLibStatus()`: the library's status (`chelonia/pubsub/status`).
//   - `heal()`: requests the missing subscriptions (`chelonia/pubsub/update`).
//   - `emit(status)`: called when the status changes in a way that matters
//     for the UI.
//   - `checkMissing(ids)`: called with the contracts whose first
//     re-subscription request in an episode was just made, so that one the
//     server refuses because it was deleted can be removed while the
//     connection is only degraded, before it would be reported as refused.
//     It may return, or resolve to, the IDs whose check gave no clear answer
//     (e.g., offline): they're passed again with their next re-subscription
//     request in the episode.
//   - `now()`: the wall clock, for the times reported to the tabs.
//   - `monotonicNow()`: measures the waits, which a change of the wall clock
//     mustn't shorten or extend.
// None of the methods throw: `update()` and `onReconnected()` are called from
// pubsub event handlers, where an exception makes the app re-create the
// connection, and `getStatus()` answers the tabs' queries. `heal`, `emit` and
// `checkMissing` only run in the monitor's own timer callbacks.
export function createConnectionMonitor ({
  getLibStatus,
  heal,
  emit,
  checkMissing = () => {},
  now = () => Date.now(),
  monotonicNow = () => performance.now(),
  graceMs = CONNECTION_DEGRADED_GRACE,
  tickInterval = CONNECTION_TICK_INTERVAL,
  maxHealDelay = CONNECTION_MAX_HEAL_DELAY,
  maxDegradedHeals = CONNECTION_MAX_DEGRADED_HEALS
}: {
  getLibStatus: () => unknown,
  heal: () => unknown,
  emit: (status: ConnectionStatus) => unknown,
  checkMissing?: (ids: string[]) => unknown,
  now?: () => number,
  monotonicNow?: () => number,
  graceMs?: number,
  tickInterval?: number,
  maxHealDelay?: number,
  maxDegradedHeals?: number
}): ConnectionMonitor {
  let wanted: string[] = []
  // Wanted contracts not subscribed while the connection is open, and since
  // when (`monotonicNow()`). Cleared whenever the connection isn't open, so
  // that the grace period starts when it opens or when the contract becomes
  // unsubscribed, whichever is later.
  const notSubscribedSince: Map<string, number> = new Map()
  // Re-subscription requests made for each contract while it stayed
  // unsubscribed
  const healAttempts: Map<string, number> = new Map()
  // Contracts, among those, whose last check gave no clear answer
  const uncheckedIds: Set<string> = new Set()
  // Contracts whose last request hasn't been seen pending yet, and when it was
  // made: one found missing right after it may not have been sent yet
  const unconfirmedRequests: Map<string, number> = new Map()
  // Contracts found missing again once their last counted request was
  // answered: refused until subscribed or no longer wanted, also while a later
  // request is pending, so that the banner doesn't change on every retry
  const refusedIds: Set<string> = new Set()
  const keepHealAttempts = (ids: Set<string>) => {
    for (const id of Array.from(healAttempts.keys())) {
      if (!ids.has(id)) {
        healAttempts.delete(id)
        uncheckedIds.delete(id)
      }
    }
    for (const id of Array.from(unconfirmedRequests.keys())) {
      if (!ids.has(id)) unconfirmedRequests.delete(id)
    }
    for (const id of Array.from(refusedIds)) {
      if (!ids.has(id)) refusedIds.delete(id)
    }
  }
  let heals = 0
  let nextHealAt = 0
  // When the last re-subscription request was made (`monotonicNow()`, like
  // `nextHealAt`), so that a restart signal can't ask the server more often
  // than the grace period already allows
  let lastHealAt: number | null = null
  let lastStatus: ConnectionStatus | null = null
  // Whether a wanted contract, counted toward `degraded` or not, was
  // unsubscribed for longer than the grace period at the last recompute
  let lastUnhealthy = false
  let lastEmitted: string | null = null
  let updateTimer: any = null
  let interval: any = null
  // Whether the last attempt to compute the status failed: a failure is
  // logged once, not on every tick and query, until it succeeds again
  let failing = false
  const computeFailed = (e: unknown) => {
    if (!failing) console.warn('[connection] Error computing the connection status (not logged again until it succeeds)', e)
    failing = true
  }
  const computeSucceeded = () => {
    if (failing) console.info('[connection] computing the connection status works again')
    failing = false
  }

  const safely = <T>(description: string, fn: () => T, fallback: T): T => {
    try {
      return fn()
    } catch (e) {
      console.warn(`[connection] Error ${description}`, e)
      return fallback
    }
  }

  const requestHeal = (reason: string) => {
    const warn = (e: unknown) => console.warn(`[connection] Error requesting re-subscription (${reason})`, e)
    try {
      const result: any = heal()
      if (typeof result?.catch === 'function') result.catch(warn)
    } catch (e) {
      warn(e)
    }
  }

  const requestCheck = (ids: string[]) => {
    const warn = (e: unknown) => console.warn('[connection] Error checking missing subscriptions', e)
    safely('checking missing subscriptions', () => {
      Promise.resolve(checkMissing(ids)).then((unclear) => {
        if (!Array.isArray(unclear)) return
        for (const id of unclear) {
          // Unless its episode ended meanwhile
          if (healAttempts.has(id)) uncheckedIds.add(id)
        }
      }).catch(warn)
    }, undefined)
  }

  const givenUp = (id: string) => (healAttempts.get(id) ?? 0) >= maxDegradedHeals
  // `heal()` makes the contracts pending right away in production; one never
  // seen pending counts as answered a grace period after the request
  const answered = (id: string, at: number) => {
    const requestedAt = unconfirmedRequests.get(id)
    return requestedAt === undefined || at - requestedAt >= graceMs
  }

  // Updates the first-seen bookkeeping only: no re-subscription, log line or
  // emit, and none of the state `recompute()` keeps. Throws when the library's
  // status can't be read: the callers then keep the last status, rather than
  // report a connection that is down.
  const compute = (): { status: ConnectionStatus, unhealthy: boolean, monotonicAt: number, newlyRefused: string[] } => {
    const at = now()
    const monotonicAt = monotonicNow()
    const libStatus = normalizeLibStatus(getLibStatus())
    if (!libStatus) throw new Error('Unexpected library connection status')
    const status: ConnectionStatus = {
      at,
      source: 'chelonia',
      state: libStatus.state,
      since: libStatus.since,
      wanted: libStatus.wanted ?? wanted.length,
      missing: libStatus.missing,
      pending: libStatus.pending,
      oldestPendingSince: libStatus.oldestPendingSince,
      unsubscribedSince: null,
      degraded: false,
      refused: false,
      heals
    }
    if (status.state === 'open') {
      trackFirstSeen(notSubscribedSince, status.missing.concat(status.pending), monotonicAt)
    } else {
      notSubscribedSince.clear()
    }
    const overdue = (since: number | null) => status.state === 'open' && since !== null && monotonicAt - since >= graceMs
    const unsubscribedSince = oldest(notSubscribedSince)
    status.unsubscribedSince = unsubscribedSince === null ? null : Math.round(at - (monotonicAt - unsubscribedSince))
    const newlyRefused = status.state === 'open'
      ? status.missing.filter(id => !refusedIds.has(id) && givenUp(id) && answered(id, monotonicAt))
      : []
    const refused = (id: string) => refusedIds.has(id) || newlyRefused.includes(id)
    status.degraded = overdue(oldest(notSubscribedSince, (id) => !refused(id)))
    // Only after the grace period too, which restarts with a new socket: the
    // library requests the refused subscriptions again shortly after the
    // socket opens, and the banner mustn't flash in between
    status.refused = overdue(oldest(notSubscribedSince, refused))
    return { status, unhealthy: overdue(unsubscribedSince), monotonicAt, newlyRefused }
  }

  const fallbackStatus = (): ConnectionStatus => ({
    at: now(),
    source: 'app',
    state: 'closed',
    since: null,
    wanted: wanted.length,
    missing: [],
    pending: [],
    oldestPendingSince: null,
    unsubscribedSince: null,
    degraded: false,
    refused: false,
    heals: 0
  })

  const describeCounts = (status: ConnectionStatus) => `wanted ${status.wanted}, missing ${status.missing.length}, pending ${status.pending.length}`

  const recompute = (): ConnectionStatus | null => {
    try {
      const { status, unhealthy, monotonicAt, newlyRefused } = compute()
      const previous = lastStatus
      const previousUnhealthy = lastUnhealthy
      let healed = false
      // The contracts whose first re-subscription request in this episode is
      // made now, and those whose last check gave no clear answer
      const toCheck: string[] = []
      if (!unhealthy) {
        heals = 0
        nextHealAt = 0
        lastHealAt = null
      } else {
        // A contract lost while another one is still refused is requested
        // after the grace period, not after the refused one's backoff
        if (status.degraded && !previous?.degraded) {
          heals = 0
          nextHealAt = 0
        }
        if (status.missing.length > 0 && monotonicAt >= nextHealAt) {
          // Pending-only degradation (a slow server) isn't healed: requesting
          // a pending subscription again does nothing.
          requestHeal('degraded')
          heals++
          lastHealAt = monotonicAt
          for (const id of status.missing) {
            const attempts = (healAttempts.get(id) ?? 0) + 1
            healAttempts.set(id, attempts)
            unconfirmedRequests.set(id, monotonicAt)
            if (attempts === 1 || uncheckedIds.delete(id)) toCheck.push(id)
          }
          nextHealAt = monotonicAt + Math.min(graceMs * 2 ** (heals - 1), maxHealDelay)
          healed = true
        }
      }
      if (status.state === 'open') {
        // Subscribed at last: a later loss counts toward `degraded` again
        keepHealAttempts(new Set(status.missing.concat(status.pending)))
        for (const id of newlyRefused) refusedIds.add(id)
        // Sent: if it's found missing again, it was answered
        for (const id of status.pending) unconfirmedRequests.delete(id)
      }
      status.heals = heals
      lastStatus = status
      lastUnhealthy = unhealthy

      // Counts only: these lines are written on every change, and while the
      // connection is down the lists hold every contract the user follows
      // (the exported logs count them too, see `exportedConnection`)
      if (previous?.state !== status.state) {
        console.info(`[connection] ${previous ? `${previous.state} -> ` : ''}${status.state} (${describeCounts(status)})`)
      }
      if (status.degraded && (!previous?.degraded || healed)) {
        const duration = Math.round((status.at - (status.unsubscribedSince ?? status.at)) / 1000)
        const counts = `${status.missing.length} missing, ${status.pending.length} pending for ${duration} s`
        if (!previous?.degraded) {
          console.info(`[connection] degraded: ${counts}${healed ? '; re-subscribing' : ''}`)
        } else {
          console.info(`[connection] still degraded: ${counts}; re-subscribing (attempt ${heals})`)
        }
      } else if (!unhealthy && previousUnhealthy && previous?.state === status.state) {
        console.info('[connection] subscriptions healthy again')
      }
      // Also when it comes back after a reconnection: the contracts stay
      // refused through it, so none is newly refused
      if (status.refused && !previous?.refused) {
        const refused = Array.from(notSubscribedSince.keys()).filter(id => refusedIds.has(id)).length
        console.info(`[connection] refused: ${refused} subscription(s) still missing after ${maxDegradedHeals} re-subscription requests; still re-subscribing, backed off`)
      }

      // Broadcast when what the tabs show may change: the state, `degraded`,
      // `refused`, and whether `since` is known (`closed` without it: no
      // pubsub client yet). The lists are only returned by queries.
      const key = [status.state, status.degraded, status.refused, status.since === null].join('|')
      if (key !== lastEmitted) {
        lastEmitted = key
        // Guarded on its own, so that a failing broadcast doesn't prevent
        // reporting a heal right away (below)
        safely('emitting the connection status', () => emit(status), undefined)
      }

      // One answer per contract and episode: a check without one is made again
      // with the next request, backed off like it. The attempts are forgotten
      // once the contract is subscribed or no longer wanted, so that a later
      // loss is checked again.
      if (toCheck.length > 0) requestCheck(toCheck)

      // The re-subscription request changes the subscriptions right away
      if (healed) update()
      computeSucceeded()
      return status
    } catch (e) {
      computeFailed(e)
      return lastStatus
    }
  }

  // Coalesces bursts of events into a single recompute
  const update = () => {
    if (updateTimer !== null) return
    try {
      updateTimer = setTimeout(() => {
        updateTimer = null
        recompute()
      }, 0)
    } catch (e) {
      updateTimer = null
      console.warn('[connection] Error scheduling a status update', e)
    }
  }

  return {
    setWanted (ids: unknown) {
      wanted = Array.isArray(ids) ? Array.from(new Set(onlyStrings(ids))) : []
      keepHealAttempts(new Set(wanted))
      update()
    },
    update,
    // Called from the `open` handler. The library then requests the
    // subscriptions again, so the grace period and the backoff restart.
    onReconnected () {
      notSubscribedSince.clear()
      heals = 0
      nextHealAt = 0
      lastHealAt = null
      update()
    },
    // Called when a page restarts the reconnection cycle while the connection
    // is open (see `reconnectionPolicy.ts`): the next recompute requests the
    // missing subscriptions right away rather than after the backoff, if one
    // has been missing for longer than the grace period. The re-subscription
    // requests made for each contract are kept, so that one the server keeps
    // refusing doesn't make the connection degraded again on every restart,
    // and so are the first-seen times, so that the grace period doesn't
    // restart either. A request less than a grace period after the last one
    // would give the server less time to answer than the back-off ever does:
    // quick restarts (tab switches) would spend in seconds the attempts after
    // which a contract is reported as refused rather than degraded, switching
    // the banner to the refused one long before the back-off would have. The
    // restart's request then comes at the earliest time allowed instead, a
    // grace period after the last one. Either way the back-off starts over
    // from the restart's request.
    resetHealBackoff () {
      const earliest = lastHealAt === null ? 0 : lastHealAt + graceMs
      heals = 0
      nextHealAt = earliest > monotonicNow() ? Math.min(nextHealAt, earliest) : 0
      update()
    },
    // For queries (`sw/connection/status`): no re-subscription, log line or
    // broadcast, which follow the service worker's own tick and pubsub events,
    // so that they don't depend on how many tabs are open. A refusal is kept,
    // so that it lasts while the library requests the contract again.
    getStatus (): ConnectionStatus {
      try {
        const { status, newlyRefused } = compute()
        if (status.state === 'open') {
          for (const id of newlyRefused) refusedIds.add(id)
        }
        computeSucceeded()
        return status
      } catch (e) {
        computeFailed(e)
        return lastStatus ?? fallbackStatus()
      }
    },
    start () {
      if (interval !== null) return
      try {
        interval = setInterval(recompute, tickInterval)
      } catch (e) {
        interval = null
        console.warn('[connection] Error starting the connection monitor', e)
      }
      update()
    }
  }
}

// The connection monitor's `checkMissing`. A contract the server refuses to
// subscribe to may have been deleted (after a server restart, the server
// refuses deleted contracts like ones it doesn't know), which only an HTTP
// request can tell. Only a 410 confirms a deletion: anything else (including
// a 404 from a misbehaving server) leaves the contract alone, and the banner
// reports it if it stays refused. Not a sync, which would remove the contract
// for a 404 too, and run side effects in a burst.
//   - `latestHEADInfo(id)`: the contract's latest state
//     (`chelonia/out/latestHEADInfo`), which rejects for a deleted contract.
//   - `isDeleted(e)`: whether that rejection confirms a deletion.
//   - `onDeleted(id, { confirmed: true })`: removes a deleted contract.
//   - `isLoggingOut()`: whether contracts are being removed already (a
//     logout), in which case nothing is checked or removed.
// At most `concurrency` contracts are checked at a time, in the order they
// are passed, in a queue shared by all calls; a contract already queued or
// being checked isn't checked twice. A removal holds its contract's place
// until it ends, since it makes requests too. There's no timeout: a request
// that never answers keeps its place (and its HTTP/1.1 connection) until
// `chelonia/reset` aborts it, so up to `concurrency` such requests stop the
// queue, rather than taking every connection the app has to the server.
// `onDeleted` mustn't wait for a check, which may be queued behind it.
// The promise returned resolves to the contracts whose check gave no clear
// answer, for the monitor to check them again: no HTTP status (e.g., offline,
// aborted), or one a retry may change. A contract skipped because of a logout
// isn't one: the logout ends its episode. One skipped because `isLoggingOut()`
// threw is one.
// A failure is logged once per contract: the promise returned never rejects.
export function createMissingContractsCheck ({ latestHEADInfo, isDeleted, onDeleted, isLoggingOut, concurrency = MISSING_CONTRACTS_CHECK_CONCURRENCY }: {
  latestHEADInfo: (id: string) => unknown,
  isDeleted: (e: unknown) => boolean,
  onDeleted: (id: string, options: { confirmed: boolean }) => unknown,
  isLoggingOut: () => boolean,
  concurrency?: number
}): (ids: string[]) => Promise<string[]> | void {
  const limit = Math.max(1, Math.floor(concurrency) || 1)
  const queue: Array<{ id: string, settle: (unclear: boolean) => void }> = []
  const checking: Map<string, Promise<boolean>> = new Map()
  let active = 0

  // Chelonia's HTTP errors hold the status in `cause`
  const isUnclear = (e: any): boolean => {
    const status = e?.cause
    return typeof status !== 'number' || status >= 500 || status === 408 || status === 429
  }

  // Resolves to whether the answer was unclear
  const checkOne = (id: string): Promise<boolean> => {
    const warn = (e: unknown) => console.warn(`[connection] Error checking the missing contract ${id}`, e)
    // `latestHEADInfo()` throwing is a rejection
    return new Promise((resolve) => resolve(latestHEADInfo(id))).then(() => false, (e) => {
      if (!isDeleted(e)) {
        warn(e)
        return isUnclear(e)
      }
      // A logout may have started while the server answered
      if (isLoggingOut()) return false
      console.info(`[connection] the missing contract ${id} has been deleted`)
      return Promise.resolve(onDeleted(id, { confirmed: true })).then(() => false)
    }).catch((e) => {
      warn(e)
      return false
    })
  }

  const pump = () => {
    if (active >= limit || queue.length === 0) return
    // Once per run: it can't change while the loop runs. If it can't be
    // told, the queue is dropped rather than left waiting for good, and its
    // contracts are reported as unclear.
    let loggingOut = true
    let cantTell = false
    try {
      loggingOut = isLoggingOut()
    } catch (e) {
      cantTell = true
      console.warn('[connection] Error checking whether a logout is in progress', e)
    }
    while (active < limit && queue.length > 0) {
      const { id, settle } = queue.shift() as { id: string, settle: (unclear: boolean) => void }
      if (loggingOut) {
        checking.delete(id)
        settle(cantTell)
        continue
      }
      active++
      checkOne(id).then((unclear) => {
        active--
        checking.delete(id)
        settle(unclear)
        pump()
      })
    }
  }

  return (ids) => {
    const unique = Array.from(new Set(ids))
    try {
      if (isLoggingOut()) return
    } catch (e) {
      console.warn('[connection] Error checking whether a logout is in progress', e)
      return Promise.resolve(unique)
    }
    const waits: Promise<boolean>[] = []
    for (const id of unique) {
      let wait = checking.get(id)
      if (!wait) {
        wait = new Promise((resolve) => { queue.push({ id, settle: resolve }) })
        checking.set(id, wait)
      }
      waits.push(wait)
    }
    pump()
    return Promise.all(waits).then((answers) => unique.filter((id, i) => answers[i]))
  }
}

// The custom handlers passed to `chelonia/connect`. They keep emitting the
// events older tabs rely on, except `ONLINE` on the browser's `online` event:
// the network being back doesn't mean the connection is.
export function createPubsubHandlers ({ monitor, emitEvent }: {
  monitor: ConnectionMonitor,
  emitEvent: (name: string) => unknown
}): { [name: string]: () => void } {
  // An exception in a pubsub handler makes the app re-create the connection
  const handler = (name: string, steps: (() => unknown)[]) => () => {
    for (const step of steps) {
      try {
        step()
      } catch (e) {
        console.error(`[connection] Error in the pubsub '${name}' handler`, e)
      }
    }
  }
  const notify = (event: string) => () => emitEvent(event)
  const update = () => monitor.update()
  return {
    offline: handler('offline', [notify(OFFLINE), update]),
    online: handler('online', [() => console.info('[connection] browser back online; waiting for the pubsub connection'), update]),
    'reconnection-attempt': handler('reconnection-attempt', [notify(RECONNECTING), update]),
    'reconnection-scheduled': handler('reconnection-scheduled', [update]),
    'reconnection-failed': handler('reconnection-failed', [notify(RECONNECTION_FAILED), update]),
    'reconnection-succeeded': handler('reconnection-succeeded', [
      notify(ONLINE),
      () => console.info('reconnected to pubsub!'),
      () => monitor.onReconnected()
    ]),
    close: handler('close', [update]),
    'subscription-succeeded': handler('subscription-succeeded', [update])
  }
}
