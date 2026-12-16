const cache = new Map()
const CACHE_TTL_MS = 10 * 60 * 1000

const CHENNAI_BOUNDS = {
  north: 13.25,
  south: 12.75,
  west: 80.05,
  east: 80.35,
}

function getCached(key) {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.createdAt > CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  return entry.value
}

function setCached(key, value) {
  cache.set(key, { createdAt: Date.now(), value })
}

function isValidCoordinates(latitude, longitude) {
  return Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
}

function haversineKm(origin, destination) {
  const toRadians = (value) => value * Math.PI / 180
  const latDelta = toRadians(destination.latitude - origin.latitude)
  const lonDelta = toRadians(destination.longitude - origin.longitude)
  const lat1 = toRadians(origin.latitude)
  const lat2 = toRadians(destination.latitude)
  const a =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(lonDelta / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)))
}

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function getSportTags(sport) {
  const value = normalizeName(sport)
  const tags = {
    basketball: ['basketball'],
    football: ['soccer', 'football'],
    cricket: ['cricket'],
    tennis: ['tennis'],
    volleyball: ['volleyball'],
    badminton: ['badminton'],
    running: ['running', 'athletics', 'track'],
    'table tennis': ['table_tennis', 'table tennis'],
    'multi-sport': [],
  }
  return tags[value] || []
}

function inferSports(tags, name) {
  const combined = normalizeName([
    tags?.sport,
    tags?.['sport:indoor'],
    tags?.['sport:outdoor'],
    name,
  ].filter(Boolean).join(' '))
  const sports = []
  const mappings = [
    ['basketball', 'Basketball'],
    ['soccer', 'Football'],
    ['football', 'Football'],
    ['cricket', 'Cricket'],
    ['tennis', 'Tennis'],
    ['volleyball', 'Volleyball'],
    ['badminton', 'Badminton'],
    ['running', 'Running'],
    ['athletics', 'Running'],
    ['table_tennis', 'Table tennis'],
  ]
  mappings.forEach(([tag, label]) => {
    if (combined.includes(tag) && !sports.includes(label)) sports.push(label)
  })
  if (sports.length === 0 && /\bsports?\b|stadium|ground|club|complex|centre|center|arena/.test(combined)) {
    sports.push('Multi-sport')
  }
  return sports
}

function inferVenueType(tags) {
  const combined = normalizeName([
    tags?.leisure,
    tags?.amenity,
    tags?.building,
    tags?.indoor,
  ].filter(Boolean).join(' '))
  if (combined.includes('stadium') || combined.includes('sports_centre') ||
      combined.includes('sports centre') || combined.includes('sports hall')) {
    return 'Sports centre'
  }
  if (combined.includes('school') || combined.includes('college') || combined.includes('university')) {
    return 'School / college'
  }
  if (combined.includes('park') || combined.includes('pitch') || combined.includes('playground')) {
    return 'Community park / public court'
  }
  if (combined.includes('indoor') || combined.includes('yes')) return 'Indoor facility'
  return 'Sports facility'
}

function getElementLocation(element) {
  if (isValidCoordinates(Number(element.lat), Number(element.lon))) {
    return { latitude: Number(element.lat), longitude: Number(element.lon) }
  }
  if (element.center && isValidCoordinates(Number(element.center.lat), Number(element.center.lon))) {
    return { latitude: Number(element.center.lat), longitude: Number(element.center.lon) }
  }
  return null
}

async function geocodeNominatim(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('limit', '8')
  url.searchParams.set('countrycodes', 'in')
  const response = await fetch(url, {
    headers: {
      'User-Agent': process.env.NOMINATIM_USER_AGENT || 'RALLY-Sports-Discovery/1.0',
      Accept: 'application/json',
    },
  })
  if (!response.ok) throw new Error(`Location service returned ${response.status}`)
  const rows = await response.json()
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    name: row.name || row.display_name,
    label: row.display_name,
    address: row.display_name,
    latitude: Number(row.lat),
    longitude: Number(row.lon),
    confidence: 0.8,
    source: 'OpenStreetMap',
  })).filter((row) => isValidCoordinates(row.latitude, row.longitude))
}

