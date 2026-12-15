import { describe, expect, it } from 'vitest';
import {
    FootballIngestionArgsError,
    findLeagueInCatalogue,
    parseFootballIngestionArgs,
} from './football-ingestion.args.js';

const required = ['--league', 'L1', '--season', '2026/2027', '--limit', '5'];

describe('parseFootballIngestionArgs', () => {
    it('parses explicit league metadata', () => {
        expect(
            parseFootballIngestionArgs([
                ...required,
                '--league-name',
                'Synthetic League',
                '--league-country',
                'Testland',
                '--refresh',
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
            limit: 5,
            refresh: true,
        });
    });

    it('defaults refresh to false and country to null', () => {
        expect(
            parseFootballIngestionArgs([...required, '--league-name', 'X']),
        ).toMatchObject({
            explicitLeague: { leagueId: 'L1', name: 'X', country: null },
            refresh: false,
        });
    });

    it('accepts a league catalogue instead of explicit metadata', () => {
        expect(
            parseFootballIngestionArgs([
                ...required,
                '--league-catalogue',
                'leagues.json',
            ]),
        ).toMatchObject({
            explicitLeague: null,
            leagueCataloguePath: 'leagues.json',
        });
    });

    it('returns help without requiring other options', () => {
        expect(parseFootballIngestionArgs(['--help'])).toEqual({ help: true });
    });

    it.each([
        [['--season', '2026/2027', '--limit', '5', '--league-name', 'X'], '--league is required'],
        [['--league', 'L1', '--limit', '5', '--league-name', 'X'], '--season is required'],
        [['--league', 'L1', '--season', '2026/2027', '--league-name', 'X'], '--limit is required'],
        [[...required], 'League metadata is required'],
        [[...required, '--league-name', '  '], '--league-name is required'],
        [
            [...required, '--league-name', 'X', '--league-catalogue', 'f.json'],
            'not both',
        ],
        [[...required.slice(0, 4), '--limit', '0', '--league-name', 'X'], 'positive integer'],
        [[...required.slice(0, 4), '--limit', '2.5', '--league-name', 'X'], 'positive integer'],
        [[...required.slice(0, 4), '--limit', 'all', '--league-name', 'X'], 'positive integer'],
        [[...required, '--league-name', 'X', '--unknown'], "Unknown option '--unknown'"],
    ])('rejects %j', (argv, message) => {
        expect(() => parseFootballIngestionArgs(argv)).toThrow(
            FootballIngestionArgsError,
        );
        expect(() => parseFootballIngestionArgs(argv)).toThrow(message);
    });
});

describe('findLeagueInCatalogue', () => {
    const catalogue = [
        { leagueId: 'L1', name: 'Synthetic League', country: 'Testland' },
        { leagueId: 'L2', name: 'Other League' },
    ];

    it('returns the requested league', () => {
        expect(findLeagueInCatalogue(catalogue, 'L1')).toEqual({
            leagueId: 'L1',
            name: 'Synthetic League',
            country: 'Testland',
        });
        expect(findLeagueInCatalogue(catalogue, 'L2')).toEqual({
            leagueId: 'L2',
            name: 'Other League',
            country: null,
        });
    });

    it.each([
        [{}, 'must be a JSON array'],
        [catalogue, 'not in the league catalogue', 'L9'],
        [[...catalogue, catalogue[0]], 'more than once'],
        [[{ leagueId: 'L1' }], 'non-empty name'],
        [[{ leagueId: 'L1', name: 'X', country: 7 }], 'non-empty country'],
        [[{ name: 'X' }], 'non-empty leagueId'],
    ])('rejects %j', (contents, message, leagueId = 'L1') => {
        expect(() => findLeagueInCatalogue(contents, leagueId)).toThrow(
            message,
        );
    });
});
