'use strict'

import { CHATROOM_ATTACHMENT_TYPES } from '@model/contracts/shared/constants.js'
import { getFileType } from '@view-utils/filters.ts'

// Display order of attachment types (in SendArea.vue gallery): videos -> images -> audio -> non-media files.
const ATTACHMENT_TYPE_PRIORITY = {
  [CHATROOM_ATTACHMENT_TYPES.VIDEO]: 0,
  [CHATROOM_ATTACHMENT_TYPES.IMAGE]: 1,
  [CHATROOM_ATTACHMENT_TYPES.AUDIO]: 2,
  [CHATROOM_ATTACHMENT_TYPES.NON_MEDIA]: 3
}

// Returns a new array sorted so that the media types come first. The given list is not mutated.
export function sortAttachmentsByType (list: Array<Record<string, any>>): Array<Record<string, any>> {
  return [...list].sort((a, b) =>
    ATTACHMENT_TYPE_PRIORITY[getFileType(a.mimeType)] - ATTACHMENT_TYPE_PRIORITY[getFileType(b.mimeType)]
  )
}
