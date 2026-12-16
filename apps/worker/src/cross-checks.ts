/**
 * Cross-signal diagnoses that read two modules at once: sign-ups with
 * activation, and churn with refused charges. Pure decisions here; the
 * queries and the incidents live in alerts.ts. They say what may be going on,
 * never what is.
 */

/** Sign-ups and how many of them activated, in one cohort. */
export interface Cohort {
  signedUp: number
  activated: number
}

/** Weeks in the usual cohort the last week is compared with. */
export const ACTIVATION_WEEKS = 4
/** A week's sign-ups still count as "held" at this share of a usual week. */
const SIGNUPS_HELD = 0.6

export interface ActivationCheck {
  dropped: boolean
  /** Percent of the last week's sign-ups that activated within a day. */
  percent: number
  /** The same percent over the 4 weeks before. */
  usual: number
}

/**
 * Sign-ups held while activation fell: the last week had at least
 * `weekSignups` sign-ups and at least 60% of a usual week, and the share
 * that activated within a day is `activationFall` percent or more under the
 * usual share. While open, it stays until the share climbs back over three
 * quarters of the fall.
 */
export function activationDropped(
  recent: Cohort,
  usual: Cohort,
  params: Record<string, number>,
  open = false,
): ActivationCheck {
  const percent = recent.signedUp > 0 ? (recent.activated / recent.signedUp) * 100 : 0
  const before = usual.signedUp > 0 ? (usual.activated / usual.signedUp) * 100 : 0
  const result = { percent: Math.round(percent), usual: Math.round(before) }
  const minimum = params.weekSignups ?? 20
  const weekly = usual.signedUp / ACTIVATION_WEEKS
  const held = recent.signedUp >= minimum && recent.signedUp >= weekly * SIGNUPS_HELD
  // A usual share from a handful of people says nothing.
  if (!held || usual.signedUp < minimum || usual.activated === 0) {
    return { ...result, dropped: false }
  }
  const fall = (params.activationFall ?? 30) * (open ? 0.75 : 1)
  return { ...result, dropped: percent <= before * (1 - fall / 100) }
}

/** One product's churn in one currency, for the last week and the 4 before. */
export interface ChurnWeek {
  /** Monthly revenue lost (minor units). */
  churn: number
  /** The part of it that ended after refused charges. */
  involuntary: number
  /** Customers paying at the start of the week and nothing at the end. */
  churned: number
}

export interface ChurnCheck {
  involuntary: boolean
  /** Percent of the week's lost revenue that ended after refused charges. */
  share: number
  /** Involuntary revenue lost in a usual week of the 4 before (minor units). */
  usual: number
}

/**
 * Involuntary churn: in the last week at least `churned` customers stopped
 * paying, `involuntaryShare` percent or more of the revenue lost ended after
 * refused charges, and more of it than in a usual week (half again). While
 * open it stays while the share is over three quarters of the mark.
 */
export function churnInvoluntary(
  recent: ChurnWeek,
  before: ChurnWeek[],
  params: Record<string, number>,
  open = false,
): ChurnCheck {
  const share = recent.churn > 0 ? Math.round((recent.involuntary / recent.churn) * 100) : 0
  const usual = before.length
    ? Math.round(before.reduce((sum, week) => sum + week.involuntary, 0) / before.length)
    : 0
  const mark = (params.involuntaryShare ?? 50) * (open ? 0.75 : 1)
  if (recent.involuntary <= 0 || share < mark) return { involuntary: false, share, usual }
  if (open) return { involuntary: true, share, usual }
  return {
    involuntary: recent.churned >= (params.churned ?? 3) && recent.involuntary > usual * 1.5,
    share,
    usual,
  }
}
