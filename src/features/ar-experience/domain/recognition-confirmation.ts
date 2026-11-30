export const CONFIRMATION_AGE_MS = 5500;
export type CandidatePose = { index: number; x: number; y: number; width: number };
export function confirmsCandidate(candidate: CandidatePose, current: CandidatePose, age: number): boolean {
  return age >= 0 && age < CONFIRMATION_AGE_MS &&
    candidate.index === current.index && candidate.width > 0 && current.width > 0 &&
    Math.hypot(candidate.x-current.x,candidate.y-current.y) < .16 &&
    Math.abs(Math.log(candidate.width/current.width)) < .35;
}

/** One miss may be tolerated, never a competing/ambiguous catalog match.
 * A fresh second neural match is still mandatory. */
export function retryCandidate(age: number, misses: number, stationary: boolean, reason: string): boolean {
  return age >= 0 && age < CONFIRMATION_AGE_MS && misses === 0 && stationary &&
    (reason === "no_geometric_match" || reason === "low_score");
}


/** Keep the successful scan window for one retry only while local pose
 * evidence is fresh. Ambiguous catalog results must always resume search. */
export function retryTrackedCrop(age: number, misses: number, hidden: boolean, reason: string): boolean {
  return age >= 0 && age <= 350 && misses === 0 && !hidden &&
    (reason === "no_geometric_match" || reason === "low_score");
}
