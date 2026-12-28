import { Inject, Injectable } from '@nestjs/common';
import type { RecommendationCompetitiveContext } from '../competitive-context/competitive-context.dto.js';
import type { RecruitmentEvidence } from '../recruitment-evidence/recruitment-evidence.service.js';
import type {
  AvailabilityReport,
  ClubReputationAssessment,
  ClubRivalry,
  CompletedTransfer,
  EvidenceProvenance,
  TransferFeeEstimate,
} from '../recruitment-evidence/recruitment-evidence.types.js';
import type {
  ObservedClubReference,
  RecommendationObservedClub,
  RecommendedPlayer,
  RecruitmentPolicy,
} from '../transfer-analysis.dto.js';
import type {
  Cited,
  FeasibilityGap,
  FeasibilitySignals,
  FeeAssessment,
  PolicyAssessment,
  PolicyFlag,
  SportingSignal,
  TransferFeasibilityAssessment,
} from './transfer-feasibility.dto.js';
import {
  availabilityFinding,
  citeBySource,
  citeReputations,
  citeRivalries,
  citeTransfers,
  feeFinding,
  laterDocumentedClubIds,
  policyFlags,
  policyStatus,
  recentTransferFinding,
  reputationFinding,
  rivalryFinding,
  sportingStatus,
  used,
  type OverridingGap,
} from './transfer-feasibility.rules.js';
import {
  thresholdIssues,
  TRANSFER_FEASIBILITY_THRESHOLDS,
  type TransferFeasibilityThresholds,
} from './transfer-feasibility.thresholds.js';

export interface TransferFeasibilityInput {
  /** Absent when the request has none. */
  policy?: RecruitmentPolicy;
  targetClub: ObservedClubReference;
  player: RecommendedPlayer;
  observedClub: RecommendationObservedClub;
  competitiveContext?: RecommendationCompetitiveContext;
  /** May cover other players and clubs too. */
  evidence: RecruitmentEvidence;
}

/** Records of one kind quoted per player or club, the most recent first. */
export const MAX_CITED_RECORDS = 10;

/**
 * Assesses one transfer against the requested policy and the evidence held.
 * Deterministic and free of I/O: the evidence, and the date it is judged on,
 * are gathered beforehand (see RecruitmentEvidenceService).
 *
 * Plays no part in suitability. It decides nothing itself: see
 * selection/recruitment-ranking.policy.ts for what follows from it.
 */
@Injectable()
export class TransferFeasibilityService {
  constructor(
    @Inject(TRANSFER_FEASIBILITY_THRESHOLDS)
    private readonly thresholds: TransferFeasibilityThresholds,
  ) {
    const issues = thresholdIssues(thresholds);

    if (issues.length > 0) {
      throw new Error(
        `Invalid transfer feasibility thresholds: ${issues.join('; ')}`,
      );
    }
  }

  assess(input: TransferFeasibilityInput): TransferFeasibilityAssessment {
    const { policy, observedClub, competitiveContext, evidence } = input;
    const { assessedOn } = evidence;
    const cited = citeEvidence(input, this.thresholds);
    const name = clubNames(input);
    const fee = feeAssessment(
      policy?.maxFeePerPlayerGbp ?? null,
      cited.feeEstimates,
      lookupGap(evidence),
    );

    return {
      basis: 'application_rules',
      assessedOn,
      thresholds: { ...this.thresholds },
      policy: policyAssessment(input, cited.completedTransfers, fee, name),
      fee,
      signals: {
        rivalry: rivalrySignal(input, cited.rivalries),
        recentTransfer: recentTransferSignal(
          cited.completedTransfers,
          assessedOn,
          this.thresholds.recentTransferWindowDays,
          lookupGap(evidence),
          name,
        ),
        availability: availabilitySignal(
          cited.availabilityReports,
          lookupGap(evidence),
        ),
        reputation: reputationSignal(input, cited.reputationAssessments),
        sporting: sportingSignal(
          competitiveContext,
          this.thresholds.materialPointsPerGameDifference,
        ),
      },
      limitations: limitations(
        policy,
        laterDocumentedClubIds(observedClub, cited.completedTransfers),
        cited.truncated,
        name,
      ),
    };
  }
}

// --- Evidence ----------------------------------------------------------------

