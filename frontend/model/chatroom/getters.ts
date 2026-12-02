'use strict'

import { merge, union } from 'turtledash'
import {
  CHATROOM_PRIVACY_LEVEL, GLOBAL_NOTIFICATION_SETTINGS_KEY, GLOBAL_MESSAGE_NOTIFY_SETTINGS
} from '@model/contracts/shared/constants.js'
import { KV_KEYS, GLOBAL_DASHBOARD_KEY } from '~/frontend/utils/constants.ts'

const getters: { [x: string]: (state: Record<string, any>, getters: { [x: string]: any }, rootState: Record<string, any>) => any } = {
  currentChatRoomId (state, getters, rootState) {
    const key = rootState.isInGlobalDashboard ? GLOBAL_DASHBOARD_KEY : rootState.currentGroupId
    return state.currentChatRoomIDs[key] || null
  },
  currentChatRoomState (state, getters, rootState) {
    return rootState[getters.currentChatRoomId] || {} // avoid "undefined" vue errors at inoportune times
  },
  chatNotificationSettings (state) {
    return Object.assign({
      [GLOBAL_NOTIFICATION_SETTINGS_KEY]: {
        // This is the initial value of the global notification settings and it is placed here
        // for when user hasn't set their own global notification settings yet, in which case
        // `state.chatNotificationSettings` doesn't have the `GLOBAL_NOTIFICATION_SETTINGS_KEY` key yet.
        // Once user sets their own global settings in the user-settings page, they will be stored in 'state.chatNotificationSettings'
        // with the key 'GLOBAL_NOTIFICATION_SETTINGS_KEY', and this initial value will be overridden.
        messageNotification: GLOBAL_MESSAGE_NOTIFY_SETTINGS.ALL_MESSAGES,
        messageSound: GLOBAL_MESSAGE_NOTIFY_SETTINGS.DM_AND_MENTIONS
      }
    }, state.chatNotificationSettings || {})
  },
  ourUnreadMessages (state, getters, rootState) {
    const identityContractID = rootState.loggedIn?.identityContractID
    if (!identityContractID) return {}
    return rootState._kv?.[identityContractID]?.[KV_KEYS.UNREAD_MESSAGES]?.value ?? {}
  },
  allDirectMessagesDetails (state, getters, rootState) {
    const details = {}

    for (const chatRoomID of Object.keys(getters.ourDirectMessages)) {
      const chatRoomState = rootState[chatRoomID]
      const directMessageSettings = getters.ourDirectMessages[chatRoomID]
      const myIdentityId = getters.ourIdentityContractId

      if (!chatRoomState ||
        !directMessageSettings.visible ||
        // NOTE: skip DMs whose chatroom contracts are not synced yet
        !getters.isJoinedChatRoom(chatRoomID, myIdentityId)) {
        continue
      }

      // NOTE: direct messages should be filtered to the ones which are visible and of active group members
      // Explicitly don't filter out on `hasLeft` attribute, so that DMs can
      // still show all participants, past and present.
      const members = Object.keys(chatRoomState.members)
      const isDMToMyself = members.length === 1 && members[0] === myIdentityId
      const partners = members
        .filter(memberID => memberID !== myIdentityId)
        .sort((p1, p2) => {
          const p1JoinedDate = new Date(chatRoomState.members[p1].joinedDate).getTime()
          const p2JoinedDate = new Date(chatRoomState.members[p2].joinedDate).getTime()
          return p1JoinedDate - p2JoinedDate
        })
      // NOTE: lastJoinedParter is chatroom member who has joined the chatroom for the last time.
      //       His profile picture can be used as the picture of the direct message
      //       possibly with the badge of the number of partners.
      const lastJoinedPartner = isDMToMyself ? myIdentityId : partners[partners.length - 1]
      const lastMsgTimeStamp = chatRoomState.messages?.length > 0
        ? new Date(chatRoomState.messages[chatRoomState.messages.length - 1].datetime).getTime()
        : 0
      const memberJoinedDates = Object.values(chatRoomState.members || {})
        .map((member: any) => member?.joinedDate)
        .filter(Boolean)
      const createdDate = memberJoinedDates.length > 0
        ? memberJoinedDates.sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0]
        : null
      const createdTimeStamp = createdDate ? new Date(createdDate).getTime() : 0

      details[chatRoomID] = {
        ...directMessageSettings,
        members,
        partners: partners.map(memberID => ({
          contractID: memberID,
          username: getters.usernameFromID(memberID),
          displayName: getters.userDisplayNameFromID(memberID)
        })),
        lastJoinedPartner,
        // TODO: The UI should display display names, usernames and (in the future)
        // identity contract IDs differently in some way (e.g., font, font size,
        // prefix (@), etc.) to make it impossible (or at least obvious) to impersonate
        // users (e.g., 'user1' changing their display name to 'user2')
        title: isDMToMyself
          ? getters.userDisplayNameFromID(myIdentityId)
          : partners.map(cID => getters.userDisplayNameFromID(cID)).join(', '),
        createdTimeStamp,
        lastMsgTimeStamp,
        picture: getters.ourContactProfilesById[lastJoinedPartner]?.picture,
        isDMToMyself // Can be useful when certain things in UI are meant only for 'DM to myself'
      }
    }

    return details
  },
  hasNewDirectMessages (state, getters) {
    const allDMIds = Object.entries(getters.ourDirectMessages)
      .filter(([, settings]: [string, any]) => settings.visible)
      .map(([chatRoomID]) => chatRoomID)

    return allDMIds.some(chatRoomID => getters.ourUnreadMessages[chatRoomID]?.unreadMessages?.length > 0)
  },
  directMessagesByGroup (state, getters, rootState) {
    return groupID => {
      const currentGroupDirectMessagesDetails = {}

      if (!groupID) {
        // NOTE: groupID could be null before finish syncing group contracts
        return currentGroupDirectMessagesDetails
      }

      for (const entry of Object.entries(getters.allDirectMessagesDetails)) {
        const [chatRoomID, directMessageDetails]: [string, any] = entry
        const { partners, isDMToMyself } = directMessageDetails
        // The following line ensured that DMs for former members were hidden.
        // Until the DM global dashboard is implemented, this check has been
        // replaced with a check for all members (past and present), so that
        // a conversation doesn't suddenly become inaccessible.
        // // const hasActiveMember = partners.some(memberID => Object.keys(getters.profilesByGroup(groupID)).includes(memberID))
        const hasActiveMember = partners.some(partner => !!rootState[groupID]?.profiles?.[partner.contractID])
        if (isDMToMyself || hasActiveMember) {
          currentGroupDirectMessagesDetails[chatRoomID] = directMessageDetails
        }
      }

      return currentGroupDirectMessagesDetails
    }
  },
  ourGroupDirectMessages (state, getters, rootState) {
    return getters.directMessagesByGroup(rootState.currentGroupId)
  },
  // NOTE: this getter is used to find the ID of the direct message in the current group
  //       with the name[s] of partner[s]. Normally it's more useful to find direct message
  //       by the partners instead of contractID
  ourGroupDirectMessageFromUserIds (state, getters, rootState) {
    return (partners) => { // NOTE: string | string[]
      if (typeof partners === 'string') {
        partners = [partners]
      }

      const shouldFindDMToMyself = partners.length === 1 && partners[0] === rootState.loggedIn.identityContractID
      const currentGroupDirectMessages = getters.ourGroupDirectMessages
      return Object.keys(currentGroupDirectMessages).find(chatRoomID => {
        const chatRoomSettings = currentGroupDirectMessages[chatRoomID]

        if (shouldFindDMToMyself) return chatRoomSettings.isDMToMyself
        else {
          const cPartners = chatRoomSettings.partners.map(partner => partner.contractID)
          return cPartners.length === partners.length && union(cPartners, partners as string[]).length === partners.length
        }
      })
    }
  },
  isGroupDirectMessage (state, getters) {
    // NOTE: identity contract could not be synced at the time of calling this getter
    return chatRoomID => !!getters.ourGroupDirectMessages[chatRoomID || getters.currentChatRoomId]
  },
  isDirectMessage (state, getters) {
    // NOTE: identity contract could not be synced at the time of calling this getter
    return chatRoomID => !!getters.ourDirectMessages[chatRoomID || getters.currentChatRoomId]
  },
  isGroupDirectMessageToMyself (state, getters) {
    return chatRoomID => {
      const chatRoomSettings = getters.ourGroupDirectMessages[chatRoomID || getters.currentChatRoomId]
      return !!chatRoomSettings && chatRoomSettings?.isDMToMyself
    }
  },
  isJoinedChatRoom (state, getters, rootState) {
    return (chatRoomID: string, memberID?: string) => {
      return getters.isJoinedChatRoomForChatRoom(rootState[chatRoomID], memberID)
    }
  },
  chatRoomActiveMemberIds (state, getters) {
    return getters.chatRoomActiveMemberIdsForChatRoom(getters.currentChatRoomState)
  },
  currentChatVm (state, getters, rootState) {
    return rootState?.[getters.currentChatRoomId]?._vm || null
  },
  currentChatRoomScrollPosition (state, getters) {
    return state.chatRoomScrollPosition?.[getters.currentChatRoomId] // undefined means to the latest
  },
  currentChatRoomReadUntil (state, getters) {
    // NOTE: Optional Chaining (?) is necessary when user viewing the chatroom which he is not part of
    return getters.ourUnreadMessages[getters.currentChatRoomId]?.readUntil // undefined means to the latest
  },
  chatRoomUnreadMessages (state, getters) {
    return (chatRoomID: string) => {
      // NOTE: Optional Chaining (?) is necessary when user tries to get mentions of the chatroom which he is not part of
      return getters.ourUnreadMessages[chatRoomID]?.unreadMessages || []
    }
  },
  isChatRoomManuallyMarkedUnread (state, getters) {
    return (chatroomID: string) => {
      return Boolean(getters.ourUnreadMessages[chatroomID || getters.currentChatRoomId]?.readUntil?.isManuallyMarked)
    }
  },
  groupUnreadMessages (state, getters, rootState) {
    return (groupID: string) => {
      const isGroupDirectMessage = cID => Object.keys(getters.directMessagesByGroup(groupID)).includes(cID)
      const isGroupChatroom = cID => Object.keys(rootState[groupID]?.chatRooms || {}).includes(cID)
      return Object.keys(getters.ourUnreadMessages)
        .filter(cID => isGroupDirectMessage(cID) || isGroupChatroom(cID))
        .map(cID => getters.ourUnreadMessages[cID].unreadMessages.length)
        .reduce((sum, n) => sum + n, 0)
    }
  },
  groupIdFromChatRoomId (state, getters, rootState) {
    return (chatRoomID: string) => Object.keys(rootState.contracts)
      .find(cId => rootState.contracts[cId]?.type === 'gi.contracts/group' &&
        Object.keys(rootState[cId].chatRooms).includes(chatRoomID))
  },
  chatRoomsInDetail (state, getters, rootState) {
    const chatRoomsInDetail = merge({}, getters.groupChatRooms)
    const myIdentityId = rootState.loggedIn.identityContractID
    for (const contractID in chatRoomsInDetail) {
      const chatRoom = rootState[contractID]
      if (chatRoom?.attributes && getters.isJoinedChatRoom(contractID, myIdentityId)) {
        chatRoomsInDetail[contractID] = {
          ...chatRoom.attributes,
          id: contractID,
          unreadMessagesCount: getters.chatRoomUnreadMessages(contractID).length,
          joined: true
        }
      } else {
        const { name, privacyLevel } = chatRoomsInDetail[contractID]
        chatRoomsInDetail[contractID] = { id: contractID, name, privacyLevel, joined: false }
      }
    }
    return chatRoomsInDetail
  },
  mentionableChatroomsInDetails (state, getters) {
    // NOTE: Channel types a user can mention
    //       1. All public/group channels (regardless of whether joined or not).
    //       2. A private channel that he/she has joined.
    return Object.values(getters.chatRoomsInDetail).filter(
      (details: any) => [CHATROOM_PRIVACY_LEVEL.GROUP, CHATROOM_PRIVACY_LEVEL.PUBLIC].includes(details.privacyLevel) ||
      (details.privacyLevel === CHATROOM_PRIVACY_LEVEL.PRIVATE && details.joined)
    )
  },
  getChatroomNameById (state, getters, rootState) {
    return chatRoomID => {
      // getters.chatRoomsInDetail here will throw in dev environment when this getter is called in SW context
      // due to getters.chatRoomsInDetail having to access currentGroupState getter internally (refer to 'currentGroupState' getter definition in 'model/getters.js')
      const details = process.env.NODE_ENV === 'development' && typeof window === 'undefined' ? null : getters.chatRoomsInDetail[chatRoomID]
      if (details) return details.name

      const chatroomState = rootState[chatRoomID]
      return chatroomState?.attributes?.name || null
    }
  },
  chatRoomMembersInSort (state, getters) {
    return getters.groupMembersSorted
      .map(member => ({ contractID: member.contractID, username: member.username, displayName: member.displayName }))
      .filter(member => !!getters.chatRoomMembers[member.contractID]) || []
  }
}

export default getters
