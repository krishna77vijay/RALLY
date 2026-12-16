import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deduplicateVenues,
  filterAndSortVenues,
  haversineKm,
  normalizeVenueName,
} from './rally-venue-search-utils.js'

test('normalizes venue names for duplicate detection', () => {
  assert.equal(normalizeVenueName('  Pallikaranai  Sports-Centre '), 'pallikaranai sports centre')
})

test('deduplicates duplicate venue records from providers', () => {
  const venues = [
    { name: 'Pallikaranai Ground', latitude: 12.938, longitude: 80.207, address: 'Pallikaranai' },
    { name: 'Pallikaranai Ground', latitude: 12.9381, longitude: 80.2071, address: 'Pallikaranai' },
    { name: 'Velachery Cricket Ground', latitude: 12.975, longitude: 80.220, address: 'Velachery' },
  ]
  const deduplicated = deduplicateVenues(venues)
  assert.equal(deduplicated.length, 2)
})

test('filters by sport and radius and sorts nearest first', () => {
  const venues = [
    { name: 'Far Basketball Court', latitude: 12.800, longitude: 80.200, sports: ['Basketball'] },
    { name: 'Near Football Ground', latitude: 12.940, longitude: 80.210, sports: ['Football'] },
    { name: 'Near Basketball Court', latitude: 12.941, longitude: 80.211, sports: ['Basketball'] },
  ]
  const origin = { latitude: 12.940, longitude: 80.210 }
  const results = filterAndSortVenues(venues, {
    origin,
    radiusKm: 10,
    sport: 'Basketball',
  })
  assert.equal(results.length, 1)
  assert.equal(results[0].name, 'Near Basketball Court')
  assert.ok(results[0].distanceKm < 1)
})

test('calculates distance for Chennai neighbourhood coordinates', () => {
  const distance = haversineKm(
    { latitude: 12.938, longitude: 80.207 },
    { latitude: 12.975, longitude: 80.220 },
  )
  assert.ok(distance > 4 && distance < 5)
})

test('manual or unknown facilities remain visible only in supported radius', () => {
  const venues = [
    { name: 'Small Community Ground', address: 'Medavakkam', sports: ['Multi-sport'] },
  ]
  assert.equal(
    filterAndSortVenues(venues, { radiusKm: 25, sport: 'Football' }).length,
    0,
  )
  assert.equal(
    filterAndSortVenues(venues, { radiusKm: 25, sport: 'Any sport' }).length,
    1,
  )
})