/** The records about this player and these two clubs, labelled with their use. */
function citeEvidence(
  { targetClub, player, observedClub, evidence }: TransferFeasibilityInput,
  thresholds: TransferFeasibilityThresholds,
) {
  const { assessedOn, records } = evidence;
  const sellingClubId = observedClub.club?.clubId;
  const ofPlayer = ({ playerId }: { playerId: string }) =>
    playerId === player.playerId;
  let truncated = false;
  const recent = <T extends EvidenceProvenance>(items: readonly T[]): T[] => {
    truncated ||= items.length > MAX_CITED_RECORDS;

    // A stable order, whatever order the source returned.
    return items
      .toSorted(
        (a, b) =>
          compare(b.asOfDate, a.asOfDate) || compare(a.recordId, b.recordId),
      )
      .slice(0, MAX_CITED_RECORDS);
  };
  const reputationOf = (clubId: string | undefined) =>
    recent(
      records.reputationAssessments.filter((item) => item.clubId === clubId),
    );

  return {
    feeEstimates: citeBySource(
      recent(records.feeEstimates.filter(ofPlayer)),
      assessedOn,
      thresholds.feeEstimateMaxAgeDays,
    ),
    // Nothing is cited about the clubs while the selling club is ambiguous.
    rivalries: citeRivalries(
      recent(
        records.rivalries.filter(
          ({ clubIds }) =>
            sellingClubId !== undefined &&
            clubIds.includes(sellingClubId) &&
            clubIds.includes(targetClub.clubId),
        ),
      ),
      assessedOn,
    ),
    reputationAssessments: citeReputations(
      sellingClubId === undefined
        ? []
        : [...reputationOf(targetClub.clubId), ...reputationOf(sellingClubId)],
      assessedOn,
      thresholds.reputationMaxAgeDays,
    ),
    completedTransfers: citeTransfers(
      recent(records.completedTransfers.filter(ofPlayer)),
      assessedOn,
    ),
    availabilityReports: citeBySource(
      recent(records.availabilityReports.filter(ofPlayer)),
      assessedOn,
      thresholds.availabilityMaxAgeDays,
    ),
    truncated,
  };
}

function lookupGap({ status }: RecruitmentEvidence): OverridingGap | null {
  return status === 'failed' ? 'lookup_failed' : null;
}

/** For findings about the selling club, which an ambiguous one prevents. */
function clubGap({
  evidence,
  observedClub,
}: TransferFeasibilityInput): OverridingGap | null {
  return observedClub.club === null ? 'ambiguous_club' : lookupGap(evidence);
}

// --- Fee ---------------------------------------------------------------------

function feeAssessment(
  maxFeePerPlayerGbp: number | null,
  evidence: Cited<TransferFeeEstimate>[],
  gap: OverridingGap | null,
): FeeAssessment {
  const finding = feeFinding(maxFeePerPlayerGbp, evidence, gap);
  const { estimatedRangeGbp: range, conflictingEstimates } = finding;
  const estimate =
    range &&
    `The estimated fee is ${gbp(range.minGbp)} to ${gbp(range.maxGbp)}${conflictingEstimates ? ', from sources that disagree' : ''}`;
  const cap =
    maxFeePerPlayerGbp !== null &&
    `the requested maximum of ${gbp(maxFeePerPlayerGbp)} per player`;
  const caveat =
    'An estimate is not an asking price, and this does not establish that the transfer is affordable.';

  const statement = () => {
    switch (finding.status) {
      case 'within_estimate':
        return `${estimate}, all within ${cap}. ${caveat}`;
      case 'above_estimate':
        return `${estimate}, all above ${cap}. ${caveat}`;
      case 'overlaps_budget':
        return `${estimate}, and ${cap} lies within that range, so the fee could be on either side of it. ${caveat}`;
      case 'unknown':
        return finding.reason === 'no_fee_cap_requested'
          ? `Not compared: no maximum fee per player was requested.${estimate ? ` ${estimate}. ${caveat}` : ''}`
          : `Unknown: ${describeGap(finding.reason!, 'fee estimate')} The fee is not assumed to be zero, nor within ${cap}.`;
    }
  };

  return { ...finding, maxFeePerPlayerGbp, statement: statement(), evidence };
}

// --- Signals -----------------------------------------------------------------

function rivalrySignal(
  input: TransferFeasibilityInput,
  evidence: Cited<ClubRivalry>[],
): FeasibilitySignals['rivalry'] {
  const finding = rivalryFinding(evidence, clubGap(input));

  return {
    ...finding,
    statement:
      finding.status === 'documented'
        ? `A rivalry between ${input.targetClub.name} and ${input.observedClub.club!.name} is documented, which can make a direct transfer harder to agree. It does not rule one out.`
        : `Unknown: ${describeGap(finding.reason!, 'rivalry record for these clubs')} This does not show that the clubs are not rivals.`,
    evidence,
  };
}

