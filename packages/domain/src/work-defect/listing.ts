import type { WorkDefectRecord } from "./work-defect";

/**
 * The operator's listing of work defects (PT-16c, ADR-0248). Reading them across organizations is an operator's
 * privilege, so every organization listed gets an audit entry naming the declared operator, why and how many of its
 * records were listed, written in the same transaction as the read.
 */

export const WORK_DEFECT_LISTED_AUDIT_ACTION = "work_defect.listed";

export interface WorkDefectListingRequest {
  /** Inclusive, against each record's `createdAt`. */
  readonly since: Date;
  /** One organization's records, or every organization's when `null`. */
  readonly organizationId: string | null;
  readonly operator: { readonly name: string; readonly reason: string };
}

/** A record as listed: what was recorded, and when. */
export type ListedWorkDefect = WorkDefectRecord & { readonly createdAt: Date };

export interface WorkDefectListing {
  /**
   * The records made at or after `since`, oldest first, and one audit entry per organization listed, in one
   * transaction: nothing is returned unless every audit entry was written. An empty result audits nothing.
   */
  listForOperator(request: WorkDefectListingRequest): Promise<readonly ListedWorkDefect[]>;
}
