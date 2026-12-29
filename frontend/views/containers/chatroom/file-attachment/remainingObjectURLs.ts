type Attachment = { downloadData?: { manifestCid: string } }

// The object URLs of the attachments left after some were deleted. Each URL is matched to its attachment
// by index, so one that isn't loaded yet must keep its place in the list, as ''.
export function remainingObjectURLs (fromList: Attachment[], toList: Attachment[], fromURLs: string[]): string[] {
  const urlMapping: Record<string, string> = {}

  fromList.forEach((attachment, index) => {
    if (attachment.downloadData) {
      urlMapping[attachment.downloadData.manifestCid] = fromURLs[index]
    }
  })
  return toList.map(attachment => attachment.downloadData ? urlMapping[attachment.downloadData.manifestCid] : '')
}
