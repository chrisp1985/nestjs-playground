import type {
  ObservedClub,
  TransferCandidate,
} from '../../recruitment/transfer-candidate.dto.js';
import {
  OBSERVED_POSITIONS,
  type ObservedPosition,
} from '../../squad/position-mapping.js';
import type { CompetitiveContextAssessmentService } from '../competitive-context/competitive-context-assessment.service.js';
import type { RecommendationCompetitiveContext } from '../competitive-context/competitive-context.dto.js';
import {
  candidateClubScope,
  targetClubScope,
} from '../competitive-context/competitive-context.scope.js';
import type { LeagueStandingsEvidence } from '../competitive-context/league-standings-evidence.service.js';
import type { TransferFeasibilityAssessment } from '../feasibility/transfer-feasibility.dto.js';
import type { TransferFeasibilityService } from '../feasibility/transfer-feasibility.service.js';
import type { ClubRecruitmentProfile } from '../recruitment-preference/club-recruitment-profile.js';
import type { RecruitmentPreferenceAssessment } from '../recruitment-preference/recruitment-preference.dto.js';
import { assessRecruitmentPreference } from '../recruitment-preference/recruitment-preference.rules.js';
import type { RecruitmentEvidence } from '../recruitment-evidence/recruitment-evidence.service.js';
import type {
  ScoredCandidate,
  SuitabilityScoringService,
} from '../scoring/suitability-scoring.service.js';
import type { DraftSquadNeed } from '../transfer-analysis-draft.dto.js';
import {
  CONFIDENCE_LEVELS,
  PRIORITIES,
  type RecommendationObservedClub,
  type TransferAnalysisCriteria,
} from '../transfer-analysis.dto.js';
import type { AvailableClubEvidence } from '../transfer-analysis.evidence.js';
import type { RecruitmentPool } from './recruitment-pool.service.js';
import {
  assessRanking,
  compareRankingKeys,
  ownPlayerRestriction,
  restrictionOf,
  type RankingAssessment,
  type Restriction,
} from './recruitment-ranking.policy.js';
import type { BudgetEnforcement } from './recruitment-selection.dto.js';

/*
 * From the pool to the ranked list. Pure and deterministic: nothing here
 * comes from the LLM but the needs, whose evidence was verified.
 */

type Need = Pick<DraftSquadNeed, 'position' | 'priority' | 'roleDescription'>;

/** A pooled player, scored for the best of their eligible roles. */
export interface ScoredPlayer {
  candidate: TransferCandidate;
  need: Need;
  scored: ScoredCandidate;
}

/** With everything the ranking policy judges. */
export interface AssessedPlayer extends ScoredPlayer {
  observedClub: RecommendationObservedClub;
  competitiveContext: RecommendationCompetitiveContext;
  feasibility: TransferFeasibilityAssessment;
  preference: RecruitmentPreferenceAssessment;
}

export interface RankedPlayer extends AssessedPlayer {
  ranking: RankingAssessment;
}

export interface PoolEvaluation {
  scored: ScoredPlayer[];
  observedInOwnSquad: number;
  unscorable: number;
  /** Players scored for each role, whether or not it is their best. */
  scoredByRole: ReadonlyMap<ObservedPosition, number>;
}

/**
 * Scores every pooled player for every identified role they were observed
 * starting in, whichever role's search found them, and keeps the best.
 *
 * Scores of different roles come from different, uncalibrated profiles, so
 * the best role is a reproducible convention: score, evidence confidence, the
 * need's priority, then pitch order.
 */
export function evaluatePool(
  pool: Pick<RecruitmentPool, 'candidates' | 'roles'>,
  needs: readonly Need[],
  club: AvailableClubEvidence,
  scoring: Pick<SuitabilityScoringService, 'score'>,
): PoolEvaluation {
  const ownSquad = new Set(
    club.squad.observedSquad.map((player) => player.playerId),
  );
  const ownClubId = club.tactical.club.clubId;
  const searched = new Set(
    pool.roles
      .filter((role) => role.status === 'searched')
      .map((role) => role.position),
  );
  const scored: ScoredPlayer[] = [];
  const scoredByRole = new Map<ObservedPosition, number>();
  let observedInOwnSquad = 0;
  let unscorable = 0;

  for (const candidate of pool.candidates) {
    if (
      ownSquad.has(candidate.playerId) ||
      candidate.mostRecentObservedClub.clubs.some(
        (item) => item.clubId === ownClubId,
      )
    ) {
      observedInOwnSquad++;
      continue;
    }

    const { primary, secondary } = candidate.positions;
    const options = needs.flatMap((need): ScoredPlayer[] => {
      const started = [primary, ...secondary].some(
        (item) => item?.position === need.position && item.starts > 0,
      );

      if (!searched.has(need.position) || !started) {
        return [];
      }

      const result = scoring.score({ ...candidate, role: need.position });

      return result.status === 'scored'
        ? [{ candidate, need, scored: result }]
        : [];
    });

    for (const { need } of options) {
      scoredByRole.set(
        need.position,
        (scoredByRole.get(need.position) ?? 0) + 1,
      );
    }

    const [best] = options.toSorted(compareRoles);

    if (best) {
      scored.push(best);
    } else {
      unscorable++;
    }
  }

  return { scored, observedInOwnSquad, unscorable, scoredByRole };
}

