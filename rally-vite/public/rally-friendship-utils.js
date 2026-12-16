function groupRallyFriendships(friendships, currentUserId) {
  const groups = {
    accepted: [],
    incoming: [],
    outgoing: [],
  }

  for (const friendship of friendships || []) {
    const status = String(friendship.status || '').toLowerCase()
    if (status === 'accepted') {
      groups.accepted.push(friendship)
    } else if (status === 'pending') {
      const direction = friendship.requested_by === currentUserId
        ? 'outgoing'
        : 'incoming'
      groups[direction].push(friendship)
    }
  }

  return groups
}

globalThis.rallyFriendshipUtils = { groupRallyFriendships }
