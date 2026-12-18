import {
    Column,
    CreateDateColumn,
    Entity,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';

export type AgentRunStatus =
    | 'queued'
    | 'processing'
    | 'completed'
    | 'failed';

@Entity('agent_runs')
export class AgentRun {
    @PrimaryGeneratedColumn('uuid')
    runId!: string;

    @Column({ type: 'varchar', length: 100 })
    runType!: string;

    @Column({ type: 'varchar', length: 255 })
    subjectId!: string;

    @Column({
        type: 'varchar',
        length: 30,
        default: 'queued',
    })
    status!: AgentRunStatus;

    /**
     * What the run was asked to do, beyond its subject: the validated input
     * of workflows that need one (e.g. transfer analysis criteria). Null for
     * workflows identified by subjectId alone, such as academy promotion.
     * Kept here, not in the queue message, which carries only the run ID.
     */
    @Column({ type: 'jsonb', nullable: true })
    request!: unknown;

    @Column({ type: 'jsonb', nullable: true })
    result!: unknown;

    @Column({ type: 'text', nullable: true })
    errorMessage!: string | null;

    @Column({ type: 'uuid', nullable: true })
    processingToken!: string | null;

    @Column({ type: 'timestamptz', nullable: true })
    processingExpiresAt!: Date | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt!: Date;

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt!: Date;

    @Column({ type: 'timestamptz', nullable: true })
    startedAt!: Date | null;

    @Column({ type: 'timestamptz', nullable: true })
    completedAt!: Date | null;
}