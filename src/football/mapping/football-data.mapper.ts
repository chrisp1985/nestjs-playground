import { Injectable } from '@nestjs/common';
import type {
    FootballClub,
    FootballJsonObject,
    FootballLineupEntry,
    FootballMatch,
    FootballMatchDataset,
    FootballPlayer,
    FootballPlayerStats,
    FootballStandardStat,
    FootballStandardStatGroup,
    FootballTeamStats,
} from '../football-data.types.js';
import type {
    PitchApiAdvancedPlayerStats,
    PitchApiAdvancedTeamStats,
    PitchApiLineupPlayer,
    PitchApiLineupSide,
    PitchApiLineupSubstitute,
    PitchApiMatch,
    PitchApiMatchAdvancedPlayerStats,
    PitchApiMatchAdvancedStats,
    PitchApiMatchLineups,
    PitchApiMatchPlayerStats,
    PitchApiPlayerStatsEntry,
    PitchApiStandardStatGroup,
    PitchApiTeam,
} from '../providers/pitch-api.types.js';

/** The only status for which match-detail data is treated as final. */
export const FINISHED_MATCH_STATUS = 'finished';

/** Standard statistic keys extracted into dedicated columns. */
const STANDARD_STAT_KEYS = {
    minutesPlayed: 'minutes_played',
    goals: 'goals',
    assists: 'assists',
    rating: 'rating_title',
    expectedGoals: 'expected_goals',
    expectedAssists: 'expected_assists',
} as const;

/**
 * ISO 8601 date-time with an explicit UTC designator or offset, e.g.
 * `2026-08-21T19:00:00Z`. Calendar validity is checked separately.
 */
const ISO_TIMESTAMP_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** Validated PitchAPI responses for one match. */
export interface PitchApiMatchDetails {
    leagueId: string;
    season: string;
    match: PitchApiMatch;
    lineups: PitchApiMatchLineups;
    playerStats: PitchApiMatchPlayerStats;
    advancedStats: PitchApiMatchAdvancedStats;
    advancedPlayerStats: PitchApiMatchAdvancedPlayerStats;
}

/** A substitute left out of the lineup because no response names them. */
export interface FootballDataQualityIssue {
    type: 'unresolved_substitute_name';
    matchId: string;
    clubId: string;
    playerId: string;
}

/** The dataset to store, plus the provider data that had to be left out. */
export interface FootballMatchMapping {
    dataset: FootballMatchDataset;
    dataQualityIssues: FootballDataQualityIssue[];
}

/**
 * Raised when validated provider responses cannot be combined into a
 * consistent dataset: identifiers that disagree, conflicting duplicates,
 * invalid timestamps or values that the schema cannot hold.
 */
export class FootballDataMappingError extends Error {
    constructor(
        readonly matchId: string,
        readonly reason: string,
    ) {
        super(`Football data mapping failed for match ${matchId}: ${reason}`);
        this.name = 'FootballDataMappingError';
    }
}

interface PlayerRecord extends FootballPlayer {
    clubId: string;
    clubSource: string;
}

/**
 * Converts validated PitchAPI match-detail responses into a normalised,
 * provider-independent dataset. Pure: no HTTP and no database access.
 *
 * Records are joined only on provider identifiers (match, team and player
 * ids); array positions and names are never used as keys.
 */
@Injectable()
export class FootballDataMapper {
    mapPitchApiMatch(details: PitchApiMatchDetails): FootballMatchMapping {
        return new PitchApiMatchMapping(details).map();
    }
}

/** Holds the per-match state while one mapping runs. */
class PitchApiMatchMapping {
    private readonly matchId: string;
    private readonly clubs = new Map<string, FootballClub>();
    private readonly players = new Map<string, PlayerRecord>();
    private readonly dataQualityIssues: FootballDataQualityIssue[] = [];

    constructor(private readonly details: PitchApiMatchDetails) {
        this.matchId = details.match.id;
    }

    map(): FootballMatchMapping {
        const match = this.mapMatch();

        this.requireSameMatchId('lineups', this.details.lineups.match_id);
        this.requireSameMatchId(
            'advanced team statistics',
            this.details.advancedStats.match_id,
        );
        this.requireSameMatchId(
            'advanced player statistics',
            this.details.advancedPlayerStats.match_id,
        );

        this.registerClubs();

        // Standard statistics are registered first because they carry the
        // player image URL; later sources only fill gaps.
        const standardByPlayer = this.indexStandardStats();
        const lineups = this.mapLineups();
        const advancedByPlayer = this.indexAdvancedPlayerStats();

        const dataset: FootballMatchDataset = {
            match,
            clubs: [...this.clubs.values()],
            players: [...this.players.values()].map(
                ({ playerId, name, imageUrl }) => ({
                    playerId,
                    name,
                    imageUrl,
                }),
            ),
            teamStats: this.mapTeamStats(),
            lineups,
            playerStats: this.mapPlayerStats(
                standardByPlayer,
                advancedByPlayer,
            ),
        };

        return { dataset, dataQualityIssues: this.dataQualityIssues };
    }

