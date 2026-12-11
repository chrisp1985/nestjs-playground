import {
    Column,
    CreateDateColumn,
    Entity,
    PrimaryColumn,
} from 'typeorm';

@Entity('agent_run_events')
export class AgentRunEvent {
    @PrimaryColumn({ type: 'uuid' })
    runId!: string;

    @PrimaryColumn({ type: 'integer' })
    sequence!: number;

    @Column({ type: 'varchar', length: 100 })
    eventType!: string;

    @Column({ type: 'jsonb' })
    payload!: unknown;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt!: Date;
}