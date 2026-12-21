import { isDeepStrictEqual } from 'node:util';

export type OptionDecision = 'query-now' | 'wait';

export interface OptionBranch {
  action: number;
  lower: number;
  upper: number;
}

export interface OptionCertificateInput {
  probability: number;
  current: OptionBranch;
  pass: OptionBranch;
  fail: OptionBranch;
  queryCost: number;
  waitCost: number;
  reserveCost: number;
}

export interface OptionCertificate {
  decision: OptionDecision;
  lowerValue: number;
  upperValue: number;
  actionStable: boolean;
}

/**
 * A shared-baseline certificate for paid information.
 *
 * Every value is in the same unit. The current action is subtracted once,
 * using its upper endpoint for the conservative lower value. The two
 * conditional branches are weighted by the registered probability. Query,
 * waiting and reserve costs are deducted once. A query is authorized only
 * when the lower certificate is positive. Otherwise the controller waits and
 * re-evaluates after the next factual transition.
 */
export function certifyOption(input: OptionCertificateInput): OptionCertificate {
  const { probability: p, current, pass, fail, queryCost, waitCost, reserveCost } = input;
  if (!(Number.isFinite(p) && p >= 0 && p <= 1) ||
      ![current, pass, fail].every(validBranch) ||
      ![queryCost, waitCost, reserveCost].every(x => Number.isFinite(x) && x >= 0)) {
    throw Error('invalid information option');
  }
  const lowerValue = p * pass.lower + (1 - p) * fail.lower
    - current.upper - queryCost - waitCost - reserveCost;
  const upperValue = p * pass.upper + (1 - p) * fail.upper
    - current.lower - queryCost - waitCost - reserveCost;
  const actionStable = current.action === pass.action && current.action === fail.action;
  if (!(lowerValue <= upperValue + 1e-10)) throw Error('non-monotone information certificate');
  return { decision: lowerValue > 1e-10 ? 'query-now' : 'wait',
    lowerValue, upperValue, actionStable };
}

function validBranch(value: OptionBranch): boolean {
  return !!value && Number.isInteger(value.action) && value.action >= 0 &&
    Number.isFinite(value.lower) && Number.isFinite(value.upper) &&
    value.lower <= value.upper + 1e-10;
}

export function optionDigest(value: OptionCertificate): string {
  if (!value || !['query-now', 'wait'].includes(value.decision)) throw Error('invalid option certificate');
  return JSON.stringify(value);
}

export function sameOptionCertificate(a: OptionCertificate, b: OptionCertificate): boolean {
  return isDeepStrictEqual(a, b);
}
