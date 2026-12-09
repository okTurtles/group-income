/* eslint-env mocha */
import assert from 'node:assert/strict'
import sinon from 'sinon'
import { connectionStatus } from '../../../test/unit-helpers/connectionStatus.js'
import { deferred, fakeTimers, settle, silenceConsole } from '../../../test/unit-helpers/utils.js'
import { OFFLINE, ONLINE, RECONNECTING, RECONNECTION_FAILED } from '../../utils/events.js'
import { isContractDeletedError } from '../actions/namespaceCacheList.ts'
import {
  CONNECTION_DEGRADED_GRACE,
  CONNECTION_MAX_DEGRADED_HEALS,
  CONNECTION_TICK_INTERVAL,
  createConnectionMonitor,
  createMissingContractsCheck,
  createPubsubHandlers,
  MISSING_CONTRACTS_CHECK_CONCURRENCY
} from './connectionMonitor.ts'

// The pubsub client fields that `chelonia/pubsub/status` reads (through
// `client.getStatus()` in `@chelonia/lib` 2.2.0). `since` is set by the
// harness, and `pendingSince` holds when each pending subscription was sent.
const fakeClient = ({ state = 'open', subscribed = [], pending = [] } = {}) => ({
  state,
  since: undefined,
  subscriptionSet: new Set(subscribed),
  pendingSince: new Map(pending.map(id => [id, undefined])),
  // Every subscription request, in order, so that a test can tell when a
  // contract is requested twice
  sent: [],
  setState (state, at) {
    this.state = state
    this.since = at
  },
  // Like the client when the server confirms a subscription
  ack (id) {
    this.pendingSince.delete(id)
    this.subscriptionSet.add(id)
  }
})

// `chelonia/pubsub/status` in `@chelonia/lib` 2.2.0, with `wanted` as
// Chelonia's subscription set
const libStatus = (client, wanted) => {
  if (!client) {
    return { state: 'closed', since: null, wanted: wanted.length, missing: wanted.slice(), pending: [], oldestPendingSince: null }
  }
  const pending = wanted.filter(id => client.pendingSince.has(id))
  const sent = pending.map(id => client.pendingSince.get(id)).filter(at => at !== undefined)
  return {
    state: client.state,
    since: client.since,
    wanted: wanted.length,
    missing: wanted.filter(id => !client.subscriptionSet.has(id) && !client.pendingSince.has(id)),
    pending,
    oldestPendingSince: sent.length ? Math.min(...sent) : null
  }
}

// Requests every wanted contract that is neither subscribed nor pending, like
// `chelonia/pubsub/update` (`sub()` skips the others)
const subscribeMissing = (t) => {
  const { client } = t.env
  t.env.wanted.forEach(id => {
    if (!client.subscriptionSet.has(id) && !client.pendingSince.has(id)) {
      client.pendingSince.set(id, t.clock.now)
      client.sent.push(id)
    }
  })
}

// Like the client's `close` handler: the subscriptions become pending again,
// to be re-sent once the socket re-opens
const closeSocket = (t) => {
  const { client } = t.env
  for (const id of client.subscriptionSet) client.pendingSince.set(id, undefined)
  client.subscriptionSet.clear()
  client.setState('reconnecting', t.clock.now)
}

// `heal` for a server that refuses each request a second later, except the
// ones `leavePending(n)` keeps pending (`n`: the request's number). Like the
// library, the refusal makes the monitor recompute.
const refusingServer = (leavePending = (n) => false) => (t) => {
  const sent = t.env.client.sent.length
  subscribeMissing(t)
  if (leavePending(t.heals.length)) return
  const ids = t.env.client.sent.slice(sent)
  setTimeout(() => {
    for (const id of ids) t.env.client.pendingSince.delete(id)
    t.monitor.update()
  }, 1000)
}

// Like its `open` handler: `reconnection-succeeded` first, then the pending
// subscriptions are re-sent
const openSocket = (t, handlers) => {
  const { client } = t.env
  client.setState('open', t.clock.now)
  handlers['reconnection-succeeded']()
  for (const id of client.pendingSince.keys()) {
    client.pendingSince.set(id, t.clock.now)
    client.sent.push(id)
  }
}

// `wanted: null`: nothing wanted yet, as when the service worker starts
const harness = ({ client = fakeClient(), wanted = [], onHeal = () => {}, ...options } = {}) => {
  if (client) {
    client.since ??= clock.now
    for (const [id, at] of client.pendingSince) client.pendingSince.set(id, at ?? clock.now)
  }
  const env = { client, wanted: wanted ?? [], libStatusCalls: 0 }
  const t = { clock, env, heals: [], emits: [] }
  t.monitor = createConnectionMonitor({
    getLibStatus: () => {
      env.libStatusCalls++
      return libStatus(typeof env.client === 'function' ? env.client() : env.client, env.wanted)
    },
    heal: () => {
      t.heals.push(clock.now)
      return onHeal(t)
    },
    emit: (status) => { t.emits.push(status) },
    now: () => clock.now,
    monotonicNow: () => clock.now,
    ...options
  })
  t.setWanted = (ids) => {
    env.wanted = ids
    t.monitor.setWanted(ids)
  }
  if (wanted !== null) t.setWanted(wanted)
  t.start = () => {
    t.startedAt = clock.now
    t.monitor.start()
    clock.tick(0)
  }
  t.status = () => t.monitor.getStatus()
  return t
}

let clock

