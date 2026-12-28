import type { PlayerPositionFrequency } from '../../../football/squad/squad-analysis.dto.js';
import {
    ADDITIVE_METRICS,
    AVERAGE_METRICS,
    minutesBasisOf,
    WEIGHTED_AVERAGE_METRICS,
    type AdditiveMetricKey,
    type AverageMetricKey,
    type MetricCoverage,
    type MinutesBasis,
    type WeightedAverageMetricKey,
} from '../../../football/statistics/player-metrics.js';
import type {
    PlayerAdvancedStatistics,
    PlayerAppearanceSummary,
    PlayerCoreStatistics,
} from '../../../football/statistics/player-statistics.dto.js';

/*
 * Compact, JSON-serialisable representations of football service results
 * for the LLM. The services' own results repeat the same coverage object for
 * every metric and carry image URLs, raw provider ids and timestamps the LLM
 * does not need; a squad or a candidate list therefore runs to tens or
 * hundreds of kilobytes. These representations keep every value, every null
 * and every coverage count, in less space:
 *
 * - Metric coverage is stated once per minutes basis, with the metrics whose
 *   coverage differs listed individually (lossless).
 * - Derived decimals (per-90s, averages, shares) are rounded to 3 places.
 * - Dates are UTC kick-off dates (YYYY-MM-DD).
 */

export const DECIMALS = 3;

export function round(value: number | null): number | null {
    if (value === null) {
        return null;
    }

    const factor = 10 ** DECIMALS;

    return Math.round(value * factor) / factor;
}

export function isoDate(value: Date | null): string | null {
    return value === null ? null : value.toISOString().slice(0, 10);
}

// --- Metric catalogue, for tool descriptions --------------------------------

type PlayerMetricKey =
    | AdditiveMetricKey
    | AverageMetricKey
    | WeightedAverageMetricKey;

/**
 * Units of every catalogued player metric. Typed against the catalogue, so a
 * metric added there without a unit here fails to compile.
 */
const PLAYER_METRIC_UNITS: Readonly<Record<PlayerMetricKey, string>> = {
    goals: 'goals',
    assists: 'assists',
    expectedGoals: 'expected goals (xG)',
    expectedAssists: 'expected assists (xA)',
    passes: 'pass attempts',
    progressivePasses: 'progressive passes',
    keyPasses: 'key passes',
    throughBalls: 'through balls',
    crosses: 'crosses',
    progressiveCarries: 'progressive carries',
    takeOns: 'take-on attempts',
    successfulTakeOns: 'successful take-ons',
    chancesCreated: 'chances created',
    tackles: 'tackles',
    interceptions: 'interceptions',
    clearances: 'clearances',
    blocks: 'blocks',
    duelsWon: 'duels won',
    aerials: 'aerial duels contested',
    aerialsWon: 'aerial duels won',
    averageRating:
        'provider match rating, mean over reporting appearances (provider scale)',
    passAccuracy:
        'percentage (0-100) of attempted passes completed, weighted by pass attempts',
};

function describeMetrics(
    keys: readonly PlayerMetricKey[],
): string {
    return keys
        .map((key) => `${key} (${PLAYER_METRIC_UNITS[key]})`)
        .join(', ');
}

function metricsWithBasis(basis: MinutesBasis): PlayerMetricKey[] {
    return [
        ...Object.entries(ADDITIVE_METRICS)
            .filter(([, source]) => minutesBasisOf(source) === basis)
            .map(([key]) => key as PlayerMetricKey),
        ...Object.entries(AVERAGE_METRICS)
            .filter(([, source]) => minutesBasisOf(source) === basis)
            .map(([key]) => key as PlayerMetricKey),
        ...Object.entries(WEIGHTED_AVERAGE_METRICS)
            .filter(([, metric]) => minutesBasisOf(metric.value) === basis)
            .map(([key]) => key as PlayerMetricKey),
    ];
}

/**
 * Player metric units and minutes bases, generated from the shared metric
 * catalogue: what every tool reporting player metrics needs.
 */