    // --- Match and clubs -----------------------------------------------------

    private mapMatch(): FootballMatch {
        const { leagueId, season, match } = this.details;

        if (leagueId.trim().length === 0) {
            this.fail('leagueId must be a non-empty string');
        }

        if (season.trim().length === 0) {
            this.fail('season must be a non-empty string');
        }

        if (match.status !== FINISHED_MATCH_STATUS) {
            this.fail(
                `status must be "${FINISHED_MATCH_STATUS}" (received "${match.status}")`,
            );
        }

        return {
            matchId: match.id,
            leagueId,
            season,
            kickoffAt: this.parseKickoff(match.time_utc),
            status: match.status,
            homeClubId: match.home_team.id,
            awayClubId: match.away_team.id,
            homeScore: match.score_home,
            awayScore: match.score_away,
        };
    }

    private parseKickoff(timeUtc: string): Date {
        const parts = ISO_TIMESTAMP_PATTERN.exec(timeUtc);
        const invalid = (): never =>
            this.fail(
                'time_utc must be an ISO 8601 timestamp with a UTC offset',
            );

        if (!parts) {
            return invalid();
        }

        const [, year, month, day, hour, minute, second, offsetH, offsetM] =
            parts.map(Number);

        // Date.UTC rolls invalid dates over (e.g. 31 June -> 1 July), so a
        // round trip exposes dates that do not exist in the calendar.
        const calendar = new Date(Date.UTC(year, month - 1, day));

        if (
            calendar.getUTCFullYear() !== year ||
            calendar.getUTCMonth() !== month - 1 ||
            calendar.getUTCDate() !== day ||
            hour > 23 ||
            minute > 59 ||
            (parts[6] !== undefined && second > 59) ||
            (parts[8] !== undefined && (offsetH > 23 || offsetM > 59))
        ) {
            return invalid();
        }

        const kickoff = new Date(timeUtc);

        if (Number.isNaN(kickoff.getTime())) {
            return invalid();
        }

        return kickoff;
    }

    private registerClubs(): void {
        const { match, lineups } = this.details;

        this.requireSameClub(
            'lineups home_team',
            lineups.home_team,
            match.home_team,
        );
        this.requireSameClub(
            'lineups away_team',
            lineups.away_team,
            match.away_team,
        );

        for (const team of [
            match.home_team,
            match.away_team,
            lineups.home_team,
            lineups.away_team,
        ]) {
            const existing = this.clubs.get(team.id);

            if (existing) {
                existing.imageUrl ??= team.image_url;
                continue;
            }

            this.clubs.set(team.id, {
                clubId: team.id,
                name: team.name,
                imageUrl: team.image_url,
            });
        }
    }

    private requireSameClub(
        source: string,
        team: PitchApiTeam,
        expected: PitchApiTeam,
    ): void {
        if (team.id !== expected.id) {
            this.fail(
                `${source}.id "${team.id}" does not match the match's club "${expected.id}"`,
            );
        }
    }

    private requireMatchClub(clubId: string, source: string): string {
        if (!this.clubs.has(clubId)) {
            this.fail(
                `${source} refers to club "${clubId}", which is not playing in this match`,
            );
        }

        return clubId;
    }

    // --- Players -------------------------------------------------------------

    private registerPlayer(
        playerId: string,
        name: string,
        imageUrl: string | null,
        clubId: string,
        source: string,
    ): void {
        this.requireMatchClub(clubId, `${source} for player "${playerId}"`);

        const existing = this.players.get(playerId);

        if (!existing) {
            this.players.set(playerId, {
                playerId,
                name,
                imageUrl,
                clubId,
                clubSource: source,
            });
            return;
        }

        if (existing.clubId !== clubId) {
            this.fail(
                `player "${playerId}" belongs to club "${existing.clubId}" in ${existing.clubSource} but to "${clubId}" in ${source}`,
            );
        }

        existing.imageUrl ??= imageUrl;
    }

    // --- Lineups and team statistics -----------------------------------------

