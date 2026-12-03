'use strict'

// Helpers for editing a chatroom message's attachments.
// Used by the chatroom contract ('gi.contracts/chatroom/editMessage'), so they get bundled into the pinned contracts.
// See ./README.md before modifying them.

type AttachmentWithCid = { downloadData: { manifestCid: string } }

// Returns the manifestCids of the attachments in `oldAttachments` that are no longer in `newAttachments`.
export function getRemovedAttachmentCids (
  oldAttachments: AttachmentWithCid[] = [],
  newAttachments: AttachmentWithCid[] = []
): string[] {
  const newCids = new Set(newAttachments.map(attachment => attachment.downloadData.manifestCid))

  return oldAttachments
    .map(attachment => attachment.downloadData.manifestCid)
    .filter(cid => !newCids.has(cid))
}

// Returns true if two or more attachments share the same manifestCid.
export function hasDuplicateAttachmentCids (attachments: AttachmentWithCid[] = []): boolean {
  const cids = attachments.map(attachment => attachment.downloadData.manifestCid)

  return new Set(cids).size !== cids.length
}