export const PLAYER_METRIC_UNITS_NOTE =
    'Player metrics. Standard feed, per-90 over minutes_played: ' +
    `${describeMetrics(metricsWithBasis('minutes_played'))}. ` +
    'Advanced feed, per-90 over advanced_minutes_played (the advanced ' +
    'feed\'s own minutes, which include stoppage time): ' +
    `${describeMetrics(metricsWithBasis('advanced_minutes_played'))}.`;

/**
 * How the layout of compactPlayerMetrics maps to the ids of the candidate
 * metric catalogue. The result groups metrics by aggregate (per90.goals), but
 * an id names the metric first (goals.per90). Shared by the tool description
 * and the club analysis prompt.
 */
export const PLAYER_METRIC_ID_NOTE =
    'Player metric ids are not result paths: the id puts the metric name ' +
    'first. Result per90.goals has id goals.per90 and totals.goals has id ' +
    'goals.total, likewise for every metric in per90 and totals. ' +
    'averages.<name> and weightedAverages.<name>.value have the bare id ' +
    '<name> (averageRating, passAccuracy). appearances.matches has id ' +
    'appearances, appearances.starts has id starts, and ' +
    'appearances.minutesPlayed.total has id minutesPlayed. Nothing else in ' +
    'the result (such as weightTotal or coverage) has an id.';

/** The same for the metrics of the team tactical profile. */
export const TEAM_METRIC_ID_NOTE =
    'Team metric ids are category.metric, without the leading "metrics" and ' +
    'without the aggregate, which is the measure: result ' +
    'metrics.passing.passes.perMatch is metric passing.passes with measure ' +
    'per_match, its total is measure total, and ' +
    'metrics.passing.passAccuracy.value is metric passing.passAccuracy with ' +
    'measure value. Nothing else in a metric (weightTotal, numeratorTotal, ' +
    'denominatorTotal, meanOfMatchValues) can be referenced.';

/**
 * Player metric semantics, including the layout of compactPlayerMetrics
 * (totals, per90, averages, coverage), for the detailed statistics tool.
 */
export const PLAYER_METRIC_GLOSSARY =
    `${PLAYER_METRIC_UNITS_NOTE} ` +
    `Additive metrics (${Object.keys(ADDITIVE_METRICS).join(', ')}) appear ` +
    'in `totals` (sum over appearances that reported them) and `per90` ' +
    '(over appearances that reported them with positive minutes in their ' +
    'basis: usually not total / minutes * 90). Averages ' +
    `(${Object.keys(AVERAGE_METRICS).join(', ')}) and weighted averages ` +
    `(${Object.keys(WEIGHTED_AVERAGE_METRICS).join(', ')}, with the weight ` +
    'total) are means over reporting appearances. Null means not reported, ' +
    'never zero. A metric\'s coverage is coverage.byMinutesBasis[its basis] ' +
    'unless the metric is listed in coverage.exceptions: matchesWithData = ' +
    'appearances that reported it, matchesWithMinutes and minutesWithData = ' +
    'the per-90-eligible subset and its minutes. ' +
    PLAYER_METRIC_ID_NOTE;

// --- Player metrics ----------------------------------------------------------

export interface CompactCoverage {
    matchesWithData: number;
    matchesWithMinutes: number;
    minutesWithData: number;
}

export interface CompactCoverageException extends CompactCoverage {
    minutesBasis: MinutesBasis;
}

export interface CompactPlayerMetrics {
    appearances: PlayerAppearanceSummary;
    totals: Record<AdditiveMetricKey, number | null>;
    per90: Record<AdditiveMetricKey, number | null>;
    averages: Record<AverageMetricKey, number | null>;
    weightedAverages: Record<
        WeightedAverageMetricKey,
        { value: number | null; weightTotal: number | null }
    >;
    coverage: {
        byMinutesBasis: Partial<Record<MinutesBasis, CompactCoverage>>;
        exceptions: Partial<Record<PlayerMetricKey, CompactCoverageException>>;
    };
}

