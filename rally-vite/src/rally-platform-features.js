import './rally-platform-features.css'

const MIGRATION_NAME = '20261204000000_rally_notifications_safety_waitlists.sql'
const htmlEscape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
})[character])

let supabase = null
let currentUserId = null
let notificationRows = []
let totalUnreadCount = 0
let blockedRows = []
let realtimeChannel = null
let notificationRefreshInProgress = false
let waitlistRefreshPromise = null
let waitlistRefreshUserId = null

function migrationMessage() {
  return `Apply ${MIGRATION_NAME} in Supabase to enable notifications, reports, blocking, and waitlists.`
}

function isMissingMigration(error) {
  return error?.code === '42883' || error?.code === 'PGRST202' || error?.code === '42P01'
}

function setStatus(element, message, isError = false) {
  if (!element) return
  element.textContent = message
  element.classList.toggle('error', isError)
}

function setupNotificationBell() {
  const nav = document.querySelector('nav .navlinks')
  if (!nav || document.getElementById('rallyNotificationWrap')) return
  const wrap = document.createElement('div')
  wrap.className = 'rally-notification-wrap'
  wrap.id = 'rallyNotificationWrap'
  wrap.innerHTML = `
    <button class="rally-notification-button" id="rallyNotificationButton" type="button"
      aria-label="Notifications" aria-expanded="false" aria-controls="rallyNotificationPanel">
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg><span class="rally-notification-count" id="rallyNotificationCount" hidden></span>
    </button>
    <section class="rally-notification-panel" id="rallyNotificationPanel" aria-label="Notifications" hidden>
      <div class="rally-feature-heading"><h2>Notifications</h2><button type="button" id="rallyMarkAllRead" hidden>Mark all read</button></div>
      <div id="rallyNotificationList" aria-live="polite"></div>
      <p class="rally-feature-status" id="rallyNotificationStatus" role="status"></p>
    </section>
  `
  nav.append(wrap)
  const button = wrap.querySelector('#rallyNotificationButton')
  const panel = wrap.querySelector('#rallyNotificationPanel')
  button.addEventListener('click', () => {
    const opening = panel.hidden
    panel.hidden = !opening
    button.setAttribute('aria-expanded', String(opening))
    if (opening) refreshNotifications()
  })
  document.addEventListener('click', (event) => {
    if (!wrap.contains(event.target)) {
      panel.hidden = true
      button.setAttribute('aria-expanded', 'false')
    }
  })
  panel.addEventListener('click', handleNotificationClick)
}

function renderNotifications() {
  const list = document.getElementById('rallyNotificationList')
  const badge = document.getElementById('rallyNotificationCount')
  const markAll = document.getElementById('rallyMarkAllRead')
  if (!list || !badge || !markAll) return
  const unreadCount = totalUnreadCount
  badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount)
  badge.hidden = unreadCount === 0
  markAll.hidden = unreadCount === 0
  if (!currentUserId) {
    list.innerHTML = '<p class="rally-feature-empty">Sign in to see your notifications.</p>'
    return
  }
  if (!notificationRows.length) {
    list.innerHTML = '<p class="rally-feature-empty">You’re all caught up. New game updates will appear here.</p>'
    return
  }
  list.innerHTML = notificationRows.map((notification) => `
    <button class="rally-notification-item ${notification.read_at ? '' : 'unread'}"
      type="button" data-notification-id="${htmlEscape(notification.notification_id)}"
      data-game-id="${htmlEscape(notification.game_id || '')}">
      <strong>${htmlEscape(notification.title)}</strong>
      <span>${htmlEscape(notification.message)}</span>
      <time datetime="${htmlEscape(notification.created_at)}">${htmlEscape(new Date(notification.created_at).toLocaleString())}</time>
    </button>
  `).join('')
}

