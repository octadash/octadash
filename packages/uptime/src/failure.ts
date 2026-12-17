/**
 * What a check records when it fails ("ECONNREFUSED", "HTTP 503", "no ping for
 * 65 min") mapped to a message key, so the panel and the alerts say the same
 * sentence in every language. No Node imports: the panel loads it too.
 */
export type FailureKey =
  | 'timeout'
  | 'refused'
  | 'notFound'
  | 'reset'
  | 'tls'
  | 'notHealth'
  | 'http'
  | 'noPingYet'
  | 'noPingFor'
  | 'private'
  | 'tooManyRedirects'
  | 'keywordMissing'
  | 'keywordFound'
  | 'afterMaintenance'
  | 'noReply'
  | 'closed'
  | 'unreachable'
  | 'providerMajor'
  | 'providerCritical'
  | 'providerPart'
  | 'notStatusPage'
  | 'noRecords'
  | 'servfail'
  | 'answerMissing'
  | 'pingUnavailable'
  | 'pingNotPermitted'
  | 'other'

export interface Failure {
  key: FailureKey
  values?: Record<string, string>
}

export function failureOf(code: string): Failure {
  if (code === 'timeout') return { key: 'timeout' }
  if (code === 'ECONNREFUSED') return { key: 'refused' }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { key: 'notFound' }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return { key: 'reset' }
  if (/SSL|CERT|TLS|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(code)) return { key: 'tls', values: { code } }
  if (code === 'not a health answer') return { key: 'notHealth' }
  if (code === 'no ping yet') return { key: 'noPingYet' }
  if (code === 'too many redirects') return { key: 'tooManyRedirects' }
  if (code === 'keyword missing') return { key: 'keywordMissing' }
  if (code === 'keyword found') return { key: 'keywordFound' }
  if (code === 'still down when the maintenance ended') return { key: 'afterMaintenance' }
  if (code === 'no reply') return { key: 'noReply' }
  if (code === 'closed') return { key: 'closed' }
  if (code === 'ENODATA') return { key: 'noRecords' }
  if (code === 'ESERVFAIL' || code === 'EREFUSED') return { key: 'servfail', values: { code } }
  if (code === 'answer missing') return { key: 'answerMissing' }
  if (code === 'ping unavailable') return { key: 'pingUnavailable' }
  if (code === 'not permitted') return { key: 'pingNotPermitted' }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return { key: 'unreachable' }
  if (code === 'provider major') return { key: 'providerMajor' }
  if (code === 'provider critical') return { key: 'providerCritical' }
  if (code === 'not a status page') return { key: 'notStatusPage' }
  if (code.startsWith('provider part '))
    return { key: 'providerPart', values: { part: code.slice('provider part '.length) } }
  if (code.includes('private address')) return { key: 'private' }
  const http = /^HTTP (\d{3})$/.exec(code)
  if (http) return { key: 'http', values: { status: http[1] ?? '' } }
  const silence = /^no ping for (\d+) min$/.exec(code)
  if (silence) return { key: 'noPingFor', values: { minutes: silence[1] ?? '' } }
  return { key: 'other', values: { code } }
}
