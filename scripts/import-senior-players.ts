import { DataSource } from 'typeorm';

type SourcePlayer = {
    sourcePlayerId: number;
    playerName: string;
};

type ExistingPlayer = {
    playerNo: string;
    name: string;
};

type ImportSummary = {
    created: number;
    mapped: number;
    skipped: number;
    unresolved: number;
};

async function findUnmappedPlayers(
    dataSource: DataSource,
    seasonId: number,
): Promise<SourcePlayer[]> {
    return dataSource.query<SourcePlayer[]>(
        `
        SELECT DISTINCT
            t.source_player_id AS "sourcePlayerId",
            t.player_name AS "playerName"
        FROM senior_scouting_season_totals AS t
        LEFT JOIN senior_scouting_player_map AS m
            ON t.source_player_id = m.source_player_id
        WHERE m.source_player_id IS NULL
            AND t.source_season_id = $1
        `,
        [seasonId],
    );
}

async function findMatchingPlayers(
    dataSource: DataSource,
    playerName: string,
): Promise<ExistingPlayer[]> {
    return dataSource.query<ExistingPlayer[]>(
        `
        SELECT
            p.playerno AS "playerNo",
            p.name
        FROM player AS p
        WHERE LOWER(TRIM(p.name)) = LOWER(TRIM($1))
        AND NOT EXISTS (
            SELECT 1
            FROM senior_scouting_player_map AS m
            WHERE m.playerno = p.playerno
        )
        `,
        [playerName],
    );
}

async function createMapping(
    dataSource: DataSource,
    playerNo: string,
    sourcePlayerId: number,
): Promise<void> {
    await dataSource.query(
        `
        INSERT INTO senior_scouting_player_map (
            playerno,
            source_player_id
        )
        VALUES ($1, $2)
        `,
        [playerNo, sourcePlayerId],
    );
}

async function importSeniorPlayers(
    dataSource: DataSource,
    seasonId: number,
): Promise<ImportSummary> {
    const summary: ImportSummary = {
        created: 0,
        mapped: 0,
        skipped: 0,
        unresolved: 0,
    };

    const players = await findUnmappedPlayers(
        dataSource,
        seasonId,
    );

    for (const player of players) {
        const matches = await findMatchingPlayers(
            dataSource,
            player.playerName,
        );

        if (matches.length !== 1) {
            summary.unresolved++;

            console.warn(
                `Unresolved player: ${player.playerName}`,
            );

            continue;
        }

        await createMapping(
            dataSource,
            matches[0].playerNo,
            player.sourcePlayerId,
        );

        summary.mapped++;
    }

    return summary;
}

const dataSource = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    username: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    synchronize: false,
});

async function main(): Promise<void> {
    await dataSource.initialize();

    try {
        const summary = await importSeniorPlayers(
            dataSource,
            269,
        );

        console.log('Import summary:', summary);
    } finally {
        await dataSource.destroy();
    }
}

main().catch((error: unknown) => {
    console.error('Player import failed:', error);
    process.exitCode = 1;
});