async function refreshNotifications() {
  if (!supabase || notificationRefreshInProgress) return
  const status = document.getElementById('rallyNotificationStatus')
  if (!currentUserId) {
    notificationRows = []
    renderNotifications()
    return
  }
  const requestedUserId = currentUserId
  notificationRefreshInProgress = true
  try {
    const { data, error } = await supabase
      .from('rally_notifications')
      .select('notification_id,event_type,title,message,game_id,created_at,read_at')
      .order('created_at', { ascending: false })
      .limit(30)
    if (error) throw error
    if (requestedUserId !== currentUserId) return
    const { count, error: countError } = await supabase
      .from('rally_notifications')
      .select('notification_id', { count: 'exact', head: true })
      .is('read_at', null)
    if (countError) throw countError
    if (requestedUserId !== currentUserId) return
    notificationRows = data || []
    totalUnreadCount = Number(count) || 0
    setStatus(status, '')
    renderNotifications()
  } catch (error) {
    console.error('RALLY notifications could not be loaded.', error)
    setStatus(status, isMissingMigration(error) ? migrationMessage() : 'Notifications are temporarily unavailable. Try again.', true)
  } finally {
    notificationRefreshInProgress = false
  }
}

async function handleNotificationClick(event) {
  if (event.target.closest('#rallyMarkAllRead')) {
    const button = event.target.closest('#rallyMarkAllRead')
    button.disabled = true
    try {
      const { error } = await supabase.rpc('mark_all_rally_notifications_read')
      if (error) throw error
      totalUnreadCount = 0
      await refreshNotifications()
    } catch (error) {
      console.error('RALLY could not mark notifications as read.', error)
      setStatus(document.getElementById('rallyNotificationStatus'), isMissingMigration(error) ? migrationMessage() : 'Notifications could not be marked read. Try again.', true)
    } finally {
      button.disabled = false
    }
    return
  }
  const item = event.target.closest('[data-notification-id]')
  if (!item || !supabase) return
  const notificationId = item.dataset.notificationId
  const gameId = item.dataset.gameId
  try {
    const wasUnread = notificationRows.some((row) =>
      row.notification_id === notificationId && !row.read_at,
    )
    const { error } = await supabase.rpc('mark_rally_notification_read', {
      p_notification_id: notificationId,
    })
    if (error) throw error
    if (wasUnread) totalUnreadCount = Math.max(0, totalUnreadCount - 1)
    notificationRows = notificationRows.map((row) =>
      row.notification_id === notificationId
        ? { ...row, read_at: row.read_at || new Date().toISOString() }
        : row,
    )
    renderNotifications()
  } catch (error) {
    console.error('RALLY could not mark this notification as read.', error)
    setStatus(document.getElementById('rallyNotificationStatus'), isMissingMigration(error) ? migrationMessage() : 'This notification could not be marked read.', true)
  }
  if (gameId) {
    document.getElementById('rallyNotificationPanel').hidden = true
    document.getElementById('rallyNotificationButton').setAttribute('aria-expanded', 'false')
    window.dispatchEvent(new CustomEvent('rally:open-game', { detail: { gameId } }))
  }
}

async function refreshWaitlist() {
  if (!supabase || !currentUserId) return
  if (waitlistRefreshPromise) {
    if (waitlistRefreshUserId === currentUserId) return waitlistRefreshPromise
    try {
      await waitlistRefreshPromise
    } catch {
      // The next authenticated user's request still needs to run.
    }
    return refreshWaitlist()
  }
  const requestedUserId = currentUserId
  waitlistRefreshUserId = requestedUserId
  waitlistRefreshPromise = (async () => {
    try {
      const { data, error } = await supabase.rpc('get_my_rally_game_waitlist')
      if (error) throw error
      if (requestedUserId !== currentUserId) return
      const rows = data || []
      window.rallyWaitlistEntries = new Map(rows.map((row) => [String(row.game_id), {
        entry_id: row.entry_id,
        status: row.status,
        position: Number(row.position) || 1,
        offered_until: row.offered_until || null,
      }]))
      window.rallyWaitlistBackendReady = true
      window.rallyWaitlistUncertainIds = new Set()
      window.dispatchEvent(new Event('rally:request-render'))
      window.dispatchEvent(new Event('rally:waitlist-updated'))
    } catch (error) {
      if (!isMissingMigration(error)) console.error('RALLY waitlist status could not be refreshed.', error)
      window.rallyWaitlistBackendReady = !isMissingMigration(error)
      if (isMissingMigration(error)) {
        setStatus(document.getElementById('rallyNotificationStatus'), migrationMessage(), true)
      }
      throw error
    } finally {
      waitlistRefreshPromise = null
      waitlistRefreshUserId = null
    }
  })()
  return waitlistRefreshPromise
}

