import type { MreNative, MreOutput } from "./mre-adapter";

/** QOS wasm-bindgen's existing Profile A JSON function, after initialization. */
export type MreProfileAJson = (prior: string, likelihoodGivenH: string, likelihoodGivenNotH: string) => string;

/** Translate the existing web binding to RhoGov's read-only transport contract.
 * No calculation or fallback is implemented here. The caller supplies the
 * initialized, source-pinned binding and previewMre validates the response. */
export function makeMreWebNative(binding: MreProfileAJson): MreNative {
  return async ({ prior, likelihoodGivenH, likelihoodGivenNotH }) => {
    const decoded: unknown = JSON.parse(binding(prior, likelihoodGivenH, likelihoodGivenNotH));
    if (decoded === null || typeof decoded !== "object") throw new Error("Invalid MrE response");
    const value = decoded as Record<string, unknown>;
    if (typeof value.evidence !== "string" ||
        typeof value.posteriorGivenE !== "string" ||
        (value.posteriorGivenNotE !== null && typeof value.posteriorGivenNotE !== "string")) {
      throw new Error("Invalid MrE response");
    }
    return { evidence: value.evidence, posteriorGivenE: value.posteriorGivenE,
      posteriorGivenNotE: value.posteriorGivenNotE } as MreOutput;
  };
}
