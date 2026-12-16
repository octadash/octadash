/**
 * "Fewer people activate": of the people who signed up in the week that just
 * got its 7 days to activate, a much smaller share did the product's
 * activation event than in the 4 weeks before, while sign-ups kept their
 * pace. Onboarding may be broken; never said to be.
 */
export function activationFell(
  week: { signedUp: number; activated: number },
  before: { signedUp: number; activated: number },
  params: Record<string, number>,
): { fell: boolean; rate: number; usualRate: number; percent: number } {
  const rate = week.signedUp > 0 ? week.activated / week.signedUp : 0
  const usualRate = before.signedUp > 0 ? before.activated / before.signedUp : 0
  const usualWeek = before.signedUp / 4
  const percent = usualRate > 0 ? Math.round(((usualRate - rate) / usualRate) * 100) : 0
  const fell =
    week.signedUp >= (params.cohort ?? 20) &&
    usualRate > 0 &&
    // Sign-ups kept their pace: a campaign or a quiet week is another story.
    week.signedUp >= usualWeek * 0.7 &&
    rate <= usualRate * (1 - (params.under ?? 30) / 100)
  return {
    fell,
    rate: Math.round(rate * 1000) / 10,
    usualRate: Math.round(usualRate * 1000) / 10,
    percent,
  }
}