function addGameReportForm() {
  const main = document.querySelector('.game-detail-main')
  if (!main || document.getElementById('rallyGameReportForm')) return
  const form = document.createElement('form')
  form.id = 'rallyGameReportForm'
  form.className = 'rally-report-form'
  form.hidden = true
  form.innerHTML = `
    <strong id="rallyReportHeading">Report a concern</strong>
    <p class="rally-report-privacy">Your report is saved privately. RALLY does not have an integrated moderation team or support service.</p>
    <label>Category
      <select name="reason" required>
        <option value="">Choose a reason</option>
        <option value="harassment">Harassment or bullying</option>
        <option value="inappropriate_behaviour">Inappropriate behaviour</option>
        <option value="fake_or_misleading_game">Fake or misleading game</option>
        <option value="unsafe_activity">Unsafe activity</option>
        <option value="spam">Spam</option>
        <option value="other">Other</option>
      </select>
    </label>
    <label>Optional explanation<textarea name="explanation" maxlength="1000" placeholder="Share only the details needed to understand your concern."></textarea></label>
    <div class="rally-report-form-actions"><button class="primary" type="submit">Submit report</button><button class="secondary" type="button" data-report-cancel>Cancel</button></div>
    <p class="rally-feature-status" role="status" aria-live="polite"></p>
  `
  main.append(form)
  form.addEventListener('submit', submitReport)
  form.addEventListener('click', (event) => {
    if (event.target.closest('[data-report-cancel]')) {
      form.hidden = true
      form.reset()
      delete form.dataset.targetType
      delete form.dataset.targetUserId
    }
  })
  const safetyCopy = document.querySelector('#rallyReportConcern')?.closest('.safety-option')
  if (safetyCopy) {
    const paragraph = safetyCopy.querySelector('span')
    if (paragraph) paragraph.textContent = 'Reports are stored privately in Supabase. RALLY does not have an integrated moderation team or support service.'
    const button = safetyCopy.querySelector('button')
    if (button) button.textContent = 'How reporting works'
  }
  document.querySelectorAll('.safety-page-checklist article').forEach((article) => {
    if (article.querySelector('h3')?.textContent.trim() === 'Reporting') {
      article.querySelector('p').textContent = 'Reports are stored privately in Supabase. There is no integrated moderation team or support service, and reports do not automatically ban anyone.'
    }
  })
}

function showReportForm(targetType, targetUserId = '', gameId = '') {
  const form = document.getElementById('rallyGameReportForm')
  if (!form) return
  form.dataset.targetType = targetType
  form.dataset.targetUserId = targetUserId
  form.dataset.gameId = gameId
  form.querySelector('#rallyReportHeading').textContent = targetType === 'game' ? 'Report this game' : 'Report this player'
  form.hidden = false
  form.querySelector('[name="reason"]').focus()
}

async function submitReport(event) {
  event.preventDefault()
  const form = event.currentTarget
  const button = form.querySelector('[type="submit"]')
  const status = form.querySelector('[role="status"]')
  button.disabled = true
  try {
    const formData = new FormData(form)
    const { error } = await supabase.rpc('submit_rally_safety_report', {
      p_target_type: form.dataset.targetType,
      p_target_user_id: form.dataset.targetUserId || null,
      p_game_id: form.dataset.gameId || null,
      p_reason: formData.get('reason'),
      p_explanation: formData.get('explanation') || null,
    })
    if (error) throw error
    form.reset()
    form.hidden = true
    setStatus(status, '')
    window.rallyNotify?.('Your report was saved privately. RALLY does not provide in-app moderation or emergency support.', 'success')
  } catch (error) {
    console.error('RALLY safety report could not be saved.', error)
    setStatus(status, isMissingMigration(error) ? migrationMessage() : error.message || 'The report could not be saved. Try again.', true)
    form.hidden = false
  } finally {
    button.disabled = false
  }
}