async function geocodeGeoapify(query) {
  const key = process.env.GEOAPIFY_API_KEY
  if (!key) return []
  const url = new URL('https://api.geoapify.com/v1/geocode/search')
  url.searchParams.set('text', query)
  url.searchParams.set('limit', '8')
  url.searchParams.set('lang', 'en')
  url.searchParams.set('filter', `rect:${CHENNAI_BOUNDS.west},${CHENNAI_BOUNDS.south},${CHENNAI_BOUNDS.east},${CHENNAI_BOUNDS.north}`)
  url.searchParams.set('apiKey', key)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Geoapify returned ${response.status}`)
  const payload = await response.json()
  return (Array.isArray(payload.features) ? payload.features : []).map((feature) => {
    const properties = feature.properties || {}
    return {
      name: properties.name || properties.address_line1 || properties.formatted,
      label: properties.formatted,
      address: properties.formatted,
      latitude: Number(properties.lat),
      longitude: Number(properties.lon),
      confidence: Number(properties.rank?.confidence) || 0,
      source: 'Geoapify',
    }
  }).filter((row) => isValidCoordinates(row.latitude, row.longitude))
}

async function searchGeoapifyPlaces(origin, radiusKm, sport) {
  const key = process.env.GEOAPIFY_API_KEY
  if (!key) return []
  const categoryMap = {
    basketball: 'sport.basketball',
    football: 'sport.soccer',
    cricket: 'sport.cricket',
    tennis: 'sport.tennis',
    volleyball: 'sport.volleyball',
    badminton: 'sport.badminton',
    running: 'sport.athletics',
    'table tennis': 'sport.table_tennis',
  }
  const normalizedSport = normalizeName(sport)
  const category = categoryMap[normalizedSport] || 'sport'
  const url = new URL('https://api.geoapify.com/v2/places')
  url.searchParams.set('categories', category)
  url.searchParams.set('filter', `circle:${origin.longitude},${origin.latitude},${Math.round(radiusKm * 1000)}`)
  url.searchParams.set('bias', `proximity:${origin.longitude},${origin.latitude}`)
  url.searchParams.set('limit', '100')
  url.searchParams.set('lang', 'en')
  url.searchParams.set('apiKey', key)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Geoapify Places returned ${response.status}`)
  const payload = await response.json()
  return (Array.isArray(payload.features) ? payload.features : []).map((feature) => {
    const properties = feature.properties || {}
    const latitude = Number(properties.lat)
    const longitude = Number(properties.lon)
    if (!isValidCoordinates(latitude, longitude)) return null
    const distanceKm = haversineKm(origin, { latitude, longitude })
    const name = properties.name || properties.address_line1 || 'Sports facility'
    const categories = Array.isArray(properties.categories) ? properties.categories : []
    const sports = inferSports(
      { sport: categories.join(' ') },
      name,
    )
    return {
      id: `geoapify-${properties.place_id || `${latitude}-${longitude}`}`,
      name,
      address: properties.formatted || properties.address_line2 || '',
      latitude,
      longitude,
      distanceKm,
      sports: sports.length ? sports : ['Multi-sport'],
      venueType: 'Sports facility',
      website: typeof properties.website === 'string' ? properties.website : null,
      phone: typeof properties.contact?.phone === 'string' ? properties.contact.phone : null,
      openingHours: null,
      source: 'Geoapify',
      attribution: 'Geoapify and contributing data providers',
      relevance: normalizeName(name).includes(normalizedSport) ? 2 : 1,
    }
  }).filter(Boolean)
}