describe('connection monitor', () => {
  beforeEach(() => { clock = fakeTimers() })
  afterEach(() => { clock.restore() })

  const logs = silenceConsole()
  const messages = () => logs.map(({ args }) => args.map(String).join(' '))

  it('reports a healthy, fully subscribed connection once', () => {
    const t = harness({ client: fakeClient({ subscribed: ['a', 'b'] }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(60e3)
    assert.equal(t.emits.length, 1)
    assert.deepEqual(t.heals, [])
    // Also checks that the helper used by the tabs' tests has the same fields
    assert.deepEqual(t.status(), connectionStatus('open', { at: t.clock.now, since: t.startedAt, wanted: 2 }))
    assert.equal(t.emits.length, 1)
    assert.ok(messages().includes('[connection] open (wanted 2, missing 0, pending 0)'))
  })

  it("doesn't heal or report degraded while the connection isn't open", () => {
    const t = harness({ client: fakeClient({ state: 'offline' }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(60e3)
    let status = t.status()
    assert.equal(status.state, 'offline')
    assert.deepEqual(status.missing, ['a', 'b'])
    assert.equal(status.unsubscribedSince, null)
    assert.equal(status.degraded, false)

    t.env.client = null
    t.monitor.update()
    t.clock.tick(60e3)
    status = t.status()
    assert.equal(status.state, 'closed')
    assert.equal(status.since, null)
    assert.equal(status.degraded, false)
    assert.deepEqual(t.heals, [])
  })

  it(`heals a contract left unsubscribed after the grace period, backed off, and reports it as refused instead of degraded after ${CONNECTION_MAX_DEGRADED_HEALS} attempts`, () => {
    const t = harness({ client: fakeClient({ subscribed: ['zA1', 'zB2'] }), wanted: ['zA1', 'zB2', 'zC3'] })
    const refused = `[connection] refused: 1 subscription(s) still missing after ${CONNECTION_MAX_DEGRADED_HEALS} re-subscription requests; still re-subscribing, backed off`
    t.start()
    let status = t.status()
    assert.equal(status.state, 'open')
    assert.deepEqual(status.missing, ['zC3'])
    assert.equal(status.unsubscribedSince, t.startedAt)
    assert.equal(status.degraded, false)
    assert.equal(status.refused, false)

    t.clock.tick(CONNECTION_DEGRADED_GRACE - 1)
    assert.equal(t.status().degraded, false)
    assert.deepEqual(t.heals, [])

    // The server keeps refusing the subscription: the heals change nothing
    const at = (ms) => t.startedAt + ms
    t.clock.tick(at(40e3) - t.clock.now)
    assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3)])
    status = t.status()
    assert.equal(status.degraded, true)
    assert.equal(status.refused, false)
    assert.deepEqual(status.missing, ['zC3'])
    assert.equal(status.unsubscribedSince, t.startedAt)
    assert.equal(status.heals, 3)

    // This heal never makes it pending: the third request counts as answered
    // a grace period after it
    t.clock.tick(CONNECTION_DEGRADED_GRACE - 1)
    assert.equal(t.status().refused, false)
    t.clock.tick(1)
    assert.equal(t.status().degraded, false)
    assert.equal(t.status().refused, true)

    // Still requested, backed off, and reported as refused, not degraded
    t.clock.tick(50e3)
    assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3), at(80e3)])
    status = t.status()
    assert.equal(status.degraded, false)
    assert.equal(status.refused, true)
    assert.equal(status.heals, 4)
    assert.deepEqual(
      t.emits.map(({ degraded, refused, missing }) => [degraded, refused, missing.length]),
      [[false, false, 1], [true, false, 1], [false, true, 1]]
    )
    // By the tick then
    assert.equal(t.emits[2].at, at(50e3))
    assert.ok(messages().includes('[connection] degraded: 1 missing, 0 pending for 10 s; re-subscribing'))
    assert.ok(messages().includes('[connection] still degraded: 1 missing, 0 pending for 20 s; re-subscribing (attempt 2)'))
    assert.equal(messages().filter(message => message === refused).length, 1)
    assert.ok(!messages().includes('[connection] subscriptions healthy again'))
    assert.ok(messages().every(message => !/z[ABC]\d/.test(message)), 'no contract IDs in the logs')

    // Subscribed at last: broadcast, so that the tabs clear the banner
    t.env.client.subscriptionSet.add('zC3')
    createPubsubHandlers({ monitor: t.monitor, emitEvent: () => {} })['subscription-succeeded']()
    t.clock.tick(0)
    status = t.status()
    assert.equal(status.degraded, false)
    assert.equal(status.refused, false)
    assert.equal(status.heals, 0)
    assert.equal(status.unsubscribedSince, null)
    assert.equal(t.emits.length, 4)
    assert.equal(t.emits[3].refused, false)
    assert.ok(messages().includes('[connection] subscriptions healthy again'))

    // Counted again once it was subscribed: a new episode starts without the
    // previous backoff
    t.env.client.subscriptionSet.delete('zC3')
    const lostAt = t.clock.now
    t.monitor.update()
    t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    assert.equal(t.status().degraded, true)
    assert.equal(t.status().refused, false)
    assert.equal(t.heals.length, 5)
    assert.ok(t.heals[4] - lostAt >= CONNECTION_DEGRADED_GRACE)
    assert.ok(t.heals[4] - lostAt < CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
  })

  it('heals a newly lost contract promptly while another is refused', () => {
    const t = harness({ client: fakeClient({ subscribed: ['zA1', 'zB2'] }), wanted: ['zA1', 'zB2', 'zC3'] })
    t.start()
    // `zC3` was given up at 40 s
    t.clock.tick(100e3)
    assert.equal(t.status().degraded, false)
    assert.equal(t.status().refused, true)
    assert.equal(t.heals.length, 4)
    assert.equal(t.status().heals, 4)

    t.env.client.subscriptionSet.delete('zB2')
    const lostAt = t.clock.now
    t.monitor.update()
    t.clock.tick(CONNECTION_DEGRADED_GRACE - 1)
    assert.equal(t.status().degraded, false)
    assert.equal(t.status().refused, true)
    assert.equal(t.heals.length, 4)

    // Not after `zC3`'s backoff (160 s)
    t.clock.tick(CONNECTION_TICK_INTERVAL)
    assert.equal(t.heals.length, 5)
    const firstHeal = t.heals[4]
    assert.ok(firstHeal - lostAt >= CONNECTION_DEGRADED_GRACE)
    assert.ok(firstHeal - lostAt < CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    const status = t.status()
    assert.equal(status.degraded, true)
    assert.equal(status.refused, true)
    assert.deepEqual(status.missing, ['zB2', 'zC3'])
    assert.equal(status.heals, 1)

    // Degraded until `zB2`'s third request is answered (a grace period after
    // it, with this heal), refused throughout
    t.clock.tick(60e3)
    assert.deepEqual(t.heals.slice(4), [firstHeal, firstHeal + 10e3, firstHeal + 30e3])
    // Losing `zB2` only changed how many are missing, which isn't broadcast
    assert.deepEqual(
      t.emits.slice(3).map(({ at, degraded, refused, missing }) => [at, degraded, refused, missing.length]),
      [[firstHeal, true, true, 2], [firstHeal + 40e3, false, true, 2]]
    )
    assert.equal(t.status().degraded, false)
    assert.equal(t.status().refused, true)
    assert.equal(messages().filter(message => message.startsWith('[connection] refused:')).length, 1)
  })

  it('counts a refused contract again once it was no longer wanted', () => {
    const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
    const handlers = createPubsubHandlers({ monitor: t.monitor, emitEvent: () => {} })
    t.start()
    t.clock.tick(60e3)
    assert.equal(t.status().degraded, false)
    assert.equal(t.status().refused, true)

    // Unwanted, then wanted again, while the connection is down (e.g., a
    // logout and a login)
    closeSocket(t)
    handlers.close()
    t.clock.tick(0)
    t.setWanted(['zA1'])
    t.clock.tick(0)
    t.setWanted(['zA1', 'zC3'])
    t.clock.tick(0)

    openSocket(t, handlers)
    t.env.client.ack('zA1')
    t.monitor.update()
    t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    const status = t.status()
    assert.deepEqual(status.pending, [])
    assert.equal(status.degraded, true)
    assert.equal(status.refused, false)
  })

  it('stops reporting a contract as refused once it is no longer wanted', () => {
    const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
    t.start()
    t.clock.tick(60e3)
    assert.equal(t.status().refused, true)

    // E.g., a chatroom left, while the connection stays open
    t.setWanted(['zA1'])
    t.clock.tick(0)
    assert.equal(t.status().refused, false)
    assert.equal(t.emits.at(-1).refused, false)

    // Wanted again: degraded first, like any other contract
    t.setWanted(['zA1', 'zC3'])
    const wantedAt = t.clock.now
    t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    const status = t.status()
    assert.equal(status.degraded, true)
    assert.equal(status.refused, false)
    assert.ok(t.heals.at(-1) - wantedAt >= CONNECTION_DEGRADED_GRACE)
  })

  it('caps the re-subscription backoff', () => {
    const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zB2'], maxHealDelay: 25e3 })
    t.start()
    t.clock.tick(100e3)
    const at = (ms) => t.startedAt + ms
    assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3), at(65e3), at(90e3)])
  })

  it('answers status queries without re-subscribing, checking, logging or broadcasting', () => {
    let checks = 0
    const t = harness({ client: fakeClient({ subscribed: ['zA1', 'zB2'] }), wanted: ['zA1', 'zB2'], checkMissing: () => { checks++ } })
    t.start()
    // The grace period ends between two ticks
    t.clock.tick(CONNECTION_TICK_INTERVAL / 2)
    t.env.client.subscriptionSet.delete('zB2')
    const lostAt = t.clock.now
    t.monitor.update()
    t.clock.tick(CONNECTION_DEGRADED_GRACE + 500)

    const emits = t.emits.length
    const logged = logs.length
    for (let i = 0; i < 3; i++) {
      const status = t.status()
      assert.equal(status.degraded, true)
      assert.equal(status.heals, 0)
    }
    assert.deepEqual(t.heals, [])
    assert.equal(checks, 0)
    assert.equal(t.emits.length, emits)
    assert.equal(logs.length, logged)
    assert.equal(t.clock.countTimers(), 1)

    t.clock.tick(CONNECTION_TICK_INTERVAL)
    assert.equal(t.heals.length, 1)
    assert.equal(checks, 1)
    assert.ok(t.heals[0] - lostAt < CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
  })

  it('reports a successful heal right away', () => {
    const t = harness({
      client: fakeClient({ subscribed: ['a'] }),
      wanted: ['a', 'b'],
      onHeal: subscribeMissing
    })
    t.start()
    t.clock.tick(CONNECTION_DEGRADED_GRACE)
    assert.equal(t.heals.length, 1)
    // Requested, waiting for the server. The recompute that follows the heal
    // (sinon runs a 0 ms timeout set by a timer callback 1 ms later).
    t.clock.tick(1)
    let status = t.status()
    assert.deepEqual(status.missing, [])
    assert.deepEqual(status.pending, ['b'])
    assert.equal(status.degraded, true)
    assert.equal(t.emits.at(-1).degraded, true)

    t.env.client.ack('b')
    t.monitor.update()
    t.clock.tick(0)
    status = t.status()
    assert.equal(status.degraded, false)
    assert.equal(t.emits.at(-1).degraded, false)
    assert.equal(t.heals.length, 1)
  })

  it('reports a successful heal right away, even when broadcasting fails', () => {
    const emitted = []
    const t = harness({
      client: fakeClient({ subscribed: ['a'] }),
      wanted: ['a', 'b'],
      onHeal: ({ env }) => { env.client.subscriptionSet.add('b') },
      emit: (status) => {
        emitted.push(status)
        if (status.degraded) throw new Error('boom')
      }
    })
    t.start()
    t.clock.tick(CONNECTION_DEGRADED_GRACE)
    // Sinon runs a 0 ms timeout set by a timer callback 1 ms later
    t.clock.tick(1)
    const healedAt = t.startedAt + CONNECTION_DEGRADED_GRACE
    // Broadcast by the recompute that follows the heal, not by the next tick
    assert.deepEqual(emitted.map(({ at, degraded }) => [at, degraded]), [[t.startedAt, false], [healedAt, true], [healedAt + 1, false]])
    assert.ok(messages().some(message => message.startsWith('[connection] Error emitting the connection status')))
    assert.ok(!messages().some(message => message.startsWith('[connection] Error computing the connection status')))
  })

  it("shows but doesn't heal pending-only degradation", () => {
    const t = harness({ client: fakeClient({ subscribed: ['a'], pending: ['b'] }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    const status = t.status()
    assert.equal(status.degraded, true)
    assert.deepEqual(status.pending, ['b'])
    assert.equal(status.oldestPendingSince, t.startedAt)
    assert.deepEqual(t.heals, [])
    assert.ok(messages().includes('[connection] degraded: 0 missing, 1 pending for 10 s'))
  })

  it('restarts the grace period when the connection re-opens', () => {
    const t = harness({ client: fakeClient({ subscribed: ['a'] }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(8e3)
    closeSocket(t)
    t.monitor.update()
    t.clock.tick(0)
    let status = t.status()
    assert.equal(status.state, 'reconnecting')
    assert.equal(status.unsubscribedSince, null)
    assert.equal(status.degraded, false)

    t.clock.tick(5e3)
    const openedAt = t.clock.now
    t.env.client.setState('open', openedAt)
    t.env.client.ack('a')
    t.monitor.update()
    t.clock.tick(0)
    assert.equal(t.status().unsubscribedSince, openedAt)
    t.clock.tick(CONNECTION_DEGRADED_GRACE - 1)
    assert.equal(t.status().degraded, false)
    t.clock.tick(1)
    status = t.status()
    assert.equal(status.degraded, true)
    // Queries don't heal: the next tick does
    assert.deepEqual(t.heals, [])
    t.clock.tick(CONNECTION_TICK_INTERVAL)
    assert.equal(t.heals.length, 1)
    assert.ok(t.heals[0] - openedAt < CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
  })

  it('restarts the grace period and the backoff once reconnected', () => {
    const t = harness({ client: fakeClient({ subscribed: ['a'] }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(30e3)
    assert.equal(t.heals.length, 2)
    assert.equal(t.status().heals, 2)

    // The library requests the subscriptions again: the monitor doesn't
    const reconnectedAt = t.clock.now
    t.monitor.onReconnected()
    t.clock.tick(0)
    assert.equal(t.heals.length, 2)
    const status = t.status()
    assert.equal(status.degraded, false)
    assert.equal(status.heals, 0)
    assert.equal(status.unsubscribedSince, reconnectedAt)
    assert.equal(t.emits.at(-1).degraded, false)

    t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
    assert.equal(t.heals.length, 3)
    assert.ok(t.heals[2] - reconnectedAt >= CONNECTION_DEGRADED_GRACE)
    assert.ok(t.heals[2] - reconnectedAt < CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
  })

  describe('refused subscriptions', () => {
    const refusedLine = `[connection] refused: 1 subscription(s) still missing after ${CONNECTION_MAX_DEGRADED_HEALS} re-subscription requests; still re-subscribing, backed off`
    const describeEmits = (emits) => emits.map(({ state, degraded, refused }) => [state, degraded, refused])

    // `zC3` refused, then a new socket, on which `zA1` is subscribed again
    const reconnectedWhileRefused = () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      const handlers = createPubsubHandlers({ monitor: t.monitor, emitEvent: () => {} })
      t.handlers = handlers
      t.start()
      t.clock.tick(60e3)
      assert.equal(t.status().refused, true)
      closeSocket(t)
      handlers.close()
      t.clock.tick(0)
      assert.equal(t.status().refused, false)
      t.emitsBefore = t.emits.length
      openSocket(t, handlers)
      t.openedAt = t.clock.now
      t.env.client.ack('zA1')
      t.monitor.update()
      t.clock.tick(0)
      return t
    }

    it('reports a contract still refused after a reconnection again, after the grace period, without a degraded phase', () => {
      const t = reconnectedWhileRefused()
      t.clock.tick(CONNECTION_DEGRADED_GRACE - 1)
      const status = t.status()
      assert.deepEqual(status.missing, ['zC3'])
      assert.equal(status.degraded, false)
      assert.equal(status.refused, false)
      t.clock.tick(1)
      assert.equal(t.status().refused, true)
      t.clock.tick(CONNECTION_TICK_INTERVAL)
      assert.deepEqual(describeEmits(t.emits.slice(t.emitsBefore)), [['open', false, false], ['open', false, true]])
      assert.ok(t.emits.at(-1).at - t.openedAt >= CONNECTION_DEGRADED_GRACE)
      // Logged again, though no contract reached the threshold again
      assert.equal(messages().filter(message => message === refusedLine).length, 2)
    })

    it("doesn't report a refused contract again once it's subscribed on the new socket", () => {
      const t = reconnectedWhileRefused()
      // The new socket's request for it succeeds
      t.clock.tick(2000)
      t.env.client.subscriptionSet.add('zC3')
      t.handlers['subscription-succeeded']()
      t.clock.tick(0)
      t.clock.tick(2 * CONNECTION_DEGRADED_GRACE)
      const status = t.status()
      assert.deepEqual(status.missing, [])
      assert.equal(status.refused, false)
      assert.deepEqual(describeEmits(t.emits.slice(t.emitsBefore)), [['open', false, false]])
      assert.equal(messages().filter(message => message === refusedLine).length, 1)
    })

    it('reports refused to queries before it is broadcast, without checking, re-subscribing, logging or broadcasting', () => {
      let checks = 0
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'], checkMissing: () => { checks++ }, onHeal: refusingServer() })
      t.start()
      // The third request was refused; the recompute that follows it hasn't
      // run yet (sinon runs a 0 ms timeout set by a timer callback 1 ms later)
      t.clock.tick(41e3)
      assert.equal(t.heals.length, CONNECTION_MAX_DEGRADED_HEALS)
      assert.equal(checks, 1)
      const emits = t.emits.length
      const logged = logs.length
      for (let i = 0; i < 3; i++) {
        const status = t.status()
        assert.equal(status.degraded, false)
        assert.equal(status.refused, true)
      }
      assert.equal(checks, 1)
      assert.equal(t.heals.length, CONNECTION_MAX_DEGRADED_HEALS)
      assert.equal(t.emits.length, emits)
      assert.equal(t.emits.at(-1).refused, false)
      assert.equal(logs.length, logged)
      t.clock.tick(1)
      assert.equal(t.emits.at(-1).refused, true)
    })

    it('keeps a contract whose third request is pending degraded, not refused', () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'], onHeal: refusingServer((n) => n === 3) })
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(at(100e3) - t.clock.now)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3)])
      const status = t.status()
      assert.deepEqual(status.pending, ['zC3'])
      assert.equal(status.degraded, true)
      assert.equal(status.refused, false)

      // Accepted at last
      t.env.client.ack('zC3')
      t.monitor.update()
      t.clock.tick(0)
      assert.equal(t.status().degraded, false)
      assert.equal(t.status().refused, false)
      assert.deepEqual(describeEmits(t.emits), [['open', false, false], ['open', true, false], ['open', false, false]])
      assert.ok(!messages().some(message => message.startsWith('[connection] refused:')))
    })

    it('reports refused once the third request is refused, and keeps it refused while a later request is pending', () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'], onHeal: refusingServer((n) => n === 4) })
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(at(41e3) - t.clock.now)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3)])
      assert.deepEqual(t.status().pending, [])
      assert.equal(t.emits.at(-1).degraded, true)
      // By the recompute that follows the refusal
      t.clock.tick(1)
      assert.deepEqual(describeEmits(t.emits), [['open', false, false], ['open', true, false], ['open', false, true]])
      assert.equal(t.emits.at(-1).at, at(41e3) + 1)
      assert.equal(messages().filter(message => message === refusedLine).length, 1)

      // The fourth request is pending
      t.clock.tick(at(100e3) - t.clock.now)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3), at(80e3)])
      const status = t.status()
      assert.deepEqual(status.pending, ['zC3'])
      assert.equal(status.degraded, false)
      assert.equal(status.refused, true)
      assert.equal(t.emits.length, 3)
    })

    it('keeps a contract refused once a query reported it, while the library requests it again before the next recompute', () => {
      // The third request is made between ticks, never seen pending, and
      // counted as answered a grace period later, before the next tick
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(at(33.3e3) - t.clock.now)
      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(33.3e3)])
      t.clock.tick(at(43.3e3) - t.clock.now)
      const logged = logs.length
      assert.equal(t.status().refused, true)
      // Requested again by the library on its own: no recompute
      subscribeMissing(t)
      const status = t.status()
      assert.deepEqual(status.pending, ['zC3'])
      assert.equal(status.degraded, false)
      assert.equal(status.refused, true)
      assert.equal(logs.length, logged)
      assert.equal(t.emits.at(-1).refused, false)
      // Logged and broadcast once, by the next recompute
      t.clock.tick(at(50e3) - t.clock.now)
      assert.equal(t.status().refused, true)
      assert.deepEqual(describeEmits(t.emits), [['open', false, false], ['open', true, false], ['open', false, true]])
      assert.equal(t.emits.at(-1).at, at(45e3))
      assert.equal(messages().filter(message => message === refusedLine).length, 1)
    })

    it("doesn't report refused before an asynchronous third request is answered", () => {
      // Sent after the recompute that follows `heal()`, and refused a second
      // later; or never pending at all
      for (const sendLater of [true, false]) {
        const t = harness({
          client: fakeClient({ subscribed: ['zA1'] }),
          wanted: ['zA1', 'zC3'],
          onHeal: (t) => { if (sendLater) setTimeout(() => refusingServer()(t), 100) }
        })
        t.start()
        const at = (ms) => t.startedAt + ms
        t.clock.tick(at(40e3) + 1 - t.clock.now)
        assert.deepEqual(t.heals, [at(10e3), at(20e3), at(40e3)])
        assert.deepEqual(t.status().missing, ['zC3'])
        for (const ms of [40e3 + 1, 40e3 + 50, 40.5e3, 41.1e3, 45e3, 50e3 - 1]) {
          t.clock.tick(at(ms) - t.clock.now)
          const status = t.status()
          assert.equal(status.degraded, true, `${ms}`)
          assert.equal(status.refused, false, `${ms}`)
        }
        // Counted as answered a grace period after it
        t.clock.tick(1)
        assert.deepEqual(describeEmits(t.emits), [['open', false, false], ['open', true, false], ['open', false, true]])
        assert.equal(t.emits.at(-1).at, at(50e3))
        t.clock.restore()
        clock = fakeTimers()
      }
    })

    it('checks the missing contracts once per episode, at their first re-subscription request', () => {
      const checks = []
      const t = harness({
        client: fakeClient({ subscribed: ['zA1'] }),
        wanted: ['zA1', 'zB2', 'zC3'],
        checkMissing: (ids) => { checks.push([clock.now, ids.slice()]) }
      })
      t.start()
      t.clock.tick(100e3)
      assert.equal(t.heals.length, 4)
      // Both at once, with the first request, and not with the next ones
      assert.deepEqual(checks, [[t.heals[0], ['zB2', 'zC3']]])
      assert.ok(messages().includes(`[connection] refused: 2 subscription(s) still missing after ${CONNECTION_MAX_DEGRADED_HEALS} re-subscription requests; still re-subscribing, backed off`))

      // `zB2` is subscribed, then lost again: a new episode for it only
      t.env.client.subscriptionSet.add('zB2')
      t.monitor.update()
      t.clock.tick(0)
      t.env.client.subscriptionSet.delete('zB2')
      t.monitor.update()
      t.clock.tick(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
      assert.equal(t.heals.length, 5)
      assert.deepEqual(checks, [[t.heals[0], ['zB2', 'zC3']], [t.heals[4], ['zB2']]])
      t.clock.tick(60e3)
      assert.ok(t.heals.length > 6)
      assert.equal(checks.length, 2)
    })

    it('checks a contract again with its next re-subscription requests until its check gives an answer', async () => {
      const checks = []
      const t = harness({
        client: fakeClient({ subscribed: ['zA1'] }),
        wanted: ['zA1', 'zB2', 'zC3'],
        // No clear answer for `zB2` (e.g., offline) at the first two checks
        checkMissing: (ids) => {
          checks.push([clock.now, ids.slice()])
          return Promise.resolve(ids.filter(id => id === 'zB2' && checks.length <= 2))
        }
      })
      t.start()
      await t.clock.tickAsync(100e3)
      assert.equal(t.heals.length, 4)
      // Backed off like the requests
      assert.deepEqual(checks, [[t.heals[0], ['zB2', 'zC3']], [t.heals[1], ['zB2']], [t.heals[2], ['zB2']]])
    })

    describe('with the missing contracts check', () => {
      const gone = (status) => Object.assign(new Error(`${status}: x`, { cause: status }), { name: 'ChelErrorResourceGone' })
      const withCheck = ({ answer, isLoggingOut = () => false }) => {
        const env = { requests: [], calls: 0 }
        const check = createMissingContractsCheck({
          latestHEADInfo: (id) => {
            env.requests.push([clock.now, id])
            return answer(id)
          },
          isDeleted: isContractDeletedError,
          onDeleted: (id) => { env.t.setWanted(env.t.env.wanted.filter(wanted => wanted !== id)) },
          isLoggingOut
        })
        env.t = harness({
          client: fakeClient({ subscribed: ['zA1'] }),
          wanted: ['zA1', 'zGone', 'zUnknown'],
          checkMissing: (ids) => {
            env.calls++
            return check(ids)
          }
        })
        return env
      }

      it('removes a deleted contract whose first check got no answer, at a later re-subscription request, and asks once about one the server does not have (404)', async () => {
        let online = false
        const env = withCheck({
          answer: (id) => Promise.reject(id === 'zUnknown' ? gone(404) : online ? gone(410) : new TypeError('Failed to fetch'))
        })
        const { t } = env
        t.start()
        await t.clock.tickAsync(CONNECTION_DEGRADED_GRACE + CONNECTION_TICK_INTERVAL)
        assert.deepEqual(env.requests, [[t.heals[0], 'zGone'], [t.heals[0], 'zUnknown']])
        online = true
        await t.clock.tickAsync(100e3)
        assert.deepEqual(env.requests, [[t.heals[0], 'zGone'], [t.heals[0], 'zUnknown'], [t.heals[1], 'zGone']])
        assert.deepEqual(t.env.wanted, ['zA1', 'zUnknown'])
        assert.ok(t.heals.length > 3)
      })

      it("doesn't keep checking a contract whose check a logout aborted", async () => {
        const answer = deferred()
        let loggingOut = false
        const env = withCheck({ answer: (id) => id === 'zGone' ? answer.promise : Promise.resolve({}), isLoggingOut: () => loggingOut })
        const { t } = env
        t.start()
        await t.clock.tickAsync(CONNECTION_DEGRADED_GRACE)
        loggingOut = true
        // Like `chelonia/reset`
        answer.reject(new DOMException('aborted', 'AbortError'))
        await t.clock.tickAsync(300e3)
        assert.ok(t.heals.length > 4)
        assert.deepEqual(env.requests.map(([, id]) => id), ['zGone', 'zUnknown'])
        // The one after the abort, which the logout skips
        assert.equal(env.calls, 2)
      })
    })

    it('never reports a contract removed while degraded as refused (e.g., one found deleted)', () => {
      const t = harness({
        client: fakeClient({ subscribed: ['zA1'] }),
        wanted: ['zA1', 'zC3'],
        // The server answers a second later that it was deleted, and it's removed
        checkMissing: (ids) => {
          setTimeout(() => t.setWanted(t.env.wanted.filter(id => !ids.includes(id))), 1000)
        }
      })
      t.start()
      t.clock.tick(120e3)
      assert.deepEqual(t.heals, [t.startedAt + CONNECTION_DEGRADED_GRACE])
      assert.deepEqual(describeEmits(t.emits), [['open', false, false], ['open', true, false], ['open', false, false]])
      assert.equal(t.status().refused, false)
      assert.ok(!messages().some(message => message.startsWith('[connection] refused:')))
    })
  })

  describe('resetHealBackoff (a page restarting the reconnection cycle)', () => {
    it('re-subscribes at the next recompute instead of after the backoff', () => {
      // Not given up on, so that it's still degraded when the backoff reaches its cap
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zB2'], maxDegradedHeals: 10 })
      t.start()
      const at = (ms) => t.startedAt + ms
      // The next request is due 5 minutes after the last one
      t.clock.tick(at(330e3) - t.clock.now)
      assert.deepEqual(t.heals, [10e3, 20e3, 40e3, 80e3, 160e3, 320e3].map(at))
      let status = t.status()
      assert.equal(status.degraded, true)
      assert.equal(status.heals, 6)

      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals.slice(6), [at(330e3)])
      status = t.status()
      assert.equal(status.degraded, true)
      assert.equal(status.heals, 1)
      // The grace period didn't restart
      assert.equal(status.unsubscribedSince, t.startedAt)
      assert.ok(messages().includes('[connection] still degraded: 1 missing, 0 pending for 330 s; re-subscribing (attempt 1)'))

      // The backoff starts over
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      assert.deepEqual(t.heals.slice(6), [at(330e3), at(340e3)])
    })

    it("doesn't re-subscribe before the grace period", () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1', 'zB2'] }), wanted: ['zA1', 'zB2'] })
      t.start()
      t.env.client.subscriptionSet.delete('zB2')
      const lostAt = t.clock.now
      t.monitor.update()
      t.clock.tick(CONNECTION_DEGRADED_GRACE - 1000)
      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals, [])
      assert.equal(t.status().unsubscribedSince, lostAt)
      assert.equal(t.status().degraded, false)
      // Requested as the grace period ends (at a tick), as without the reset
      t.clock.tick(1000)
      assert.deepEqual(t.heals, [lostAt + CONNECTION_DEGRADED_GRACE])
    })

    it("doesn't let quick restarts spend the attempts of a refused contract", () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      t.start()
      const at = (ms) => t.startedAt + ms
      // The first two requests, at the pace of the back-off
      t.clock.tick(20e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])
      assert.equal(t.status().degraded, true)

      // Three tab switches in quick succession, each followed by its
      // recompute: none of them asks the server again less than a grace
      // period after the last request, so the third request, after which the
      // contract is reported as refused, isn't made within seconds of the
      // first
      for (let i = 0; i < 3; i++) {
        t.monitor.resetHealBackoff()
        t.clock.tick(0)
      }
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])
      assert.equal(t.status().degraded, true)
      assert.equal(t.status().refused, false)

      // The restart's request comes a grace period after the last one, before
      // the 40 s back-off, and it's the third: the contract is refused once
      // it's answered (a grace period after it, with this heal)
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(30e3)])
      assert.equal(t.status().degraded, true)
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      assert.equal(t.status().degraded, false)
      assert.equal(t.status().refused, true)
    })

    it('restarts the back-off also when the restart comes less than a grace period after the last request', () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(25e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])

      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])
      // The restart's request comes a grace period after the last one, at
      // 30 s, and the back-off starts over from it: 10 s, 20 s and 40 s later,
      // as when the restart comes later
      t.clock.tick(at(100e3) - t.clock.now)
      assert.deepEqual(t.heals, [10e3, 20e3, 30e3, 40e3, 60e3, 100e3].map(at))
    })

    it('never re-subscribes less than a grace period after the last request on repeated restarts', () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      t.start()
      const at = (ms) => t.startedAt + ms
      // A tab switch every 2 s for a minute
      for (let ms = 2e3; ms <= 60e3; ms += 2e3) {
        t.clock.tick(at(ms) - t.clock.now)
        t.monitor.resetHealBackoff()
        t.clock.tick(0)
      }
      assert.deepEqual(t.heals, [10e3, 20e3, 30e3, 40e3, 50e3, 60e3].map(at))
    })

    it(`doesn't report a contract refused ${CONNECTION_MAX_DEGRADED_HEALS} times as degraded again`, () => {
      const t = harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zC3'] })
      t.start()
      t.clock.tick(60e3)
      assert.equal(t.heals.length, CONNECTION_MAX_DEGRADED_HEALS)
      assert.equal(t.status().degraded, false)
      assert.equal(t.status().refused, true)
      const emits = t.emits.length

      t.monitor.resetHealBackoff()
      // The recompute that follows the heal too (sinon runs a 0 ms timeout set by a timer callback 1 ms later)
      t.clock.tick(1)
      // Still requested right away, and still refused
      assert.equal(t.heals.length, CONNECTION_MAX_DEGRADED_HEALS + 1)
      assert.equal(t.status().degraded, false)
      assert.equal(t.status().refused, true)
      assert.equal(t.emits.length, emits)
    })
  })

  describe('wall-clock changes', () => {
    // The wall clock (`now`) is the timers' clock shifted by `skew`
    let skew
    beforeEach(() => { skew = 0 })
    const degradedHarness = () => harness({ client: fakeClient({ subscribed: ['zA1'] }), wanted: ['zA1', 'zB2'], maxDegradedHeals: 10, now: () => clock.now + skew })

    it("doesn't extend the grace period or the backoff when the wall clock goes back", () => {
      const t = degradedHarness()
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(5e3)
      skew = -60e3
      t.clock.tick(5e3 - 1)
      assert.equal(t.status().degraded, false)
      t.clock.tick(1)
      assert.equal(t.status().degraded, true)
      assert.equal(t.emits.at(-1).degraded, true)
      t.clock.tick(30e3)
      assert.deepEqual(t.heals, [10e3, 20e3, 40e3].map(at))
    })

    it("doesn't shorten the backoff when the wall clock goes forward", () => {
      const t = degradedHarness()
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(200e3)
      skew = 60e3
      t.clock.tick(500e3)
      assert.deepEqual(t.heals, [10e3, 20e3, 40e3, 80e3, 160e3, 320e3, 620e3].map(at))
    })

    it('spaces the requests of restarts regardless of the wall clock', () => {
      const t = degradedHarness()
      t.start()
      const at = (ms) => t.startedAt + ms
      t.clock.tick(25e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])
      skew = 60e3
      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals, [at(10e3), at(20e3)])
      // A grace period after the last request
      t.clock.tick(5e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(30e3)])
      // The restart restarted the backoff
      t.clock.tick(15e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(30e3), at(40e3)])
      skew = -60e3
      t.monitor.resetHealBackoff()
      t.clock.tick(0)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(30e3), at(40e3)])
      // A grace period after the last request, not a minute later
      t.clock.tick(5e3)
      assert.deepEqual(t.heals, [at(10e3), at(20e3), at(30e3), at(40e3), at(50e3)])
    })

    it('reports wall-clock times', () => {
      const T0 = clock.now
      // Like `performance.now()` in a service worker that just started
      const t = harness({ client: fakeClient({ subscribed: ['zA1', 'zB2'] }), wanted: ['zA1', 'zB2'], now: () => clock.now + skew, monotonicNow: () => clock.now - T0 })
      t.start()
      t.clock.tick(3e3)
      t.env.client.subscriptionSet.delete('zB2')
      const lostAt = t.clock.now
      t.monitor.update()
      t.clock.tick(4e3)
      let status = t.status()
      assert.equal(status.at, t.clock.now)
      assert.equal(status.unsubscribedSince, lostAt)
      // Still unsubscribed for 4 s, on the new wall clock
      skew = -60e3
      status = t.status()
      assert.equal(status.at, t.clock.now - 60e3)
      assert.equal(status.unsubscribedSince, lostAt - 60e3)
    })
  })

  it('maps each pubsub event to the legacy event and the monitor call', () => {
    const calls = []
    const monitor = { update: () => calls.push('update'), onReconnected: () => calls.push('onReconnected') }
    const handlers = createPubsubHandlers({ monitor, emitEvent: (name) => calls.push(name) })
    const expected = {
      offline: [OFFLINE, 'update'],
      online: ['update'],
      'reconnection-attempt': [RECONNECTING, 'update'],
      'reconnection-scheduled': ['update'],
      'reconnection-failed': [RECONNECTION_FAILED, 'update'],
      'reconnection-succeeded': [ONLINE, 'onReconnected'],
      close: ['update'],
      'subscription-succeeded': ['update']
    }
    assert.deepEqual(Object.keys(handlers).sort(), Object.keys(expected).sort())
    for (const [name, steps] of Object.entries(expected)) {
      calls.length = 0
      handlers[name]()
      assert.deepEqual(calls, steps, name)
    }
  })

  it("normalizes the library's status", () => {
    const status = { state: 'offline', since: null, missing: [], pending: ['a', 7] }
    const t = harness({ wanted: ['a'], getLibStatus: () => status })
    t.start()
    assert.deepEqual(t.status(), connectionStatus('offline', { at: t.clock.now, wanted: 1, pending: ['a'] }))

    // Without its own count, the monitor's, with what isn't a contract ID left out
    t.monitor.setWanted(['a', 'a', 42, 'b'])
    assert.equal(t.status().wanted, 2)
    t.monitor.setWanted(undefined)
    assert.equal(t.status().wanted, 0)
  })

  it("keeps the last status while the library's status can't be read or is invalid", () => {
    let current = null
    const t = harness({
      client: fakeClient({ subscribed: ['zA1'] }),
      wanted: ['zA1'],
      getLibStatus: () => current ? current() : libStatus(t.env.client, t.env.wanted)
    })
    t.start()
    assert.equal(t.emits.length, 1)
    for (current of [
      () => { throw new Error('unreadable') },
      () => null,
      () => 'open',
      () => ({ state: 'open', missing: 'zA1', pending: [] }),
      () => ({ state: 'open', missing: [] }),
      () => ({ state: 'unknown', missing: [], pending: [] })
    ]) {
      t.clock.tick(CONNECTION_TICK_INTERVAL)
      // Not a closed connection without a client
      assert.equal(t.status(), t.emits[0], String(current))
    }
    assert.equal(t.emits.length, 1)
    assert.ok(messages().some(message => message.startsWith('[connection] Error computing the connection status')))
  })

  it('logs a failure to compute the status once until it succeeds again', () => {
    let broken = false
    const t = harness({
      client: fakeClient({ subscribed: ['zA1'] }),
      wanted: ['zA1'],
      getLibStatus: () => {
        if (broken) throw new Error('unreadable')
        return libStatus(t.env.client, t.env.wanted)
      }
    })
    const failures = () => messages().filter(message => message.startsWith('[connection] Error computing the connection status')).length
    const recoveries = () => messages().filter(message => message === '[connection] computing the connection status works again').length
    t.start()
    assert.equal(failures(), 0)

    // Ticks and queries
    broken = true
    for (let i = 0; i < 5; i++) {
      t.clock.tick(CONNECTION_TICK_INTERVAL)
      t.status()
    }
    assert.equal(failures(), 1)
    assert.equal(recoveries(), 0)

    broken = false
    t.clock.tick(CONNECTION_TICK_INTERVAL)
    t.status()
    assert.equal(recoveries(), 1)

    // A new run of failures is logged again, once
    broken = true
    t.status()
    t.clock.tick(3 * CONNECTION_TICK_INTERVAL)
    assert.equal(failures(), 2)
    assert.equal(recoveries(), 1)
  })

  describe('never throws', () => {
    const fail = () => { throw new Error('boom') }

    it('when re-subscribing throws', () => {
      const t = harness({ wanted: ['a'], onHeal: fail })
      t.start()
      t.clock.tick(60e3)
      assert.ok(t.heals.length > 1)
      assert.ok(messages().some(message => message.startsWith('[connection] Error requesting re-subscription')))
    })

    it('when re-subscribing rejects', async () => {
      const t = harness({ wanted: ['a'], onHeal: () => Promise.reject(new Error('rejected')) })
      t.start()
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      assert.equal(t.heals.length, 1)
      await settle()
      assert.ok(messages().some(message => message.startsWith('[connection] Error requesting re-subscription') && message.includes('rejected')))
    })

    it('when checking the missing contracts throws, without preventing the heal, the broadcast or the recompute that follows', () => {
      const t = harness({
        client: fakeClient({ subscribed: ['a'] }),
        wanted: ['a', 'b'],
        onHeal: ({ env }) => { env.client.subscriptionSet.add('b') },
        checkMissing: fail
      })
      t.start()
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      // Sinon runs a 0 ms timeout set by a timer callback 1 ms later
      t.clock.tick(1)
      const healedAt = t.startedAt + CONNECTION_DEGRADED_GRACE
      assert.deepEqual(t.heals, [healedAt])
      assert.deepEqual(t.emits.map(({ at, degraded }) => [at, degraded]), [[t.startedAt, false], [healedAt, true], [healedAt + 1, false]])
      assert.ok(messages().some(message => message.startsWith('[connection] Error checking missing subscriptions') && message.includes('boom')))
      assert.ok(!messages().some(message => message.startsWith('[connection] Error computing the connection status')))
    })

    it('when checking the missing contracts rejects', async () => {
      const t = harness({ wanted: ['a'], checkMissing: () => Promise.reject(new Error('rejected')) })
      t.start()
      t.clock.tick(CONNECTION_DEGRADED_GRACE)
      assert.equal(t.heals.length, 1)
      assert.equal(t.emits.at(-1).degraded, true)
      await settle()
      assert.ok(messages().some(message => message.startsWith('[connection] Error checking missing subscriptions') && message.includes('rejected')))
    })

    it("when the library's status throws, without a previous status", () => {
      const t = harness({ wanted: ['a', 'a', 42, 'b'], getLibStatus: fail })
      assert.doesNotThrow(() => {
        t.start()
        t.monitor.update()
        t.monitor.onReconnected()
        t.clock.tick(60e3)
      })
      // The fallback uses the injected clock
      assert.deepEqual(t.status(), connectionStatus('closed', { at: t.clock.now, source: 'app', wanted: 2 }))
      assert.deepEqual(t.emits, [])
      assert.deepEqual(t.heals, [])
    })

    it('when the timers throw', () => {
      // Over the fake timers, restored before the test ends
      const stubs = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map(name => sinon.stub(globalThis, name).callsFake(fail))
      try {
        const t = harness({ wanted: ['a'] })
        assert.doesNotThrow(() => {
          t.monitor.start()
          t.monitor.update()
          t.monitor.onReconnected()
          t.monitor.start()
        })
        assert.equal(t.status().state, 'open')
        assert.ok(messages().some(message => message.startsWith('[connection] Error starting the connection monitor')))
      } finally {
        for (const stub of stubs) stub.restore()
      }
    })

    it('when the monitor or the legacy events throw in a pubsub handler', () => {
      const handlers = createPubsubHandlers({ monitor: { update: fail, onReconnected: fail }, emitEvent: fail })
      for (const [name, handler] of Object.entries(handlers)) {
        assert.doesNotThrow(() => handler(), name)
      }
    })

    it("and a failing step of a pubsub handler doesn't prevent the next ones", () => {
      const calls = []
      const monitor = { update: () => calls.push('update'), onReconnected: () => calls.push('onReconnected') }
      const handlers = createPubsubHandlers({ monitor, emitEvent: fail })
      handlers.offline()
      handlers['reconnection-succeeded']()
      assert.deepEqual(calls, ['update', 'onReconnected'])
    })
  })

  it('has nothing missing once nothing is wanted (logout, chelonia/reset)', () => {
    const t = harness({ client: fakeClient({ subscribed: ['a'] }), wanted: ['a', 'b'] })
    t.start()
    t.clock.tick(CONNECTION_DEGRADED_GRACE)
    assert.equal(t.status().degraded, true)
    t.setWanted([])
    // The recompute that follows the heal is still pending: sinon runs a 0 ms timeout set by a timer callback 1 ms later
    t.clock.tick(1)
    const status = t.status()
    assert.equal(status.wanted, 0)
    assert.deepEqual(status.missing, [])
    assert.equal(status.degraded, false)
    assert.equal(t.emits.at(-1).degraded, false)
  })

  it('recomputes once for a burst of updates', () => {
    const t = harness({ client: fakeClient({ subscribed: ['a'] }), wanted: ['a'] })
    t.clock.tick(0)
    t.env.libStatusCalls = 0
    t.emits.length = 0
    t.env.client.setState('reconnecting', t.clock.now)
    for (let i = 0; i < 100; i++) t.monitor.update()
    t.clock.tick(0)
    assert.equal(t.env.libStatusCalls, 1)
    assert.equal(t.emits.length, 1)
  })

  it("doesn't broadcast each subscription confirmed after a reconnection", () => {
    const wanted = ['zA1', 'zB2', 'zC3', 'zD4']
    const t = harness({ client: fakeClient({ subscribed: wanted }), wanted })
    const handlers = createPubsubHandlers({ monitor: t.monitor, emitEvent: () => {} })
    t.start()
    const { client } = t.env
    closeSocket(t)
    handlers.close()
    t.clock.tick(0)
    openSocket(t, handlers)
    t.clock.tick(0)
    // Each OK is a separate message, with its own recompute
    for (const id of wanted) {
      client.ack(id)
      handlers['subscription-succeeded']()
      t.clock.tick(0)
    }
    // A wanted contract added and subscribed at once (e.g., a joined chatroom)
    client.subscriptionSet.add('zE5')
    t.setWanted([...wanted, 'zE5'])
    t.clock.tick(0)
    assert.deepEqual(
      t.emits.map(({ state, pending }) => [state, pending.length]),
      [['open', 0], ['reconnecting', 4], ['open', 4]]
    )
    const status = t.status()
    assert.equal(status.wanted, 5)
    assert.deepEqual(status.pending, [])
  })

  it('broadcasts a closed status again once it has a client', () => {
    const t = harness({ client: null, wanted: ['zA1'] })
    t.start()
    // A client that was closed for good right after it was created
    t.env.client = fakeClient({ state: 'closed' })
    t.env.client.since = t.clock.now
    t.monitor.update()
    t.clock.tick(0)
    assert.deepEqual(t.emits.map(({ state, since }) => [state, since]), [['closed', null], ['closed', t.clock.now]])
  })

  it('starts its periodic check once, and computes the status right away', () => {
    const t = harness({ client: null, wanted: null })
    t.monitor.start()
    t.monitor.start()
    // The interval and the update scheduled by `start()`
    assert.equal(t.clock.countTimers(), 2)
    t.clock.tick(0)
    assert.equal(t.clock.countTimers(), 1)
    // A restarted service worker tells the tabs that it has no connection yet
    assert.deepEqual(t.emits.map(({ state, since }) => [state, since]), [['closed', null]])
  })
})