function setupGameSafetyActions() {
  const safety = document.querySelector('.game-detail-safety')
  if (!safety || safety.querySelector('.rally-game-safety-actions')) return
  const actions = document.createElement('div')
  actions.className = 'rally-game-safety-actions'
  actions.innerHTML = '<button type="button" data-report-game>Report game</button><button type="button" data-report-host>Report host</button><button type="button" data-block-host>Block host</button>'
  safety.append(actions)
  window.addEventListener('rally:game-opened', (event) => {
    const self = event.detail?.isHost || event.detail?.hostId === currentUserId
    actions.querySelector('[data-report-host]').hidden = self
    actions.querySelector('[data-block-host]').hidden = self
  })
  safety.addEventListener('click', async (event) => {
    const gameId = document.querySelector('.game-details-modal')?.dataset.gameId || ''
    const hostId = document.querySelector('.game-details-modal')?.dataset.hostId || ''
    if (event.target.closest('[data-report-game]')) showReportForm('game', '', gameId)
    if (event.target.closest('[data-report-host]')) showReportForm('player', hostId, gameId)
    if (event.target.closest('[data-block-host]')) await blockPlayer(hostId)
  })
}

async function blockPlayer(playerId) {
  if (!playerId || playerId === currentUserId) return
  try {
    const { error } = await supabase.rpc('block_rally_player', { p_player_id: playerId })
    if (error) throw error
    window.rallyNotify?.('Player blocked. Their messages are hidden and new friend requests, invites, and chat are restricted.', 'success')
    await refreshBlockedPlayers()
  } catch (error) {
    console.error('RALLY could not block this player.', error)
    const status = document.getElementById('rallySafetyFeatureStatus')
    if (status) {
      setStatus(status, isMissingMigration(error) ? migrationMessage() : error.message || 'This player could not be blocked.', true)
    } else {
      window.rallyNotify?.(isMissingMigration(error) ? migrationMessage() : error.message || 'This player could not be blocked.', 'error')
    }
  }
}

function setupChatSafetyActions() {
  const root = document.getElementById('gameChatMessages')
  if (!root || root.dataset.rallySafetyObserver) return
  root.dataset.rallySafetyObserver = 'true'
  const addActions = () => {
    root.querySelectorAll('.game-chat-message:not(.mine)').forEach((article) => {
      if (article.dataset.rallySafetyActions === 'true') return
      const senderId = article.dataset.senderId
      if (!senderId || senderId === currentUserId) return
      article.dataset.rallySafetyActions = 'true'
      const actions = document.createElement('div')
      actions.className = 'rally-player-safety-actions'
      actions.innerHTML = '<button type="button" data-report-message-player>Report player</button><button type="button" data-block-message-player>Block player</button>'
      article.append(actions)
    })
  }
  new MutationObserver(addActions).observe(root, { childList: true, subtree: true })
  root.addEventListener('click', async (event) => {
    const article = event.target.closest('.game-chat-message')
    const playerId = article?.dataset.senderId
    const gameId = document.querySelector('.game-details-modal')?.dataset.gameId || ''
    if (event.target.closest('[data-report-message-player]')) showReportForm('player', playerId, gameId)
    if (event.target.closest('[data-block-message-player]')) await blockPlayer(playerId)
  })
}

function setupBlockedPlayers() {
  const safetyDetails = document.getElementById('rallySafetyDetails')
  if (!safetyDetails || document.getElementById('rallyBlockedPlayers')) return
  const section = document.createElement('section')
  section.className = 'safety-guidance'
  section.id = 'rallyBlockedPlayers'
  section.innerHTML = `
    <strong>Blocked players</strong>
    <span>You cannot exchange friend requests, invitations, or game chat messages with blocked players.</span>
    <div class="rally-blocked-list" id="rallyBlockedList"></div>
    <p class="rally-feature-status" id="rallySafetyFeatureStatus" role="status" aria-live="polite"></p>
  `
  safetyDetails.append(section)
  document.getElementById('rallySafetySettingsBtn')?.addEventListener('click', () => {
    if (!document.getElementById('rallySafetyDetails').hidden) refreshBlockedPlayers()
  })
}

