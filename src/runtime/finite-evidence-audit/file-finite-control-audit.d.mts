/** Validates untrusted state before independently recomputing all metrics. */
export function auditFileFiniteControlState(state: unknown): {pairs:number;goals:number;queries:number;tariffCost:number;tariffNet:number;originalGoalBrier:number;[key:string]:unknown};
