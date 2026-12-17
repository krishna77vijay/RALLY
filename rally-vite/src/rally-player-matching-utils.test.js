import test from 'node:test'
import assert from 'node:assert/strict'
import '../public/rally-player-matching-utils.js'

const { scorePlayerMatch, rankPlayers } = globalThis.rallyPlayerMatchingUtils

test('calculates a transparent player match score', () => {
  const result = scorePlayerMatch(
    {
      sports: ['Badminton', 'Tennis'],
      skillLevel: 'Intermediate',
      preferredDays: ['Weekend'],
      availability: ['Morning'],
      gameType: 'Casual',
      location: 'Velachery',
    },
    {
      sports: ['Badminton'],
      skillLevel: 'Intermediate',
      preferredDays: ['Weekend'],
      availability: ['Morning'],
      gameType: 'Casual',
      location: 'Velachery',
    },
  )

  assert.equal(result.score, 78)
  assert.deepEqual(result.reasons, [
    '1 shared sport',
    'compatible skill level',
    'overlapping playing days',
    'overlapping availability',
    'same preferred game type',
    'same preferred area',
  ])
})

test('ranks best compatible players first', () => {
  const target = { sports: ['Football'], skillLevel: 'Intermediate', preferredDays: ['Weekend'], availability: [], gameType: 'Casual', location: 'Adyar' }
  const ranked = rankPlayers([
    { id: 'low', sports: ['Cricket'], skillLevel: 'Advanced', preferredDays: [], availability: [], gameType: 'Training', location: '' },
    { id: 'high', sports: ['Football'], skillLevel: 'Intermediate', preferredDays: ['Weekend'], availability: ['Morning'], gameType: 'Casual', location: 'Adyar' },
  ], target)

  assert.equal(ranked[0].player.id, 'high')
  assert.ok(ranked[0].match.score > ranked[1].match.score)
})
