import test from 'node:test'
import assert from 'node:assert/strict'
import '../public/rally-discovery-utils.js'

const { filterAndSortRallyGames } = globalThis.rallyDiscoveryUtils
const games = [
  {
    id: 'later',
    sport: 'Basketball',
    skill: 'Beginner',
    venueType: 'community_park',
    startsAt: '2026-12-12T18:00:00',
    spots: 4,
    title: 'Park hoops',
  },
  {
    id: 'soon',
    sport: 'Basketball',
    skill: 'Beginner',
    venueType: 'community_park',
    startsAt: '2026-12-12T09:00:00',
    spots: 1,
    title: 'Morning hoops',
  },
  {
    id: 'other-sport',
    sport: 'Football',
    skill: 'Beginner',
    venueType: 'community_park',
    startsAt: '2026-12-12T09:00:00',
    spots: 6,
    title: 'Morning match',
  },
  {
    id: 'other-venue',
    sport: 'Basketball',
    skill: 'Advanced',
    venueType: 'indoor_gym',
    startsAt: '2026-12-12T09:00:00',
    spots: 3,
    title: 'Gym hoops',
  },
]

test('discovery filters combine sport, skill, venue, date, time, spaces, and search', () => {
  const results = filterAndSortRallyGames(games, {
    sport: 'Basketball',
    skill: 'Beginner',
    venueType: 'community_park',
    date: '2026-12-12',
    timeOfDay: 'evening',
    minimumSpots: 2,
    search: 'park',
  })

  test('relative date filters combine with the other discovery filters', () => {
    const now = new Date(2026, 11, 8, 10)
    const today = new Date(now)
    const tomorrow = new Date(now)
    const saturday = new Date(now)
    today.setHours(18, 0, 0, 0)
    tomorrow.setDate(tomorrow.getDate() + 1)
    tomorrow.setHours(9, 0, 0, 0)
    saturday.setDate(saturday.getDate() + (6 - saturday.getDay()))
    saturday.setHours(12, 0, 0, 0)
    const dateGames = [
      { ...games[0], id: 'today', startsAt: today.toISOString() },
      { ...games[0], id: 'tomorrow', startsAt: tomorrow.toISOString() },
      { ...games[0], id: 'weekend', startsAt: saturday.toISOString() },
    ]

    assert.deepEqual(
      filterAndSortRallyGames(dateGames, {
        sport: 'Basketball',
        skill: 'Beginner',
        venueType: 'community_park',
        when: 'tomorrow',
        minimumSpots: 2,
      }, new Map(), now).map((game) => game.id),
      ['tomorrow'],
    )
    assert.deepEqual(
      filterAndSortRallyGames(dateGames, {
        sport: 'Basketball',
        skill: 'Beginner',
        venueType: 'community_park',
        when: 'weekend',
      }, new Map(), now).map((game) => game.id),
      ['weekend'],
    )
  })

  assert.deepEqual(results.map((game) => game.id), ['later'])
})

test('discovery sorting supports nearest, soonest, and most available spaces', () => {
  const filters = { sport: 'all', skill: 'all', venueType: 'all' }
  const distances = new Map([['later', 1], ['soon', 8]])

  assert.deepEqual(
    filterAndSortRallyGames(games, { ...filters, sortBy: 'nearest' }, distances)
      .slice(0, 2).map((game) => game.id),
    ['later', 'soon'],
  )
  assert.deepEqual(
    filterAndSortRallyGames(games, { ...filters, sortBy: 'soonest' })
      .slice(0, 2).map((game) => game.id),
    ['soon', 'other-sport'],
  )
  assert.deepEqual(
    filterAndSortRallyGames(games, { ...filters, sortBy: 'available' })
      .slice(0, 2).map((game) => game.id),
    ['other-sport', 'later'],
  )
})

test('multi-word search requires all terms while allowing relevant fields', () => {
  const results = filterAndSortRallyGames([
    { ...games[0], id: 'matching', title: 'Community Basketball', area: 'Adyar Park', venue: 'Riverside Court' },
    { ...games[0], id: 'partial', title: 'Community Football', area: 'Velachery Park', venue: 'Riverside Court' },
  ], {
    sport: 'all',
    skill: 'all',
    venueType: 'all',
    search: 'basketball adyar',
  })

  assert.deepEqual(results.map((game) => game.id), ['matching'])
})
