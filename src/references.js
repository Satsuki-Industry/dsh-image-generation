/** Collect the newest conversation image references, returning them oldest-first. */
export function collectRecentImageRefs(messages, count) {
  const newestFirst = []
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const content = messages[messageIndex]?.content
    if (!Array.isArray(content)) continue
    for (let blockIndex = content.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = content[blockIndex]
      if (block?.type !== 'image' || block.offloaded === true || !block.attachment) continue
      newestFirst.push(block.attachment)
    }
  }
  if (newestFirst.length < count) {
    throw new Error(`requested the last ${count} conversation image${count === 1 ? '' : 's'}, but only ${newestFirst.length} were available`)
  }
  return newestFirst.slice(0, count).reverse()
}
