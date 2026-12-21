/**
 * Frozen uncertainty contract for the optional calibrated horizon gate.
 *
 * The radius is the finite-sample 95th percentile of the absolute residual
 * for the signed near-plus-tail contrast on the B142 training corpus. It is
 * deliberately a fixed artifact. Runtime code must never refit it from the
 * evaluation trace, and a caller must not interpret it as a distribution-free
 * guarantee under drift.
 */
export const horizonCalibration = {
  version: 'conformal-sum-q95.v1',
  sourceBatch: 'phase3-batch142',
  calibrationRows: 408,
  nominalCoverage: 0.95,
  radius: 1.672879661237825,
  threshold: 0.5,
} as const;

export type HorizonCalibration = typeof horizonCalibration;

export function calibratedLowerBound(total: number): number {
  if (!Number.isFinite(total)) throw new TypeError('invalid horizon contrast');
  return total - horizonCalibration.radius;
}
