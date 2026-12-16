export const VENUE_SPORTS = [
  'Any sport',
  'Basketball',
  'Football',
  'Cricket',
  'Tennis',
  'Volleyball',
  'Badminton',
  'Running',
  'Table tennis',
  'Multi-sport',
]

export function normalizeVenueName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

export function haversineKm(origin, destination) {
  if (!origin || !destination) return null
  const lat1 = Number(origin.latitude)
  const lon1 = Number(origin.longitude)
  const lat2 = Number(destination.latitude)
  const lon2 = Number(destination.longitude)
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null
  const radians = (degrees) => degrees * Math.PI / 180
  const deltaLat = radians(lat2 - lat1)
  const deltaLon = radians(lon2 - lon1)
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(radians(lat1)) *
      Math.cos(radians(lat2)) *
      Math.sin(deltaLon / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)))
}

export function venueDuplicateKey(venue) {
  const name = normalizeVenueName(venue.name)
  if (!name) return ''
  if (Number.isFinite(venue.latitude) && Number.isFinite(venue.longitude)) {
    const lat = venue.latitude.toFixed(3)
    const lon = venue.longitude.toFixed(3)
    return `${name}|${lat}|${lon}`
  }
  return `${name}|${normalizeVenueName(venue.address)}`
}

export function deduplicateVenues(venues) {
  const seen = new Set()
  return (Array.isArray(venues) ? venues : []).filter((venue) => {
    const key = venueDuplicateKey(venue)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function filterAndSortVenues(venues, options = {}) {
  const origin = options.origin
  const radiusKm = Number(options.radiusKm) || 25
  const sport = String(options.sport || 'Any sport')
  const sort = String(options.sort || 'distance')

  const prepared = deduplicateVenues(venues).map((venue) => {
    const distanceKm =
      origin && Number.isFinite(venue.latitude) && Number.isFinite(venue.longitude)
        ? haversineKm(origin, venue)
        : null
    const sports = Array.isArray(venue.sports) ? venue.sports : []
    return { ...venue, distanceKm }
  }).filter((venue) => {
    if (sport !== 'Any sport') {
      const sportMatches = venue.sports?.some(
        (item) => item.toLowerCase() === sport.toLowerCase(),
      )
      const nameMatches = normalizeVenueName(venue.name).includes(
        normalizeVenueName(sport),
      )
      if (!sportMatches && !nameMatches) return false
    }
    return venue.distanceKm === null || venue.distanceKm <= radiusKm
  })

  return prepared.sort((left, right) => {
    if (sort === 'relevance') {
      return (right.relevance || 0) - (left.relevance || 0)
    }
    if (left.distanceKm === null) return 1
    if (right.distanceKm === null) return -1
    return left.distanceKm - right.distanceKm
  })
}