function compareRoles(a: ScoredPlayer, b: ScoredPlayer): number {
  const confidence = ({ scored }: ScoredPlayer) =>
    CONFIDENCE_LEVELS.indexOf(scored.evidenceConfidence.level);

  return (
    b.scored.suitability.score - a.scored.suitability.score ||
    confidence(a) - confidence(b) ||
    PRIORITIES.indexOf(a.need.priority) - PRIORITIES.indexOf(b.need.priority) ||
    OBSERVED_POSITIONS.indexOf(a.need.position) -
      OBSERVED_POSITIONS.indexOf(b.need.position)
  );
}

/** Context, feasibility and preference of every scored player, before any is selected. */
export function assessPlayers(
  players: readonly ScoredPlayer[],
  {
    criteria,
    club,
    standings,
    evidence,
    profile,
    competitiveContext,
    feasibility,
  }: {
    criteria: TransferAnalysisCriteria;
    club: AvailableClubEvidence;
    standings: LeagueStandingsEvidence;
    evidence: RecruitmentEvidence;
    /** The recruiting club's; null when none is configured. */
    profile: ClubRecruitmentProfile | null;
    competitiveContext: Pick<CompetitiveContextAssessmentService, 'assess'>;
    feasibility: Pick<TransferFeasibilityService, 'assess'>;
  },
): AssessedPlayer[] {
  const target = targetClubScope(criteria, club);
  const targetClub = {
    clubId: club.tactical.club.clubId,
    name: club.tactical.club.name,
  };

  return players.map((player) => {
    const { candidate } = player;
    const observedClub = observedClubOf(candidate);
    const context = competitiveContext.assess({
      season: criteria.season,
      target,
      candidate: candidateClubScope(candidate),
      standings,
    });

    return {
      ...player,
      observedClub,
      competitiveContext: context,
      feasibility: feasibility.assess({
        policy: criteria.recruitmentPolicy,
        targetClub,
        player: { playerId: candidate.playerId, name: candidate.name },
        observedClub,
        competitiveContext: context,
        evidence,
      }),
      preference: assessRecruitmentPreference({
        profile,
        playerId: candidate.playerId,
        suitabilityScore: player.scored.suitability.score,
        evidence,
      }),
    };
  });
}

export interface PlayerSelection {
  /** Every player who may be recommended, best first. */
  ranked: RankedPlayer[];
  excluded: Record<Restriction, number>;
}

export function rankPlayers(
  players: readonly AssessedPlayer[],
  recruitingClubId: string,
  enforcement: BudgetEnforcement | null,
): PlayerSelection {
  const excluded = {
    already_at_recruiting_club: 0,
    on_loan_from_recruiting_club: 0,
    excluded_selling_club: 0,
    above_fee_cap: 0,
  };
  const ranked: RankedPlayer[] = [];

  for (const player of players) {
    const { feasibility, observedClub } = player;
    const restriction =
      ownPlayerRestriction(recruitingClubId, observedClub, feasibility) ??
      restrictionOf(feasibility, enforcement);

    if (restriction) {
      excluded[restriction]++;
    } else {
      ranked.push({ ...player, ranking: assessRanking(feasibility) });
    }
  }

  const key = ({ ranking, scored, candidate, preference }: RankedPlayer) => ({
    tier: ranking.tier,
    rankingScore: preference.adjustment.rankingScore,
    score: scored.suitability.score,
    confidence: scored.evidenceConfidence.level,
    minutes: candidate.appearances.minutesPlayed.total ?? 0,
    playerId: candidate.playerId,
  });

  return {
    ranked: ranked.toSorted((a, b) => compareRankingKeys(key(a), key(b))),
    excluded,
  };
}

/** Null without a requested maximum fee; advisory unless strict was asked. */
export function budgetEnforcement({
  recruitmentPolicy,
}: Pick<
  TransferAnalysisCriteria,
  'recruitmentPolicy'
>): BudgetEnforcement | null {
  return (recruitmentPolicy?.maxFeePerPlayerGbp ?? null) === null
    ? null
    : (recruitmentPolicy?.budgetEnforcement ?? 'advisory');
}

function observedClubOf({
  mostRecentObservedClub: recent,
}: TransferCandidate): RecommendationObservedClub {
  const reference = ({ clubId, name }: ObservedClub) => ({ clubId, name });

  return {
    status: recent.status,
    club: recent.club && reference(recent.club),
    clubs: recent.clubs.map(reference),
    lastAppearanceDate: recent.lastAppearanceAt.toISOString().slice(0, 10),
  };
}