export interface PlayerStatisticsSections {
    appearances: PlayerAppearanceSummary;
    core: PlayerCoreStatistics;
    advanced: PlayerAdvancedStatistics;
}

export function compactPlayerMetrics({
    appearances,
    core,
    advanced,
}: PlayerStatisticsSections): CompactPlayerMetrics {
    // Section keys are the catalogue keys (see toPlayerStatisticsSections).
    const statistics = { ...core, ...advanced };
    const totals = {} as CompactPlayerMetrics['totals'];
    const per90 = {} as CompactPlayerMetrics['per90'];
    const averages = {} as CompactPlayerMetrics['averages'];
    const weightedAverages = {} as CompactPlayerMetrics['weightedAverages'];
    const coverages: [PlayerMetricKey, MetricCoverage][] = [];

    for (const key of Object.keys(ADDITIVE_METRICS) as AdditiveMetricKey[]) {
        const statistic = statistics[key];

        totals[key] = round(statistic.total);
        per90[key] = round(statistic.per90);
        coverages.push([key, statistic.coverage]);
    }

    for (const key of Object.keys(AVERAGE_METRICS) as AverageMetricKey[]) {
        const statistic = statistics[key];

        averages[key] = round(statistic.value);
        coverages.push([key, statistic.coverage]);
    }

    for (const key of Object.keys(
        WEIGHTED_AVERAGE_METRICS,
    ) as WeightedAverageMetricKey[]) {
        const statistic = statistics[key];

        weightedAverages[key] = {
            value: round(statistic.value),
            weightTotal: round(statistic.weightTotal),
        };
        coverages.push([key, statistic.coverage]);
    }

    return {
        appearances,
        totals,
        per90,
        averages,
        weightedAverages,
        coverage: compactCoverage(coverages),
    };
}

/**
 * The most common coverage of each minutes basis, and every metric whose
 * coverage differs from it. Lossless: each metric's coverage can be read
 * back exactly.
 */
function compactCoverage(
    coverages: readonly [PlayerMetricKey, MetricCoverage][],
): CompactPlayerMetrics['coverage'] {
    const signature = (coverage: MetricCoverage) =>
        `${coverage.matchesWithData}|${coverage.matchesWithMinutes}|${coverage.minutesWithData}`;
    const counts = new Map<MinutesBasis, Map<string, number>>();

    for (const [, coverage] of coverages) {
        const byBasis =
            counts.get(coverage.minutesBasis) ?? new Map<string, number>();

        byBasis.set(
            signature(coverage),
            (byBasis.get(signature(coverage)) ?? 0) + 1,
        );
        counts.set(coverage.minutesBasis, byBasis);
    }

    const baseline = new Map<MinutesBasis, string>();

    for (const [basis, byBasis] of counts) {
        // Most common; ties go to the first seen (catalogue order).
        const [best] = [...byBasis].reduce((a, b) => (b[1] > a[1] ? b : a));

        baseline.set(basis, best);
    }

    const byMinutesBasis: CompactPlayerMetrics['coverage']['byMinutesBasis'] =
        {};
    const exceptions: CompactPlayerMetrics['coverage']['exceptions'] = {};

    for (const [key, coverage] of coverages) {
        const values = {
            matchesWithData: coverage.matchesWithData,
            matchesWithMinutes: coverage.matchesWithMinutes,
            minutesWithData: coverage.minutesWithData,
        };

        if (signature(coverage) !== baseline.get(coverage.minutesBasis)) {
            exceptions[key] = { ...values, minutesBasis: coverage.minutesBasis };
        } else {
            byMinutesBasis[coverage.minutesBasis] ??= values;
        }
    }

    return { byMinutesBasis, exceptions };
}

// --- Positions ---------------------------------------------------------------

export interface CompactPositionFrequency {
    position: PlayerPositionFrequency['position'];
    starts: number;
    /** Share of the player's line-up starts, percent. */
    shareOfStartsPct: number | null;
    lastStartDate: string;
}