    private mapLineups(): FootballLineupEntry[] {
        const { match, lineups } = this.details;
        const entries = new Map<string, FootballLineupEntry>();
        const knownNames = this.indexPlayerNames();

        const addSide = (side: PitchApiLineupSide, clubId: string): void => {
            const add = (player: PitchApiLineupPlayer, isStarter: boolean) => {
                this.registerPlayer(
                    player.player_id,
                    player.name,
                    null,
                    clubId,
                    'lineups',
                );

                this.addUnique(entries, player.player_id, 'lineup entry', {
                    matchId: this.matchId,
                    playerId: player.player_id,
                    clubId,
                    isStarter,
                    positionId: player.position_id,
                    shirtNumber: player.shirt_number,
                    isCaptain: player.is_captain,
                    pitchX: player.pitch_x,
                    pitchY: player.pitch_y,
                });
            };

            side.starters.forEach((player) => add(player, true));
            side.subs.forEach((player) => {
                const name = player.name ?? knownNames.get(player.player_id);

                if (name === undefined) {
                    this.dataQualityIssues.push({
                        type: 'unresolved_substitute_name',
                        matchId: this.matchId,
                        clubId,
                        playerId: player.player_id,
                    });
                    return;
                }

                add({ ...player, name }, false);
            });
        };

        addSide(lineups.home, match.home_team.id);
        addSide(lineups.away, match.away_team.id);

        return [...entries.values()];
    }

    /**
     * Names by player id, preferring standard over advanced statistics. Names
     * from the lineups come last: they only matter when an unnamed substitute
     * repeats another entry's id, which must reach the duplicate and club
     * checks rather than be omitted as unresolved.
     */
    private indexPlayerNames(): Map<string, string> {
        const { lineups, playerStats, advancedPlayerStats } = this.details;
        const names = new Map<string, string>();
        const add = (playerId: string, name: string | null): void => {
            if (name !== null && !names.has(playerId)) {
                names.set(playerId, name);
            }
        };

        for (const { player } of playerStats) {
            add(player.id, player.name);
        }

        for (const { player } of advancedPlayerStats.players) {
            add(player.id, player.name);
        }

        const lineupPlayers: PitchApiLineupSubstitute[] = [
            ...lineups.home.starters,
            ...lineups.home.subs,
            ...lineups.away.starters,
            ...lineups.away.subs,
        ];

        for (const player of lineupPlayers) {
            add(player.player_id, player.name);
        }

        return names;
    }

    private mapTeamStats(): FootballTeamStats[] {
        const { match, lineups, advancedStats } = this.details;
        const advancedByClub = new Map<string, PitchApiAdvancedTeamStats>();

        for (const team of advancedStats.teams) {
            this.requireMatchClub(team.team.id, 'advanced team statistics');
            this.addUnique(
                advancedByClub,
                team.team.id,
                'advanced team statistics',
                team,
            );
        }

        const build = (
            clubId: string,
            side: PitchApiLineupSide,
        ): FootballTeamStats => {
            const advanced = advancedByClub.get(clubId);

            return {
                matchId: this.matchId,
                clubId,
                formation: side.formation,
                coachName: side.coach?.name ?? null,
                lineupConfirmed: side.confirmed,
                advancedStats: advanced
                    ? toAdvancedTeamJson(advanced)
                    : null,
            };
        };

        return [
            build(match.home_team.id, lineups.home),
            build(match.away_team.id, lineups.away),
        ];
    }

    // --- Player statistics ---------------------------------------------------

    private indexStandardStats(): Map<string, PitchApiPlayerStatsEntry> {
        const byPlayer = new Map<string, PitchApiPlayerStatsEntry>();

        for (const entry of this.details.playerStats) {
            this.registerPlayer(
                entry.player.id,
                entry.player.name,
                entry.player.image_url,
                entry.team_id,
                'standard player statistics',
            );
            this.addUnique(
                byPlayer,
                entry.player.id,
                'standard player statistics',
                entry,
            );
        }

        return byPlayer;
    }

    private indexAdvancedPlayerStats(): Map<
        string,
        PitchApiAdvancedPlayerStats
    > {
        const byPlayer = new Map<string, PitchApiAdvancedPlayerStats>();

        for (const entry of this.details.advancedPlayerStats.players) {
            this.registerPlayer(
                entry.player.id,
                entry.player.name,
                null,
                entry.team_id,
                'advanced player statistics',
            );
            this.addUnique(
                byPlayer,
                entry.player.id,
                'advanced player statistics',
                entry,
            );
        }

        return byPlayer;
    }