export async function geocodeVenue(query) {
  const clean = String(query || '').trim()
  if (clean.length < 3) throw new Error('Enter at least three characters.')
  const cacheKey = `geocode:${normalizeName(clean)}`
  const cached = getCached(cacheKey)
  if (cached) return cached

  let locations = []
  try {
    locations = await geocodeNominatim(clean)
  } catch (error) {
    console.error('RALLY Nominatim geocoding failed:', error.message)
  }
  if (locations.length === 0) {
    try {
      locations = await geocodeGeoapify(clean)
    } catch (error) {
      console.error('RALLY Geoapify fallback failed:', error.message)
    }
  }
  setCached(cacheKey, locations)
  return locations
}

async function searchOverpass(origin, radiusKm, sport, query) {
  const radius = Math.max(1000, Math.min(50000, Number(radiusKm) * 1000))
  const sportTags = getSportTags(sport)
  const sportFilters = sportTags.length
    ? sportTags.map((tag) => `nwr["sport"~"${tag}",i](around:${radius},${origin.latitude},${origin.longitude});`).join('')
    : 'nwr["leisure"~"sports_centre|pitch|stadium|track|fitness_centre"](around:' + radius + ',' + origin.latitude + ',' + origin.longitude + ');'
  const generalFilters = sportTags.length ? '' : `
      nwr["leisure"="sports_centre"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="pitch"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="stadium"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="track"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="fitness_centre"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="sports_hall"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="recreation_ground"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["leisure"="playground"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["club"="sport"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["amenity"="community_centre"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["amenity"="school"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["amenity"="college"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["amenity"="stadium"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["landuse"="recreation_ground"](around:${radius},${origin.latitude},${origin.longitude});
      nwr["amenity"="sports_centre"](around:${radius},${origin.latitude},${origin.longitude});
  `
  const overpassQuery = `
    [out:json][timeout:25];
    (
      ${sportFilters}
      ${generalFilters}
    );
    out center tags 500;
  `
  let payload = null
  let lastStatus = null
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ]
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': process.env.NOMINATIM_USER_AGENT || 'RALLY-Sports-Discovery/1.0',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ data: overpassQuery }),
      })
      lastStatus = response.status
      if (response.ok) {
        payload = await response.json()
        break
      }
    } catch (error) {
      console.error(`RALLY Overpass endpoint failed: ${endpoint}`, error.message)
    }
  }
  if (!payload) {
    throw new Error(`OpenStreetMap venue search is temporarily unavailable${lastStatus ? ` (${lastStatus})` : ''}. Try again or use manual venue entry.`)
  }
  const searchTerm = normalizeName(query)
  return (Array.isArray(payload.elements) ? payload.elements : []).map((element) => {
    const location = getElementLocation(element)
    if (!location) return null
    const tags = element.tags || {}
    const name = tags.name || tags['name:en'] || tags.brand || 'Public sports facility'
    const addressParts = [
      tags['addr:housename'],
      tags['addr:housenumber'],
      tags['addr:street'],
      tags['addr:suburb'],
      tags['addr:neighbourhood'],
      tags['addr:city'],
    ].filter(Boolean)
    const address = addressParts.length
      ? addressParts.join(', ')
      : tags['addr:full'] || tags['description'] || ''
    const distanceKm = haversineKm(origin, location)
    if (distanceKm > radiusKm) return null
    const sports = inferSports(tags, name)
    const requestedSport = normalizeName(sport)
    if (requestedSport && requestedSport !== 'any sport') {
      const desiredLabels = {
        basketball: 'Basketball',
        football: 'Football',
        cricket: 'Cricket',
        tennis: 'Tennis',
        volleyball: 'Volleyball',
        badminton: 'Badminton',
        running: 'Running',
        'table tennis': 'Table tennis',
        'multi-sport': 'Multi-sport',
      }
      const desired = desiredLabels[requestedSport]
      if (desired && !sports.includes(desired) &&
          !normalizeName(name).includes(requestedSport.replace(' ', '_')) &&
          !normalizeName(name).includes(requestedSport)) {
        return null
      }
    }
    const relevance =
      (searchTerm && normalizeName(name).includes(searchTerm) ? 3 : 0) +
      (tags.website ? 1 : 0) +
      (tags.phone ? 1 : 0)
    return {
      id: `osm-${element.type}-${element.id}`,
      name,
      address,
      latitude: location.latitude,
      longitude: location.longitude,
      distanceKm,
      sports,
      venueType: inferVenueType(tags),
      website: typeof tags.website === 'string' ? tags.website : null,
      phone: typeof tags.phone === 'string' ? tags.phone : null,
      openingHours: null,
      source: geoapifyRows.length ? 'OpenStreetMap + Geoapify' : 'OpenStreetMap',
      attribution: geoapifyRows.length
        ? '© OpenStreetMap contributors; Geoapify and contributing data providers'
        : '© OpenStreetMap contributors',
      relevance,
    }
  }).filter(Boolean)
}