function recentTransferSignal(
  evidence: Cited<CompletedTransfer>[],
  assessedOn: string,
  windowDays: number,
  gap: OverridingGap | null,
  name: (clubId: string) => string,
): FeasibilitySignals['recentTransfer'] {
  const finding = recentTransferFinding(evidence, assessedOn, windowDays, gap);
  const [latest] = used(evidence);
  const kind = { permanent: 'permanent transfer', loan: 'loan' };
  const move =
    latest &&
    `The latest documented completed move is a ${latest.type === 'not_stated' ? 'transfer' : kind[latest.type]} to ${name(latest.toClubId)} on ${latest.completedDate}`;

  const statement = () => {
    switch (finding.status) {
      case 'recent_transfer':
        return `${move}, within the last ${windowDays} days. A club may be reluctant to part with a recent signing, but this does not show that the player is unavailable.`;
      case 'older_transfer':
        return `${move}, more than ${windowDays} days ago. A later move that is not recorded cannot be ruled out.`;
      case 'conflicting':
        return `Sources give different destinations for the latest documented move, on ${latest.completedDate}, so none is relied on.`;
      case 'unknown':
        return `Unknown: ${describeGap(finding.reason!, 'completed transfer')} When the player signed is not inferred from observed matches.`;
    }
  };

  return { ...finding, statement: statement(), evidence };
}

function availabilitySignal(
  evidence: Cited<AvailabilityReport>[],
  gap: OverridingGap | null,
): FeasibilitySignals['availability'] {
  const finding = availabilityFinding(evidence, gap);
  const sources = [...new Set(used(evidence).map((item) => item.source))];

  const statement = () => {
    switch (finding.status) {
      case 'reported_available':
        return `Reported as available by ${sources.join(', ')}. A report does not guarantee that terms could be agreed.`;
      case 'reported_unavailable':
        return `Reported as unavailable by ${sources.join(', ')}. A club's position can change, so this does not prove a transfer impossible.`;
      case 'conflicting':
        return `Current reports disagree on whether the player is available (${sources.join(', ')}), and none is preferred.`;
      case 'unknown':
        return `Unknown: ${describeGap(finding.reason!, 'availability report')} The player is assumed neither available nor unavailable.`;
    }
  };

  return { ...finding, statement: statement(), evidence };
}

function reputationSignal(
  input: TransferFeasibilityInput,
  evidence: Cited<ClubReputationAssessment>[],
): FeasibilitySignals['reputation'] {
  const { targetClub, observedClub } = input;
  const finding = reputationFinding(
    targetClub.clubId,
    evidence,
    clubGap(input),
  );
  const methodologies = [
    ...new Set(
      used(evidence).map(
        ({ methodology }) => `${methodology.name} ${methodology.version}`,
      ),
    ),
  ].join(', ');
  const clubs = `${targetClub.name} and ${observedClub.club?.name}`;

  const statement = () => {
    switch (finding.status) {
      case 'target_materially_lower':
        return `${targetClub.name} is rated materially below ${observedClub.club!.name} (${methodologies}), which may make the move less attractive. It does not show that the player is unwilling.`;
      case 'target_materially_higher':
        return `${targetClub.name} is rated materially above ${observedClub.club!.name} (${methodologies}). It does not show that the player is willing.`;
      case 'no_material_difference':
        return `${clubs} are rated without a material difference (${methodologies}).`;
      case 'conflicting':
        return `Comparable ratings of ${clubs} disagree on the difference between them (${methodologies}), and none is preferred.`;
      case 'unknown':
        return `Unknown: ${describeGap(finding.reason!, 'reputation score for each of the two clubs')} League standings are not used as a substitute.`;
    }
  };

  return { ...finding, statement: statement(), evidence };
}

function sportingSignal(
  context: RecommendationCompetitiveContext | undefined,
  threshold: number,
): SportingSignal {
  const status = sportingStatus(context, threshold);
  const gap =
    context?.comparison.kind === 'same_league'
      ? Math.abs(context.comparison.pointsPerGameDifference).toFixed(2)
      : '';

  switch (status) {
    case 'material_step_down':
      return {
        status,
        statement: `The recruiting club earns ${gap} points per game fewer than the player's most recent observed club in the same league, at or above the ${threshold} treated as material. This is a possible sporting barrier, not evidence that the player is unwilling.`,
      };
    case 'minor_step_down':
      return {
        status,
        statement: `The recruiting club earns ${gap} points per game fewer than the player's most recent observed club in the same league, below the ${threshold} treated as material.`,
      };
    case 'not_indicated':
    case 'not_assessed':
      return {
        status,
        statement:
          context?.sportingBarrier.statement ??
          'Not assessed: there is no competitive context.',
      };
  }
}