    private mapPlayerStats(
        standardByPlayer: Map<string, PitchApiPlayerStatsEntry>,
        advancedByPlayer: Map<string, PitchApiAdvancedPlayerStats>,
    ): FootballPlayerStats[] {
        // A player may appear in either source, or both.
        const playerIds = new Set([
            ...standardByPlayer.keys(),
            ...advancedByPlayer.keys(),
        ]);

        return [...playerIds].map((playerId) => {
            const standard = standardByPlayer.get(playerId);
            const advanced = advancedByPlayer.get(playerId);
            const groups = standard?.stats ?? [];
            const metric = (key: string) =>
                this.extractStandardMetric(playerId, groups, key);

            return {
                matchId: this.matchId,
                playerId,
                // registerPlayer guarantees one consistent club per player.
                clubId: this.players.get(playerId)!.clubId,
                minutesPlayed: this.requireCount(
                    metric(STANDARD_STAT_KEYS.minutesPlayed),
                    playerId,
                    'minutes_played',
                ),
                advancedMinutesPlayed: this.requireCount(
                    advanced?.minutes_played ?? null,
                    playerId,
                    'advanced minutes_played',
                ),
                goals: this.requireCount(
                    metric(STANDARD_STAT_KEYS.goals),
                    playerId,
                    'goals',
                ),
                assists: this.requireCount(
                    metric(STANDARD_STAT_KEYS.assists),
                    playerId,
                    'assists',
                ),
                rating: metric(STANDARD_STAT_KEYS.rating),
                expectedGoals: metric(STANDARD_STAT_KEYS.expectedGoals),
                expectedAssists: metric(STANDARD_STAT_KEYS.expectedAssists),
                standardStats: standard ? toStandardStatGroups(groups) : null,
                advancedStats: advanced
                    ? toAdvancedPlayerJson(advanced)
                    : null,
            };
        });
    }

    /**
     * Finds a statistic by its machine key across all groups. Absent keys and
     * reported nulls both give null. The provider repeats some statistics in
     * more than one group; differing values for the same key are rejected.
     */
    private extractStandardMetric(
        playerId: string,
        groups: PitchApiStandardStatGroup[],
        key: string,
    ): number | null {
        let found = false;
        let result: number | null = null;

        for (const group of groups) {
            for (const stat of Object.values(group.stats)) {
                if (stat.key !== key) {
                    continue;
                }

                if (found && stat.stat.value !== result) {
                    this.fail(
                        `player "${playerId}" has conflicting values for standard statistic "${key}"`,
                    );
                }

                found = true;
                result = stat.stat.value;
            }
        }

        return result;
    }

    /** Integer columns that the schema requires to be non-negative. */
    private requireCount(
        value: number | null,
        playerId: string,
        field: string,
    ): number | null {
        if (value !== null && (!Number.isInteger(value) || value < 0)) {
            this.fail(
                `player "${playerId}" ${field} must be a non-negative integer`,
            );
        }

        return value;
    }

    // --- Helpers -------------------------------------------------------------

    /**
     * Adds a record keyed by provider id. An exact repeat is dropped; a
     * different record under the same id is an inconsistency.
     */
    private addUnique<T>(
        records: Map<string, T>,
        id: string,
        source: string,
        record: T,
    ): void {
        const existing = records.get(id);

        if (existing === undefined) {
            records.set(id, record);
            return;
        }

        if (JSON.stringify(existing) !== JSON.stringify(record)) {
            this.fail(`conflicting duplicate ${source} for "${id}"`);
        }
    }

    private requireSameMatchId(source: string, matchId: string): void {
        if (matchId !== this.matchId) {
            this.fail(
                `${source} are for match "${matchId}", not "${this.matchId}"`,
            );
        }
    }

    private fail(reason: string): never {
        throw new FootballDataMappingError(this.matchId, reason);
    }
}

function toStandardStatGroups(
    groups: PitchApiStandardStatGroup[],
): FootballStandardStatGroup[] {
    return groups.map((group) => ({
        key: group.key,
        title: group.title,
        stats: Object.entries(group.stats).map(
            ([label, { key, stat }]): FootballStandardStat => ({
                key: key.trim().length > 0 ? key : null,
                label,
                type: stat.type,
                value: stat.value,
                ...(stat.total !== undefined && { total: stat.total }),
            }),
        ),
    }));
}

/** Everything except the team identity, which lives in its own columns. */
function toAdvancedTeamJson(
    stats: PitchApiAdvancedTeamStats,
): FootballJsonObject {
    return {
        actions: stats.actions,
        possession_value: { ...stats.possession_value },
        passing: { ...stats.passing },
        carrying: { ...stats.carrying },
        creation: { ...stats.creation },
        defending: { ...stats.defending },
        territory: { ...stats.territory },
        tempo: { ...stats.tempo },
    };
}

/** Everything except player and club identity, which live in columns. */
function toAdvancedPlayerJson(
    stats: PitchApiAdvancedPlayerStats,
): FootballJsonObject {
    return {
        shirt_number: stats.player.shirt_number,
        minutes_played: stats.minutes_played,
        actions: stats.actions,
        possession_value: { ...stats.possession_value },
        passing: { ...stats.passing },
        carrying: { ...stats.carrying },
        creation: { ...stats.creation },
        defending: { ...stats.defending },
        goalkeeping: stats.goalkeeping ? { ...stats.goalkeeping } : null,
    };
}
