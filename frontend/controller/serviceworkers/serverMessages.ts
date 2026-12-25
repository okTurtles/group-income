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
import { callWithTimeout } from '../../utils/timers.ts'

const TRANSLATIONS_TIMEOUT = 5e3

// Adds the message to the user's notifications, which also shows it natively,
// and resolves to its notification. That's the one already there if the same
// message came within the last day. The server repeats the credit warning over
// two weeks, days apart, and each of those is a new one.
export const addServerMessage = async (message: ServerMessage): Promise<Notification | undefined> => {
  // It's for whoever is logged in now, and for nobody once they have logged
  // out, even if someone else has logged in while the translations loaded
  const identityContractID = sbp('chelonia/rootState').loggedIn?.identityContractID
  if (!identityContractID) return
  // A push can wake up the service worker, and its translations may not have
  // loaded yet. In English is better than not at all.
  await callWithTimeout(
    () => sbp('translations/init', navigator.language),
    TRANSLATIONS_TIMEOUT,
    'Timed out loading translations'
  ).catch((e) => {
    console.warn('[serverMessages] Showing a server message without translations', e)
  })
  const rootState = sbp('chelonia/rootState')
  if (rootState.loggedIn?.identityContractID !== identityContractID) return
  const find = (): Notification | undefined => rootState.notifications.items.find((item: Notification) =>
    item.type === 'SERVER_MESSAGE' &&
    age(item) < DAYS_MILLIS &&
    deepEqualJSONType(item.data?.message, message)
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
  addServerMessage(message).catch((e) => {
    console.error('[serverMessages] Error adding a server message', e)
  })
})
