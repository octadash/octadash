export interface ProofResolver {
  resolveTxt(name: string): Promise<string[][]>
}

/** DNS answers that mean "there is no such record". */
const MISSING = new Set(['ENOTFOUND', 'ENODATA', 'NOTFOUND', 'NODATA'])

/**
 * Whether `_octadash.<domain>` has a TXT record with this value: true, false,
 * or null when DNS did not answer (nothing is decided on a failed lookup).
 */
export async function lookForProof(
  resolver: ProofResolver,
  domain: string,
  value: string,
): Promise<boolean | null> {
  try {
    const records = (await resolver.resolveTxt(`_octadash.${domain}`)).map((chunks) =>
      chunks.join('').trim(),
    )
    return records.includes(value)
  } catch (err) {
    return MISSING.has((err as { code?: string }).code ?? '') ? false : null
  }
}