async function refreshBlockedPlayers() {
  if (!supabase || !currentUserId) return
  const requestedUserId = currentUserId
  try {
    const { data, error } = await supabase.rpc('get_my_rally_blocked_players')
    if (error) throw error
    if (requestedUserId !== currentUserId) return
    blockedRows = data || []
    renderBlockedPlayers()
  } catch (error) {
    console.error('RALLY blocked players could not be loaded.', error)
    setStatus(document.getElementById('rallySafetyFeatureStatus'), isMissingMigration(error) ? migrationMessage() : 'Blocked players could not be loaded.', true)
  }
}

function renderBlockedPlayers() {
  const list = document.getElementById('rallyBlockedList')
  if (!list) return
  if (!blockedRows.length) {
    list.innerHTML = '<p class="rally-feature-empty">You haven’t blocked anyone.</p>'
    return
  }
  list.innerHTML = blockedRows.map((player) => `
    <div class="rally-blocked-item"><strong>${htmlEscape(player.display_name)}</strong>
      <button type="button" data-unblock-player="${htmlEscape(player.player_id)}">Unblock</button>
    </div>
  `).join('')
  list.onclick = async (event) => {
    const button = event.target.closest('[data-unblock-player]')
    if (!button) return
    button.disabled = true
    try {
      const { error } = await supabase.rpc('unblock_rally_player', {
        p_player_id: button.dataset.unblockPlayer,
      })
      if (error) throw error
      await refreshBlockedPlayers()
    } catch (error) {
      console.error('RALLY could not unblock this player.', error)
      setStatus(document.getElementById('rallySafetyFeatureStatus'), error.message || 'This player could not be unblocked.', true)
    } finally {
      button.disabled = false
    }
  }
}

function setupFeatureHooks() {
  setupNotificationBell()
  addGameReportForm()
  setupGameSafetyActions()
  setupChatSafetyActions()
  setupBlockedPlayers()
  window.addEventListener('rally:nearby-results', (event) => {
    const rows = event.detail?.active && Array.isArray(event.detail.results)
      ? event.detail.results
      : []
    window.rallyNearbyDistances = new Map(rows.map((row) => [String(row.id), Number(row.distanceKm)]))
  })
  window.addEventListener('rally:waitlist-updated', () => {
    const gameId = document.querySelector('.game-details-modal')?.dataset.gameId
    if (gameId) {
      const game = window.rallyGameData?.find((item) => String(item.id) === gameId)
      if (game && window.rallyUpdateGameDetailsAvailability) window.rallyUpdateGameDetailsAvailability()
    }
  })
}

async function waitForSupabase() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (window.rallySupabase) return window.rallySupabase
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('RALLY connection is unavailable. Refresh and try again.')
}

async function onUserChanged(userId) {
  if (userId === currentUserId) return
  currentUserId = userId || null
  notificationRows = []
  totalUnreadCount = 0
  blockedRows = []
  window.rallyWaitlistEntries = new Map()
  if (realtimeChannel && supabase) {
    await supabase.removeChannel(realtimeChannel)
    realtimeChannel = null
  }
  renderNotifications()
  if (!currentUserId) return

  realtimeChannel = supabase
    .channel(`rally-notifications-${currentUserId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'rally_notifications',
      filter: `user_id=eq.${currentUserId}`,
    }, () => refreshNotifications())
    .subscribe()
  await Promise.allSettled([
    refreshNotifications(),
    refreshWaitlist(),
    refreshBlockedPlayers(),
  ])
}

async function start() {
  setupFeatureHooks()
  try {
    supabase = await waitForSupabase()
    const { data, error } = await supabase.auth.getSession()
    if (error) throw error
    await onUserChanged(data.session?.user?.id || null)
    supabase.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => {
        onUserChanged(session?.user?.id || null).catch((error) => {
          console.error('RALLY feature state could not be refreshed after authentication changed.', error)
        })
      }, 0)
    })
    window.setInterval(() => {
      refreshNotifications()
      refreshWaitlist().catch(() => {})
    }, 45_000)
    window.rallyPlatformFeatures = {
      refreshWaitlist,
      refreshNotifications,
      showReportForm,
    }
  } catch (error) {
    console.error('RALLY notifications, safety, and waitlists could not initialize.', error)
    setStatus(document.getElementById('rallyNotificationStatus'), error.message || 'RALLY features could not initialize. Refresh and try again.', true)
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true })
} else {
  start()
}
