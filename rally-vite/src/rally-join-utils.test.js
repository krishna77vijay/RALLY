import test from 'node:test'
import assert from 'node:assert/strict'
import '../public/rally-join-utils.js'

const { createRallyJoinSubmitter } = globalThis.rallyJoinUtils

function createSupabase(result) {
  const calls = []
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args })
      return typeof result === 'function' ? result() : result
    },
  }
}

test('instant join is reported only after membership is confirmed', async () => {
  const supabase = createSupabase({ data: { spots_left: 2 }, error: null })
  const submit = createRallyJoinSubmitter()

  const result = await submit({
    supabase,
    gameId: 'game-1',
    joinMode: 'open',
    readStatus: async () => 'joined',
  })

  assert.equal(result.status, 'joined')
  assert.equal(supabase.calls[0].name, 'join_game')
})

test('approval request is pending only after the backend confirms receipt', async () => {
  const supabase = createSupabase({ data: 'pending', error: null })
  const submit = createRallyJoinSubmitter()

  const result = await submit({
    supabase,
    gameId: 'game-2',
    joinMode: 'approval',
    readStatus: async () => 'not_found',
  })

  assert.equal(result.status, 'pending')
  assert.equal(supabase.calls[0].name, 'request_rally_game_join')
})

test('failed submission is retryable only when status is confirmed absent', async () => {
  const error = new Error('Request rejected')
  const supabase = createSupabase({ data: null, error })
  const submit = createRallyJoinSubmitter()

  const result = await submit({
    supabase,
    gameId: 'game-3',
    joinMode: 'approval',
    readStatus: async () => 'not_found',
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.error, error)
})

test('repeated clicks while submission is in flight do not submit twice', async () => {
  let resolveRequest
  const supabase = createSupabase(() => new Promise((resolve) => {
    resolveRequest = resolve
  }))
  const submit = createRallyJoinSubmitter()
  const request = {
    supabase,
    gameId: 'game-4',
    joinMode: 'approval',
    readStatus: async () => 'not_found',
  }

  const firstSubmission = submit(request)
  await new Promise((resolve) => setImmediate(resolve))
  const secondResult = await submit(request)
  resolveRequest({ data: 'pending', error: null })
  const firstResult = await firstSubmission

  assert.equal(secondResult.status, 'submitting')
  assert.equal(firstResult.status, 'pending')
  assert.equal(supabase.calls.length, 1)
})

test('uncertain request status does not permit an automatic resubmission', async () => {
  const supabase = createSupabase({ data: null, error: new Error('Network failed') })
  const submit = createRallyJoinSubmitter()

  const result = await submit({
    supabase,
    gameId: 'game-5',
    joinMode: 'approval',
    readStatus: async () => { throw new Error('Status unavailable') },
  })

  assert.equal(result.status, 'uncertain')
  assert.equal(supabase.calls.length, 1)
})
