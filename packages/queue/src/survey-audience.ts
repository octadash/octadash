import type { Redis } from 'ioredis'

const PREFIX = 'octadash:survey:'
/** The worker refreshes the lists every 10 minutes; a list it stopped writing goes away. */
const TTL_SECONDS = 40 * 60

/** Who may see the surveys shown to a segment: person hashes, per survey. */
export interface SurveyAudience {
  /** Of these surveys, the ones whose list holds this person. */
  holding(surveyIds: readonly string[], person: string): Promise<Set<string>>
}

const keyOf = (surveyId: string) => `${PREFIX}${surveyId}:people`

/**
 * The people in a survey's segment, kept in Valkey so the ingest never asks
 * ClickHouse while it answers a page view. The worker writes each list whole
 * (to a temporary key, then renamed), the ingest only asks whether one person
 * is in it.
 */
export class ValkeySurveyAudience implements SurveyAudience {
  constructor(private readonly redis: Redis) {}

  async holding(surveyIds: readonly string[], person: string): Promise<Set<string>> {
    if (surveyIds.length === 0) return new Set()
    const pipeline = this.redis.pipeline()
    for (const id of surveyIds) pipeline.sismember(keyOf(id), person)
    const results = (await pipeline.exec()) ?? []
    return new Set(surveyIds.filter((_, i) => results[i]?.[1] === 1))
  }

  /** Replaces a survey's list; an empty list removes it. */
  async write(surveyId: string, people: readonly string[]): Promise<void> {
    const key = keyOf(surveyId)
    if (people.length === 0) {
      await this.redis.del(key)
      return
    }
    const temporary = `${key}:next`
    await this.redis.del(temporary)
    for (let i = 0; i < people.length; i += 5_000) {
      await this.redis.sadd(temporary, ...people.slice(i, i + 5_000))
    }
    await this.redis.multi().rename(temporary, key).expire(key, TTL_SECONDS).exec()
  }

  /** Lists of surveys no longer shown to a segment. */
  async remove(surveyIds: readonly string[]): Promise<void> {
    if (surveyIds.length > 0) await this.redis.del(...surveyIds.map(keyOf))
  }
}

/** In memory. For tests. */
export class MemorySurveyAudience implements SurveyAudience {
  readonly lists = new Map<string, Set<string>>()

  async holding(surveyIds: readonly string[], person: string): Promise<Set<string>> {
    return new Set(surveyIds.filter((id) => this.lists.get(id)?.has(person)))
  }
}
