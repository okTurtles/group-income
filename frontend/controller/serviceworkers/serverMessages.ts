'use strict'

// Messages from the server itself to the user, like the warning that their
// credits are running out. The server has no key to encrypt them with, so
// unlike what comes from other users, they are plain JSON. See
// https://github.com/okTurtles/libcheloniajs/blob/main/docs/server-messages.md
//
// Each one comes over pubsub and, if the user has push notifications on, over
// web push too (`push.ts`). Either can be first, and over pubsub it can also
// come much later, the next time the app connects.

import { PUBSUB_SERVER_MESSAGE } from '@chelonia/lib/pubsub'
import type { ServerMessage } from '@chelonia/lib/pubsub'
import { DAYS_MILLIS } from '@model/contracts/shared/time.ts'
import type { Notification } from '@model/notifications/types.ts'
import { age } from '@model/notifications/utils.ts'
import sbp from '@sbp/sbp'
import { deepEqualJSONType } from 'turtledash'

// Both ways, since `deepEqualJSONType` only looks at the keys of the first one
const isSameMessage = (a: unknown, b: unknown): boolean => deepEqualJSONType(a, b) && deepEqualJSONType(b, a)

// Adds the message to the user's notifications, which also shows it natively,
// and returns its notification. That's the one already there if the same
// message came within the last day. The server repeats the credit warning over
// two weeks, days apart, and each of those is a new one. Messages have no ID or
// date, so one that comes over pubsub more than a day after its push looks like
// a new one too, and is shown again: better than missing a warning. Called once
// Chelonia is set up, which waits for the translations (`setupChelonia.ts`).
export const addServerMessage = (message: ServerMessage): Notification | undefined => {
  // For whoever is logged in now, and for nobody once they have logged out
  const rootState = sbp('chelonia/rootState')
  if (!rootState.loggedIn) return
  const find = (): Notification | undefined => rootState.notifications.items.find((item: Notification) =>
    item.type === 'SERVER_MESSAGE' &&
    age(item) < DAYS_MILLIS &&
    isSameMessage(item.data?.message, message)
  )
  if (!find()) {
    sbp('gi.notifications/emit', 'SERVER_MESSAGE', {
      message,
      // Makes each day's warning a different notification, and the same one on
      // all of the user's devices, so reading it on one marks it as read on the
      // others
      date: new Date(sbp('chelonia/time')).toISOString().slice(0, 10)
    })
  }
  return find()
}

sbp('okTurtles.events/on', PUBSUB_SERVER_MESSAGE, (_client: unknown, message: ServerMessage) => {
  try {
    addServerMessage(message)
  } catch (e) {
    console.error('[serverMessages] Error adding a server message', e)
  }
})
