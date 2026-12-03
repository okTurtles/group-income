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
// Used with the deprioritizeMediaWithoutURL option: media that has no object URL goes after the non-media files.
const MEDIA_WITHOUT_URL_PRIORITY = 4

// Returns a new array sorted so that the media types come first. The given list is not mutated.
// If deprioritizeMediaWithoutURL is true, media attachments without an object URL (`url`) are placed last.
export function sortAttachmentsByType (
  list: Array<Record<string, any>>,
  deprioritizeMediaWithoutURL = false
): Array<Record<string, any>> {
  const getPriority = (attachment: Record<string, any>): number => {
    const fileType = getFileType(attachment.mimeType)

    if (deprioritizeMediaWithoutURL && fileType !== CHATROOM_ATTACHMENT_TYPES.NON_MEDIA && !attachment.url) {
      return MEDIA_WITHOUT_URL_PRIORITY
    }
    return ATTACHMENT_TYPE_PRIORITY[fileType]
  }

  return [...list].sort((a, b) => getPriority(a) - getPriority(b))
}
