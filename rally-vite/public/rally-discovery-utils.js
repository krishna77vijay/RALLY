function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function matchesRallyTimeOfDay(value, timeOfDay) {
  if (timeOfDay === 'all') return true
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const hour = date.getHours()
  if (timeOfDay === 'morning') return hour >= 5 && hour < 12
  if (timeOfDay === 'afternoon') return hour >= 12 && hour < 17
  if (timeOfDay === 'evening') return hour >= 17 && hour < 22
  return hour >= 22 || hour < 5
}

function matchesRallyWhen(value, when, now = new Date()) {
  if (!when || when === 'all') return true
  const gameDate = localDateKey(value)
  if (!gameDate) return false
  const today = localDateKey(now)
  if (when === 'today') return gameDate === today

  const tomorrowDate = new Date(now)
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  if (when === 'tomorrow') return gameDate === localDateKey(tomorrowDate)

  if (when === 'weekend') {
    const saturday = new Date(now)
    if (saturday.getDay() === 0) {
      return gameDate === today
    }
    saturday.setDate(saturday.getDate() + (6 - saturday.getDay()))
    const sunday = new Date(saturday)
    sunday.setDate(sunday.getDate() + 1)
    return gameDate >= localDateKey(saturday) && gameDate <= localDateKey(sunday)
  }
  return true
}

function filterAndSortRallyGames(games, filters, nearbyDistances = new Map(), now = new Date()) {
  const normalizedSearch = String(filters.search || '').trim().toLowerCase()
  const searchTerms = normalizedSearch.split(/\s+/).filter(Boolean)
  const minimumSpots = Number(filters.minimumSpots) || 0
  const results = games.filter((game) => {
    if (filters.sport && filters.sport !== 'all' && game.sport !== filters.sport) return false
    if (filters.skill && filters.skill !== 'all' && game.skill !== filters.skill) return false
    if (
      filters.venueType &&
      filters.venueType !== 'all' &&
      game.venueType !== filters.venueType
    ) return false
    if (filters.date && localDateKey(game.startsAt) !== filters.date) return false
    if (!matchesRallyWhen(game.startsAt, filters.when, now)) return false
    if (!matchesRallyTimeOfDay(game.startsAt, filters.timeOfDay || 'all')) return false
    if (minimumSpots && Number(game.spots) < minimumSpots) return false
    if (searchTerms.length) {
      const searchable = [
        game.title,
        game.sport,
        game.desc,
        game.area,
        game.skill,
        game.venue,
        game.venueType,
      ].join(' ').toLowerCase()
      if (!searchTerms.every((term) => searchable.includes(term))) return false
    }
    return true
  })

  const sortBy = filters.sortBy || 'soonest'
  return results.sort((left, right) => {
    if (sortBy === 'nearest') {
      const leftDistance = nearbyDistances.get(String(left.id))
      const rightDistance = nearbyDistances.get(String(right.id))
      return (leftDistance ?? Number.POSITIVE_INFINITY) -
        (rightDistance ?? Number.POSITIVE_INFINITY)
    }
    if (sortBy === 'available') {
      return (Number(right.spots) || 0) - (Number(left.spots) || 0)
    }
    const leftStart = new Date(left.startsAt).getTime()
    const rightStart = new Date(right.startsAt).getTime()
    return (Number.isFinite(leftStart) ? leftStart : Number.POSITIVE_INFINITY) -
      (Number.isFinite(rightStart) ? rightStart : Number.POSITIVE_INFINITY)
  })
}

globalThis.rallyDiscoveryUtils = {
  filterAndSortRallyGames,
  localDateKey,
}
