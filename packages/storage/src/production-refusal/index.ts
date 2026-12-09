/**
 * The adapters' production refusal, alone (ADR-0246): the production worker's store imports it here, not through the
 * package's root, so the worker's bundle holds nothing else the root re-exports.
 */
export { assertNotProduction, NonProductionAdapterError } from "../production-guard";
export type { ProductionGuardOptions } from "../production-guard";
