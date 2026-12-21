import { describe, expect, it } from 'vitest';
import { FootballIngestionArgsError } from '../ingestion/football-ingestion.args.js';
import { parseLeagueResultsIngestionArgs } from './league-results-ingestion.args.js';

describe('parseLeagueResultsIngestionArgs', () => {
    it('parses explicit league metadata', () => {
        expect(
            parseLeagueResultsIngestionArgs([
                '--league',
                ' L1 ',
                '--season',
                '2026/2027',
                '--league-name',
                'Synthetic League',
                '--league-country',
                'Testland',
            ]),
        ).toEqual({
            help: false,
            leagueId: 'L1',
            explicitLeague: {
                leagueId: 'L1',
                name: 'Synthetic League',
                country: 'Testland',
            },
            leagueCataloguePath: null,
            season: '2026/2027',
        });
    });

    it('parses a league catalogue path', () => {
        expect(
            parseLeagueResultsIngestionArgs([
                '--league=L1',
                '--season=2026/2027',
                '--league-catalogue=leagues.json',
            ]),
        ).toMatchObject({
            explicitLeague: null,
            leagueCataloguePath: 'leagues.json',
        });
    });

    it('returns help without requiring other arguments', () => {
        expect(parseLeagueResultsIngestionArgs(['--help'])).toEqual({
            help: true,
        });
    });

    it.each([
        [['--season', 'S', '--league-name', 'N'], /--league is required/],
        [['--league', 'L1', '--league-name', 'N'], /--season is required/],
        [['--league', 'L1', '--season', 'S'], /League metadata is required/],
        [
            [
                '--league',
                'L1',
                '--season',
                'S',
                '--league-name',
                'N',
                '--league-catalogue',
                'f.json',
            ],
            /not both/,
        ],
        [
            ['--league', 'L1', '--season', 'S', '--league-name', 'N', '--limit', '5'],
            /Unknown option/,
        ],
        [['--league', 'L1', '--season', ' ', '--league-name', 'N'], /--season/],
    ])('rejects %j', (argv, message) => {
        expect(() => parseLeagueResultsIngestionArgs(argv)).toThrow(
            FootballIngestionArgsError,
        );
        expect(() => parseLeagueResultsIngestionArgs(argv)).toThrow(message);
    });
});
