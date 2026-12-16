import test from 'node:test'
import assert from 'node:assert/strict'
import '../public/rally-friendship-utils.js'

const { groupRallyFriendships } = globalThis.rallyFriendshipUtils

test('friendship groups include sent requests separately from incoming requests', () => {
  const currentUserId = 'player-1'
  const sentRequest = { id: 'sent', status: 'pending', requested_by: currentUserId }
  const incomingRequest = { id: 'incoming', status: 'pending', requested_by: 'player-2' }
  const acceptedFriend = { id: 'friend', status: 'accepted', requested_by: 'player-1' }
  const declinedRequest = { id: 'declined', status: 'declined', requested_by: currentUserId }

  const groups = groupRallyFriendships(
    [sentRequest, incomingRequest, acceptedFriend, declinedRequest],
    currentUserId,
  )

  assert.deepEqual(groups, {
    accepted: [acceptedFriend],
    incoming: [incomingRequest],
    outgoing: [sentRequest],
  })
})
