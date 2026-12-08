function createRallyJoinSubmitter() {
  const inFlight = new Set()

  return async function submitRallyJoin({
    supabase,
    gameId,
    joinMode,
    readStatus,
  }) {
    const id = String(gameId)
    if (inFlight.has(id)) return { status: 'submitting' }

    inFlight.add(id)
    try {
      const request = joinMode === 'approval'
        ? { name: 'request_rally_game_join', args: { p_game_id: id } }
        : { name: 'join_game', args: { p_game_id: id } }

      let response
      try {
        response = await supabase.rpc(request.name, request.args)
        if (response.error) throw response.error
      } catch (error) {
        try {
          const status = await readStatus()
          if (status === 'joined' || status === 'pending') return { status }
          return { status: 'failed', error }
        } catch (statusError) {
          return { status: 'uncertain', error, statusError }
        }
      }

      if (joinMode === 'approval' && response.data === 'pending') {
        return { status: 'pending' }
      }

      try {
        const status = await readStatus()
        if (status === 'joined' || status === 'pending') return { status }
        return {
          status: 'uncertain',
          error: new Error('The server accepted the join action but did not confirm its status.'),
        }
      } catch (statusError) {
        return { status: 'uncertain', statusError }
      }
    } finally {
      inFlight.delete(id)
    }
  }
}

globalThis.rallyJoinUtils = { createRallyJoinSubmitter }
