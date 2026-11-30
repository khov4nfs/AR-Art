// Short rendering grace is distinct from retaining decoded media. Never
// leave an overlay frozen on an absent object throughout reacquisition.
export const POSE_GRACE_MS = 350;
export const MEDIA_RECOVERY_MS = 2500;
export function recoveryState(now: number, lastGood: number, lastConfirmed: number, maxConfirmationAge: number) {
  if (now - lastConfirmed > maxConfirmationAge || now - lastGood > MEDIA_RECOVERY_MS) return "lost";
  return now - lastGood > POSE_GRACE_MS ? "hidden" : "hold";
}
