import { VENUE_SPORTS, filterAndSortVenues } from './rally-venue-search-utils.js'

let selectedVenue = null
let visibleVenues = []
let currentOffset = 0

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])
}

function setupVenueDiscovery() {
  const venueInput = document.getElementById('newVenue')
  const areaInput = document.getElementById('newVenueArea')
  const sportInput = document.getElementById('newSport')
  if (!venueInput || !areaInput) return

  const areaField = areaInput.closest('.field')
  if (!areaField || document.getElementById('rallyVenueDiscovery')) return

  const panel = document.createElement('section')
  panel.id = 'rallyVenueDiscovery'
  panel.className = 'rally-venue-discovery create-field-full'
  panel.innerHTML = `
    <div class="rally-venue-heading">
      <div>
        <span class="rally-venue-kicker">EXPLORE PUBLIC VENUES</span>
        <h4>Find a smaller or neighbourhood facility</h4>
      </div>
      <span class="rally-source-label">OpenStreetMap</span>
    </div>
    <div class="rally-venue-search-grid">
      <label>
        <span>SPORT</span>
        <select id="rallyVenueSport">
          ${VENUE_SPORTS.map((sport) => `<option>${escapeHtml(sport)}</option>`).join('')}
        </select>
      </label>
      <label>
        <span>AREA OR VENUE NAME</span>
        <input id="rallyVenueQuery" type="search" maxlength="160" placeholder="Pallikaranai, Velachery, or venue name">
      </label>
      <label>
        <span>RADIUS</span>
        <select id="rallyVenueRadius">
          <option value="5">Within 5 km</option>
          <option value="10">Within 10 km</option>
          <option value="25" selected>Within 25 km</option>
          <option value="50">Within 50 km</option>
        </select>
      </label>
      <label>
        <span>SORT</span>
        <select id="rallyVenueSort">
          <option value="distance">Distance</option>
          <option value="relevance">Relevance</option>
        </select>
      </label>
    </div>
    <div class="rally-venue-actions">
      <button class="primary" type="button" id="rallyVenueSearch">Search venues</button>
      <button class="secondary" type="button" id="rallyVenueUseManual">Use manual venue entry</button>
    </div>
    <p class="rally-venue-status" id="rallyVenueStatus" role="status" aria-live="polite"></p>
    <div class="rally-venue-layout">
      <div class="rally-venue-results" id="rallyVenueResults"></div>
      <div class="rally-venue-map" id="rallyVenueMap" hidden>
        <iframe title="OpenStreetMap venue location" loading="lazy"></iframe>
        <a target="_blank" rel="noreferrer">Open larger map</a>
      </div>
    </div>
    <button class="secondary rally-venue-load" type="button" id="rallyVenueLoadMore" hidden>Load more venues</button>
    <p class="rally-venue-attribution">Map and venue data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>. Listings are provided by the community and may be incomplete.</p>
  `
  areaField.insertAdjacentElement('afterend', panel)

  const sportSelect = document.getElementById('rallyVenueSport')
  const queryInput = document.getElementById('rallyVenueQuery')
  const radiusSelect = document.getElementById('rallyVenueRadius')
  const sortSelect = document.getElementById('rallyVenueSort')
  const searchButton = document.getElementById('rallyVenueSearch')
  const status = document.getElementById('rallyVenueStatus')
  const results = document.getElementById('rallyVenueResults')
  const map = document.getElementById('rallyVenueMap')
  const loadMore = document.getElementById('rallyVenueLoadMore')

  if (sportInput) {
    const selectedSport = sportInput.value
    if ([...sportSelect.options].some((option) => option.value === selectedSport)) {
      sportSelect.value = selectedSport
    }
  }

  areaInput.addEventListener('focus', () => {
    if (!queryInput.value) queryInput.value = areaInput.value
  })

  function setStatus(message, state = '') {
    status.textContent = message
    status.dataset.state = state
  }

  function showMap(venue) {
    if (!venue || !Number.isFinite(venue.latitude) || !Number.isFinite(venue.longitude)) {
      map.hidden = true
      return
    }
    const lat = venue.latitude
    const lon = venue.longitude
    const left = lon - 0.012
    const right = lon + 0.012
    const top = lat + 0.012
    const bottom = lat - 0.012
    map.querySelector('iframe').src =
      `https://www.openstreetmap.org/export/embed.html?bbox=${left}%2C${bottom}%2C${right}%2C${top}&layer=mapnik&marker=${lat}%2C${lon}`
    map.querySelector('a').href =
      `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`
    map.hidden = false
  }

  function renderRows() {
    results.innerHTML = visibleVenues.map((venue, index) => `
      <article class="rally-venue-result" tabindex="0" data-venue-index="${index}">
        <div>
          <strong>${escapeHtml(venue.name)}</strong>
          <span>${escapeHtml(venue.venueType || 'Sports facility')}</span>
          ${venue.address ? `<p>${escapeHtml(venue.address)}</p>` : ''}
          ${venue.sports?.length ? `<small>Sports: ${venue.sports.map(escapeHtml).join(', ')}</small>` : ''}
          ${venue.website ? `<a href="${escapeHtml(venue.website)}" target="_blank" rel="noreferrer">Venue website</a>` : ''}
          ${venue.phone ? `<small>Public contact: ${escapeHtml(venue.phone)}</small>` : ''}
        </div>
        <div class="rally-venue-result-side">
          ${Number.isFinite(venue.distanceKm) ? `<b>${venue.distanceKm < 1 ? '< 1 km' : `${venue.distanceKm.toFixed(1)} km`}</b>` : ''}
          <button type="button" data-select-venue="${index}">Use venue</button>
        </div>
      </article>
    `).join('')
  }

  async function runSearch(reset = true) {
    if (reset) currentOffset = 0
    const query = (queryInput.value.trim() || areaInput.value.trim()).slice(0, 160)
    if (query.length < 2) {
      setStatus('Enter a neighbourhood, city, or venue name.', 'error')
      queryInput.focus()
      return
    }
    searchButton.disabled = true
    loadMore.disabled = true
    setStatus('Searching public sports venues…', 'loading')
    results.innerHTML = '<div class="rally-venue-loading">Loading venue data…</div>'

    const params = new URLSearchParams({
      action: 'search',
      q: query,
      sport: sportSelect.value,
      radiusKm: radiusSelect.value,
      offset: String(currentOffset),
      limit: '20',
    })
    try {
      const response = await fetch(`/api/venues?${params}`)
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Venue search is unavailable.')
      const origin = payload.origin
        ? { latitude: payload.origin.latitude, longitude: payload.origin.longitude }
        : null
      const sorted = filterAndSortVenues(payload.results || [], {
        origin,
        radiusKm: Number(radiusSelect.value),
        sport: sportSelect.value,
        sort: sortSelect.value,
      })
      visibleVenues = reset ? sorted : [...visibleVenues, ...sorted]
      renderRows()
      if (visibleVenues.length === 0) {
        setStatus('No matching facilities found. Try a wider radius or enter the venue manually.', 'empty')
      } else {
        setStatus(`${payload.total || visibleVenues.length} matching facilities found. Choose a venue or continue with manual entry.`, 'success')
      }
      loadMore.hidden = visibleVenues.length >= (payload.total || 0)
    } catch (error) {
      results.innerHTML = ''
      setStatus(error.message || 'Venue search failed. You can continue with manual entry.', 'error')
      loadMore.hidden = true
    } finally {
      searchButton.disabled = false
      loadMore.disabled = false
    }
  }

  searchButton.addEventListener('click', () => runSearch(true))
  queryInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      runSearch(true)
    }
  })

  loadMore.addEventListener('click', () => {
    currentOffset += 20
    runSearch(false)
  })

  results.addEventListener('click', (event) => {
    const button = event.target.closest('[data-select-venue]')
    const card = event.target.closest('[data-venue-index]')
    if (!button && !card) return
    const index = Number((button || card).dataset.selectVenue ?? card?.dataset.venueIndex)
    const venue = visibleVenues[index]
    if (!venue) return
    selectedVenue = venue
    venueInput.value = venue.name
    areaInput.value = venue.address || document.getElementById('rallyVenueQuery').value
    showMap(venue)
    setStatus(`Selected: ${venue.name}. Verify the public location before publishing.`, 'success')
  })

  document.getElementById('rallyVenueUseManual').addEventListener('click', () => {
    selectedVenue = null
    map.hidden = true
    setStatus('Manual venue entry selected. This location will be clearly marked unverified unless a map location is confirmed.', 'warning')
  })

  venueInput.addEventListener('input', () => {
    selectedVenue = null
  })
  areaInput.addEventListener('input', () => {
    selectedVenue = null
  })

  window.rallyVenueDiscovery = {
    getSelectedVenue: () => selectedVenue,
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupVenueDiscovery)
} else {
  setupVenueDiscovery()
}