describe('missing contracts check', () => {
  const logs = silenceConsole()
  const warnings = () => logs.filter(({ level }) => level === 'warn').map(({ args }) => args.map(String).join(' '))

  // Like the errors of `chelonia/out/latestHEADInfo` (`handleFetchResult` in
  // `@chelonia/lib` 2.2.0): a 404 and a 410 are both `ChelErrorResourceGone`
  const httpError = (status) => Object.assign(new Error(`${status}: x`, { cause: status }), {
    name: status === 404 || status === 410 ? 'ChelErrorResourceGone' : 'ChelErrorUnexpectedHttpResponseCode'
  })

  // `answers[id]`: the server's answer for `id`, an error to reject with, or
  // a function called instead
  const harness = ({ answers = {}, onDeleted = () => {} } = {}) => {
    const env = { requests: [], deleted: [], loggingOut: false }
    const check = createMissingContractsCheck({
      latestHEADInfo: (id) => {
        env.requests.push(id)
        const answer = answers[id]
        if (typeof answer === 'function') return answer()
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
      },
      isDeleted: isContractDeletedError,
      onDeleted: (id, options) => {
        env.deleted.push([id, options])
        return onDeleted(id)
      },
      isLoggingOut: () => env.loggingOut
    })
    return { env, check }
  }

  it('removes a contract whose deletion the server confirms (410)', async () => {
    const t = harness({ answers: { zGone: httpError(410) } })
    await t.check(['zGone'])
    assert.deepEqual(t.env.deleted, [['zGone', { confirmed: true }]])
    assert.deepEqual(logs.map(({ level, args }) => [level, args.join(' ')]), [['info', '[connection] the missing contract zGone has been deleted']])
  })

  it('leaves alone a contract the server has, one it says it does not have (404), and one it could not be asked about', async () => {
    const t = harness({
      answers: {
        zFound: { HEAD: 'zHead', height: 3 },
        zUnknown: httpError(404),
        zOffline: new TypeError('Failed to fetch'),
        zError: httpError(500)
      }
    })
    await t.check(['zFound', 'zUnknown', 'zOffline', 'zError'])
    assert.deepEqual(t.env.requests, ['zFound', 'zUnknown', 'zOffline', 'zError'])
    assert.deepEqual(t.env.deleted, [])
    // Once per failure, and nothing for the answer
    assert.equal(logs.length, 3)
    for (const [id, error] of [['zUnknown', '404: x'], ['zOffline', 'Failed to fetch'], ['zError', '500: x']]) {
      assert.equal(warnings().filter(message => message.startsWith(`[connection] Error checking the missing contract ${id} `) && message.includes(error)).length, 1, id)
    }
  })

  it("doesn't ask the server while logging out", () => {
    const t = harness({ answers: { zGone: httpError(410) } })
    t.env.loggingOut = true
    assert.equal(t.check(['zGone']), undefined)
    assert.deepEqual(t.env.requests, [])
    assert.deepEqual(logs, [])
  })

  it("doesn't remove a contract if a logout started while the server answered", async () => {
    const answer = deferred()
    const t = harness({ answers: { zGone: () => answer.promise } })
    const checked = t.check(['zGone'])
    t.env.loggingOut = true
    answer.reject(httpError(410))
    await checked
    assert.deepEqual(t.env.requests, ['zGone'])
    assert.deepEqual(t.env.deleted, [])
  })

  it('checks each contract even when others fail, and never rejects', async () => {
    const t = harness({
      answers: {
        zThrows: () => { throw new Error('thrown') },
        zFails: httpError(503),
        zGone: httpError(410),
        zGoneToo: httpError(410)
      },
      onDeleted: (id) => id === 'zGone' ? Promise.reject(new Error('not removed')) : undefined
    })
    await t.check(['zThrows', 'zFails', 'zGone', 'zGoneToo'])
    assert.deepEqual(t.env.requests, ['zThrows', 'zFails', 'zGone', 'zGoneToo'])
    assert.deepEqual(t.env.deleted.map(([id]) => id), ['zGone', 'zGoneToo'])
    for (const [id, error] of [['zThrows', 'thrown'], ['zFails', '503: x'], ['zGone', 'not removed']]) {
      assert.equal(warnings().filter(message => message.startsWith(`[connection] Error checking the missing contract ${id} `) && message.includes(error)).length, 1, id)
    }
    assert.equal(warnings().length, 3)
  })

  it('resolves to the contracts it got no clear answer for, to be checked again', async () => {
    const t = harness({
      answers: {
        zFound: { HEAD: 'zHead', height: 3 },
        zUnknown: httpError(404),
        zGone: httpError(410),
        zInvalid: httpError(400),
        zOffline: new TypeError('Failed to fetch'),
        zAborted: new DOMException('aborted', 'AbortError'),
        zError: httpError(500),
        zBusy: httpError(429),
        zThrows: () => { throw new Error('thrown') }
      }
    })
    const ids = ['zFound', 'zUnknown', 'zGone', 'zInvalid', 'zOffline', 'zAborted', 'zError', 'zBusy', 'zThrows']
    assert.deepEqual(await t.check(ids), ['zOffline', 'zAborted', 'zError', 'zBusy', 'zThrows'])
    assert.deepEqual(t.env.deleted.map(([id]) => id), ['zGone'])
    assert.deepEqual(await t.check(['zOffline', 'zFound']), ['zOffline'])
    assert.equal(t.env.requests.filter(id => id === 'zOffline').length, 2)
  })

  describe('limiting how many contracts are checked at a time', () => {
    // Every request gets its own deferred answer (`env.answers[id]`), so that
    // a test decides when and how each one settles
    const queueHarness = ({ onDeleted = () => {}, ...options } = {}) => {
      const env = { requests: [], answers: {}, deleted: [], loggingOut: false, outstanding: 0, peak: 0 }
      const check = createMissingContractsCheck({
        latestHEADInfo: (id) => {
          env.requests.push(id)
          env.outstanding++
          env.peak = Math.max(env.peak, env.outstanding)
          const answer = deferred()
          env.answers[id] = answer
          return answer.promise.finally(() => { env.outstanding-- })
        },
        isDeleted: isContractDeletedError,
        onDeleted: (id, opts) => {
          env.deleted.push([id, opts])
          return onDeleted(id)
        },
        isLoggingOut: () => env.loggingOut,
        ...options
      })
      // Answers every request made so far, and the ones they let start
      const answerAll = async (except = []) => {
        for (let round = 0; round < 20; round++) {
          for (const [id, answer] of Object.entries(env.answers)) {
            if (!except.includes(id)) answer.resolve({ HEAD: 'zHead', height: 1 })
          }
          await settle()
        }
      }
      return { env, check, answerAll }
    }
    const ids = (n) => Array.from({ length: n }, (_, i) => `z${i}`)

    it('checks at most `concurrency` contracts at a time, in order', async () => {
      const t = queueHarness({ concurrency: 4 })
      let done = false
      t.check(ids(10)).then(() => { done = true })
      assert.deepEqual(t.env.requests, ids(4))
      t.env.answers.z1.resolve({})
      await settle()
      assert.deepEqual(t.env.requests, ids(5))
      await t.answerAll()
      assert.deepEqual(t.env.requests, ids(10))
      assert.equal(t.env.peak, 4)
      assert.equal(done, true)
    })

    it('checks at most `MISSING_CONTRACTS_CHECK_CONCURRENCY` contracts at a time by default', () => {
      const t = queueHarness()
      t.check(ids(MISSING_CONTRACTS_CHECK_CONCURRENCY + 2))
      assert.deepEqual(t.env.requests, ids(MISSING_CONTRACTS_CHECK_CONCURRENCY))
    })

    it("doesn't resolve before all of the call's contracts are checked", async () => {
      const t = queueHarness({ concurrency: 2 })
      let done = false
      t.check(ids(3)).then(() => { done = true })
      t.env.answers.z0.resolve({})
      t.env.answers.z1.resolve({})
      await settle()
      assert.equal(done, false)
      t.env.answers.z2.resolve({})
      await settle()
      assert.equal(done, true)
    })

    it('shares the limit between overlapping calls', async () => {
      const t = queueHarness({ concurrency: 4 })
      const first = t.check(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
      const second = t.check(['b1', 'b2', 'b3', 'b4', 'b5', 'b6'])
      assert.equal(t.env.outstanding, 4)
      await t.answerAll()
      await Promise.all([first, second])
      assert.equal(t.env.peak, 4)
      assert.deepEqual(t.env.requests, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6'])
    })

    it('checks a contract once while it is queued or being checked, and again later', async () => {
      const t = queueHarness({ concurrency: 4 })
      const resolved = []
      t.check(['a', 'b', 'a']).then(() => { resolved.push('first') })
      t.check(['b', 'c']).then(() => { resolved.push('second') })
      assert.deepEqual(t.env.requests, ['a', 'b', 'c'])
      t.env.answers.a.resolve({})
      await settle()
      assert.deepEqual(resolved, [])
      t.env.answers.b.resolve({})
      t.env.answers.c.resolve({})
      await settle()
      assert.deepEqual(resolved.sort(), ['first', 'second'])
      t.check(['a'])
      assert.deepEqual(t.env.requests, ['a', 'b', 'c', 'a'])
    })

    it('gives overlapping calls the same answer for a contract, without asking twice or exceeding the limit', async () => {
      const t = queueHarness({ concurrency: 2 })
      const first = t.check(['a', 'b', 'c'])
      const second = t.check(['b', 'd'])
      assert.deepEqual(t.env.requests, ['a', 'b'])
      t.env.answers.a.reject(new TypeError('Failed to fetch'))
      t.env.answers.b.reject(httpError(503))
      await t.answerAll()
      assert.deepEqual(await first, ['a', 'b'])
      assert.deepEqual(await second, ['b'])
      assert.deepEqual(t.env.requests, ['a', 'b', 'c', 'd'])
      assert.equal(t.env.peak, 2)
    })

    it('reports a contract aborted by a logout, not one it skips', async () => {
      const t = queueHarness({ concurrency: 2 })
      const checked = t.check(['a', 'b', 'c'])
      t.env.loggingOut = true
      t.env.answers.a.reject(new DOMException('aborted', 'AbortError'))
      t.env.answers.b.resolve({})
      assert.deepEqual(await checked, ['a'])
      assert.deepEqual(t.env.requests, ['a', 'b'])
    })

    it('stops checking once a logout starts, and still resolves', async () => {
      const t = queueHarness({ concurrency: 4 })
      let done = false
      t.check(ids(6)).then(() => { done = true })
      assert.deepEqual(t.env.requests, ids(4))
      t.env.loggingOut = true
      // Like `chelonia/reset` aborting the requests in flight, one of them
      // answered with a 410 first
      t.env.answers.z0.reject(httpError(410))
      for (const id of ['z1', 'z2', 'z3']) t.env.answers[id].reject(new DOMException('aborted', 'AbortError'))
      await settle()
      assert.deepEqual(t.env.requests, ids(4))
      assert.deepEqual(t.env.deleted, [])
      assert.equal(done, true)
    })

    it('keeps checking the others while a request never answers', async () => {
      const t = queueHarness({ concurrency: 4 })
      t.check(ids(10))
      await t.answerAll(['z0'])
      assert.deepEqual(t.env.requests, ids(10))
      assert.equal(t.env.outstanding, 1)
    })

    it('counts the removal of a deleted contract toward the limit', async () => {
      const removal = deferred()
      const t = queueHarness({ concurrency: 1, onDeleted: () => removal.promise })
      const checked = t.check(['zGone', 'zNext'])
      t.env.answers.zGone.reject(httpError(410))
      await settle()
      assert.deepEqual(t.env.deleted, [['zGone', { confirmed: true }]])
      assert.deepEqual(t.env.requests, ['zGone'])
      removal.resolve()
      await settle()
      assert.deepEqual(t.env.requests, ['zGone', 'zNext'])
      t.env.answers.zNext.resolve({})
      await checked
    })

    for (const concurrency of [0, -3, NaN, 1.7]) {
      it(`checks one contract at a time with a concurrency of ${concurrency}`, () => {
        const t = queueHarness({ concurrency })
        t.check(ids(3))
        assert.deepEqual(t.env.requests, ['z0'])
      })
    }

    it("drops the queued contracts and reports them if it can't tell whether a logout is in progress", async () => {
      let calls = 0
      const t = queueHarness({
        concurrency: 1,
        // The call itself and the first check can tell; then it throws
        isLoggingOut: () => {
          calls++
          if (calls > 2) throw new Error('no state')
          return false
        }
      })
      let unclear = null
      t.check(['a', 'b', 'c']).then((ids) => { unclear = ids })
      assert.deepEqual(t.env.requests, ['a'])
      t.env.answers.a.resolve({})
      await settle()
      assert.deepEqual(t.env.requests, ['a'])
      assert.deepEqual(unclear, ['b', 'c'])
      assert.equal(warnings().filter(message => message.startsWith('[connection] Error checking whether a logout is in progress')).length, 1)
    })

    it("reports the contracts without asking the server if it can't tell whether a logout is in progress when called", async () => {
      const t = queueHarness({ isLoggingOut: () => { throw new Error('no state') } })
      const checked = t.check(['a', 'b', 'a'])
      assert.deepEqual(t.env.requests, [])
      assert.deepEqual(await checked, ['a', 'b'])
      assert.equal(warnings().filter(message => message.startsWith('[connection] Error checking whether a logout is in progress')).length, 1)
    })
  })
})
