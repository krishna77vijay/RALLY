(function (globalScope) {
  'use strict'

  function normalize(value) {
    return String(value || '').toLowerCase().trim()
  }

  function overlap(left, right) {
    const a = new Set((Array.isArray(left) ? left : []).map(normalize).filter(Boolean))
    const b = new Set((Array.isArray(right) ? right : []).map(normalize).filter(Boolean))
    let count = 0
    a.forEach((value) => {
      if (b.has(value)) count += 1
    })
    return count
  }

  function skillCompatibility(left, right) {
    if (!left || !right) return 0
    const ranks = { beginner: 1, intermediate: 2, advanced: 3 }
    const distance = Math.abs((ranks[normalize(left)] || 0) - (ranks[normalize(right)] || 0))
    if (distance === 0) return 20
    if (distance === 1) return 12
    return 4
  }

  function scorePlayerMatch(player, target) {
    const sportMatches = overlap(player.sports, target.sports)
    const sportScore = Math.min(35, sportMatches * 18)
    const skillScore = skillCompatibility(player.skillLevel, target.skillLevel)
    const dayMatches = overlap(player.preferredDays, target.preferredDays)
    const availabilityMatches = overlap(player.availability, target.availability)
    const scheduleScore = Math.min(20, dayMatches * 10 + availabilityMatches * 5)
    const gameTypeScore = normalize(player.gameType) &&
      normalize(player.gameType) === normalize(target.gameType) ? 10 : 0
    const locationScore = normalize(player.location) &&
      normalize(player.location) === normalize(target.location) ? 15 : 0
    const score = sportScore + skillScore + scheduleScore + gameTypeScore + locationScore
    const reasons = []
    if (sportMatches) reasons.push(`${sportMatches} shared sport${sportMatches === 1 ? '' : 's'}`)
    if (skillScore >= 12) reasons.push('compatible skill level')
    if (dayMatches) reasons.push('overlapping playing days')
    if (availabilityMatches) reasons.push('overlapping availability')
    if (gameTypeScore) reasons.push('same preferred game type')
    if (locationScore) reasons.push('same preferred area')
    return { score: Math.min(100, score), reasons }
  }

  function rankPlayers(players, target) {
    return (Array.isArray(players) ? players : [])
      .map((player) => ({ player, match: scorePlayerMatch(player, target) }))
      .sort((left, right) => right.match.score - left.match.score)
  }

  globalScope.rallyPlayerMatchingUtils = { scorePlayerMatch, rankPlayers }
})(globalThis)