function describeGap(gap: FeasibilityGap, record: string): string {
  switch (gap) {
    case 'no_evidence':
      return `no ${record} is held.`;
    case 'no_current_evidence':
      return `every ${record} held is out of date or dated in the future.`;
    case 'different_methodologies':
      return 'the reputation scores held for the two clubs were made with different methodologies, which are not comparable.';
    case 'ambiguous_club':
      return "the player's most recent observed club is ambiguous, and none is chosen.";
    case 'no_fee_cap_requested':
      return 'no maximum fee per player was requested.';
    case 'lookup_failed':
      return 'the recruitment evidence could not be read, which is a technical failure.';
  }
}

// --- Policy ------------------------------------------------------------------

function policyAssessment(
  { policy, observedClub }: TransferFeasibilityInput,
  transfers: Cited<CompletedTransfer>[],
  fee: FeeAssessment,
  name: (clubId: string) => string,
): PolicyAssessment {
  const flags = policyFlags(policy, observedClub, transfers, fee.status);

  return {
    status: policyStatus(policy, flags),
    appliedToSelection: policy !== undefined,
    flags: flags.map((flag) => ({
      ...flag,
      statement: describeFlag(flag, name),
    })),
  };
}

function describeFlag(
  { code, clubIds }: Omit<PolicyFlag, 'statement'>,
  name: (clubId: string) => string,
): string {
  const clubs = clubIds.map(name).join(', ');

  switch (code) {
    case 'excluded_selling_club':
      return `The request excludes buying from ${clubs}, where the player was most recently observed.`;
    case 'possible_excluded_selling_club':
      return `The request excludes buying from ${clubs}, which may be the player's club: the evidence of the current club is not conclusive.`;
    case 'fee_estimate_above_cap':
      return 'The whole estimated fee range is above the requested maximum per player. The range is an estimate, so this is a flag and not a proven breach.';
    case 'fee_estimate_overlaps_cap':
      return 'The requested maximum per player lies within the estimated fee range.';
    case 'fee_cap_not_checked':
      return 'The requested maximum fee per player could not be checked, because the fee is unknown.';
  }
}

// --- Limitations -------------------------------------------------------------

function limitations(
  policy: RecruitmentPolicy | undefined,
  laterClubIds: readonly string[],
  truncated: boolean,
  name: (clubId: string) => string,
): string[] {
  return [
    'Each finding stands alone. They are not combined into a probability, a score or an overall verdict, and none proves the transfer possible or impossible.',
    'An unknown finding means that evidence is missing. It is neither favourable nor unfavourable.',
    'The selling club is taken to be the most recent observed club, which does not establish current registration.',
    ...(policy
      ? [
          'The recruitment policy is a scenario set in the request, not a verified club budget. It was applied when the candidates were selected and ranked.',
        ]
      : []),
    ...(policy && policy.maxFeePerPlayerGbp !== null
      ? [
          'The maximum fee applies to each player on its own. It is not a total transfer budget, and fees are not added up across recommendations. Wages, agent fees and other costs are not covered.',
        ]
      : []),
    ...(laterClubIds.length > 0
      ? [
          `A move to ${laterClubIds.map(name).join(', ')} is documented on or after the player's last observed match, so the most recent observed club may be out of date.`,
        ]
      : []),
    ...(truncated
      ? [
          `Only the ${MAX_CITED_RECORDS} most recent records of a kind are considered, and older ones are left out.`,
        ]
      : []),
  ];
}

// --- Helpers -----------------------------------------------------------------

/** The names the analysis knows; any other club is given by its id. */
function clubNames({
  targetClub,
  observedClub,
}: TransferFeasibilityInput): (clubId: string) => string {
  const names = new Map(
    [targetClub, ...observedClub.clubs].map((club) => [club.clubId, club.name]),
  );

  return (clubId) => names.get(clubId) ?? `club ${clubId}`;
}

function gbp(amount: number): string {
  return `£${amount.toLocaleString('en-GB')}`;
}

/** By code unit, so the order does not depend on the locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