function deduplicateVenues(venues) {
  const seen = new Set()
  return venues.filter((venue) => {
    const name = normalizeName(venue.name)
    const lat = Number(venue.latitude).toFixed(3)
    const lon = Number(venue.longitude).toFixed(3)
    const key = `${name}|${lat}|${lon}`
    if (!name || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export async function searchVenues({ query, sport, latitude, longitude, radiusKm, offset, limit }) {
  const cleanQuery = String(query || '').trim()
  if (cleanQuery.length < 2) throw new Error('Enter a location or venue name.')
  const radius = [5, 10, 25, 50].includes(Number(radiusKm)) ? Number(radiusKm) : 25
  const start = Math.max(0, Number(offset) || 0)
  const pageSize = Math.max(1, Math.min(50, Number(limit) || 20))
  const cacheKey = `search:${normalizeName(cleanQuery)}:${normalizeName(sport)}:${radius}:${start}:${pageSize}`
  const cached = getCached(cacheKey)
  if (cached) return cached

  let origin
  const locations = await geocodeVenue(cleanQuery)
  if (locations.length) origin = locations[0]
  if (!origin && isValidCoordinates(Number(latitude), Number(longitude))) {
    origin = { latitude: Number(latitude), longitude: Number(longitude) }
  }
  if (!origin) throw new Error('No matching location found. Try a Chennai area or neighbourhood.')

  const [osmRows, geoapifyRows] = await Promise.all([
    searchOverpass(origin, radius, sport, cleanQuery),
    searchGeoapifyPlaces(origin, radius, sport).catch((error) => {
      console.error('RALLY Geoapify Places fallback failed:', error.message)
      return []
    }),
  ])
  let venues = deduplicateVenues([...osmRows, ...geoapifyRows])
  venues.sort((left, right) =>
    (right.relevance - left.relevance) || (left.distanceKm - right.distanceKm),
  )
  const paged = venues.slice(start, start + pageSize)
  const result = {
    origin: { latitude: origin.latitude, longitude: origin.longitude, label: origin.label || cleanQuery },
    results: paged,
    total: venues.length,
    offset: start,
    limit: pageSize,
    source: 'OpenStreetMap',
    attribution: '© OpenStreetMap contributors',
  }
  setCached(cacheKey, result)
  return result
}

export default async function handler(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    const action = url.searchParams.get('action') || 'search'
    if (action === 'geocode') {
      const results = await geocodeVenue(url.searchParams.get('q') || '')
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ results }))
      return
    }
    const data = await searchVenues({
      query: url.searchParams.get('q') || '',
      sport: url.searchParams.get('sport') || 'Any sport',
      latitude: url.searchParams.get('latitude'),
      longitude: url.searchParams.get('longitude'),
      radiusKm: url.searchParams.get('radiusKm') || 25,
      offset: url.searchParams.get('offset') || 0,
      limit: url.searchParams.get('limit') || 20,
    })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  } catch (error) {
    res.statusCode = error.message?.includes('No matching') ? 404 : 502
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: error.message || 'Venue search is unavailable.' }))
  }
}