export interface CompactPlayerPositions {
    lineupStarts: number;
    primary: CompactPositionFrequency | null;
    primaryTied: boolean;
    secondary: CompactPositionFrequency[];
    /** Starts with a missing or unrecognised position id. */
    unknownStarts: number;
}

export function compactPositionFrequency(
    frequency: PlayerPositionFrequency,
): CompactPositionFrequency {
    return {
        position: frequency.position,
        starts: frequency.starts,
        shareOfStartsPct: frequency.shareOfStarts.percentage,
        lastStartDate: isoDate(frequency.mostRecentStartAt)!,
    };
}

export function compactPlayerPositions(positions: {
    lineupStarts: number;
    primary: PlayerPositionFrequency | null;
    primaryTied: boolean;
    secondary: PlayerPositionFrequency[];
    unknown: PlayerPositionFrequency | null;
}): CompactPlayerPositions {
    return {
        lineupStarts: positions.lineupStarts,
        primary: positions.primary
            ? compactPositionFrequency(positions.primary)
            : null,
        primaryTied: positions.primaryTied,
        secondary: positions.secondary.map(compactPositionFrequency),
        unknownStarts: positions.unknown?.starts ?? 0,
    };
}

export const OBSERVED_POSITION_EXPLANATION =
    'Positions are OBSERVED starting formation slots in ingested matches, ' +
    'mapped with a provisional table (the provider publishes no position ' +
    'catalogue). They are not natural, preferred or registered positions; ' +
    'substitute appearances carry no position evidence and players can move ' +
    'after kick-off. "primary" is merely the most frequent observed starting ' +
    'slot.';

export const OBSERVED_CLUB_EXPLANATION =
    'Club membership is OBSERVED from appearances in ingested matches only. ' +
    'It does not establish current registration, contract or squad ' +
    'membership: transfers, loans and departures after the last ingested ' +
    'match, or in matches that were not ingested, are not visible.';

// --- Limitations -------------------------------------------------------------

export interface Limitation {
    code: string;
    message: string;
}

/**
 * Splits a service's limitations into the data-dependent ones, kept in full,
 * and the standing ones, which apply to every result and are reduced to their
 * codes: the tool description explains them once, instead of every result
 * repeating the same paragraphs.
 */
export function splitLimitations<T extends Limitation>(
    limitations: readonly T[],
    standing: readonly Limitation[],
): { limitations: T[]; standingLimitations: string[] } {
    const standingCodes = new Set(standing.map((item) => item.code));

    return {
        limitations: limitations.filter(
            (item) => !standingCodes.has(item.code),
        ),
        standingLimitations: limitations
            .filter((item) => standingCodes.has(item.code))
            .map((item) => item.code),
    };
}

export const STANDING_LIMITATIONS_NOTE =
    'standingLimitations lists the codes of caveats that apply to every ' +
    'result, as described here; limitations holds, in full, those that ' +
    'depend on the data in scope.';

// --- Summaries ---------------------------------------------------------------

/** Minutes are a MinutesTotal: total is null when no appearance reported them. */
export interface CompactAppearances {
    matches: number;
    starts: number;
    matchesWithLineupData: number;
    minutesPlayed: PlayerAppearanceSummary['minutesPlayed'];
}

export function compactAppearances(
    appearances: PlayerAppearanceSummary,
): CompactAppearances {
    return {
        matches: appearances.matches,
        starts: appearances.starts,
        matchesWithLineupData: appearances.matchesWithLineupData,
        minutesPlayed: appearances.minutesPlayed,
    };
}

export const RESULT_FORMAT_NOTE =
    'Null means not reported (not zero). Derived decimals rounded to ' +
    `${DECIMALS} places; dates are UTC kick-off dates. Per-player metric ` +
    'coverage is coverage.byMinutesBasis[basis] unless listed in ' +
    'coverage.exceptions.';
