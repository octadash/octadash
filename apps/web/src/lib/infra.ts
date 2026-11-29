/** How a container reads on screen: the dot and the word next to it. */
export type InfraLook = 'up' | 'down' | 'unknown' | 'none'

export type InfraWord =
  | 'running'
  | 'unhealthy'
  | 'starting'
  | 'restarting'
  | 'degraded'
  | 'stopped'
  | 'unknown'

/** Running with no failing check is up; stopped, degraded or failing its check is down. */
export function infraLook(r: { state: string; health: string; goneAt?: Date | null }): InfraLook {
  if (r.goneAt) return 'none'
  if (r.state === 'running') return r.health === 'unhealthy' ? 'down' : 'up'
  if (r.state === 'stopped' || r.state === 'degraded') return 'down'
  return 'unknown'
}

export function infraWord(r: { state: string; health: string }): InfraWord {
  if (r.state === 'running' && r.health === 'unhealthy') return 'unhealthy'
  return (
    ['running', 'starting', 'restarting', 'degraded', 'stopped'].includes(r.state)
      ? r.state
      : 'unknown'
  ) as InfraWord
}
