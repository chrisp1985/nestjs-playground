import type { CompletedTransfer } from '../recruitment-evidence/recruitment-evidence.types.js';
import type { RecommendationObservedClub } from '../transfer-analysis.dto.js';
import type {
  Cited,
  RecentTransferStatus,
} from './transfer-feasibility.dto.js';
import {
  citeTransfers,
  daysBetween,
  laterDocumentedClubIds,
  recentTransferFinding,
  unknownFinding,
  used,
  type Finding,
  type OverridingGap,
} from './transfer-feasibility.rules.js';

/*
 * How completed transfers are judged, by the ranking policy version a result
 * was made with. Only the validation of stored results uses the old rules.
 */

export interface TransferRules {
  cite(
    records: readonly CompletedTransfer[],
    assessedOn: string,
  ): Cited<CompletedTransfer>[];
  finding(
    evidence: readonly Cited<CompletedTransfer>[],
    assessedOn: string,
    windowDays: number,
    gap: OverridingGap | null,
  ): Finding<RecentTransferStatus>;
  laterClubIds(
    observed: Pick<RecommendationObservedClub, 'clubs' | 'lastAppearanceDate'>,
    transfers: readonly Cited<CompletedTransfer>[],
  ): string[];
}

export const CURRENT_TRANSFER_RULES: TransferRules = {
  cite: citeTransfers,
  finding: recentTransferFinding,
  laterClubIds: laterDocumentedClubIds,
};

/**
 * Before ranking policy 1.2.0: every transfer of the latest date was used, and
 * two destinations always conflicted. Frozen: do not change these.
 */
export const LEGACY_TRANSFER_RULES: TransferRules = {
  cite(records, assessedOn) {
    const latest = records
      .filter((record) => record.asOfDate <= assessedOn)
      .map((record) => record.completedDate)
      .toSorted()
      .at(-1);

    return records.map((record) => ({
      ...record,
      use:
        record.asOfDate > assessedOn
          ? 'future_dated'
          : record.completedDate === latest
            ? 'used'
            : 'superseded',
    }));
  },

  finding(evidence, assessedOn, windowDays, gap) {
    const latest = used(evidence);

    if (gap !== null || latest.length === 0) {
      return unknownFinding(evidence, gap);
    }

    if (new Set(latest.map((item) => item.toClubId)).size > 1) {
      return { status: 'conflicting', reason: null };
    }

    return {
      status:
        daysBetween(latest[0].completedDate, assessedOn) <= windowDays
          ? 'recent_transfer'
          : 'older_transfer',
      reason: null,
    };
  },

  laterClubIds(observed, transfers) {
    const later = used(transfers)
      .filter(
        ({ completedDate, toClubId }) =>
          completedDate >= observed.lastAppearanceDate &&
          !observed.clubs.some(({ clubId }) => clubId === toClubId),
      )
      .map(({ toClubId }) => toClubId);

    return [...new Set(later)];
  },
};
