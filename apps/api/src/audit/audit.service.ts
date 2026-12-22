import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../database/database.module';

export type AuditCategory = 'BUSINESS' | 'SECURITY';
export type ActorType = 'GROWTH_PARTNER' | 'STAFF' | 'INVESTOR' | 'SYSTEM_JOB' | 'PUBLIC';

export interface AuditEvent {
  category: AuditCategory;
  actorType: ActorType;
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/** Phase 9: called right after a business audit record is written, on the SAME transaction (notification outbox). */
export type AuditHook = (client: PoolClient, auditId: string, e: AuditEvent) => Promise<void>;

/** The audit framework (Schema V1.2 §16). Records can only be added, never changed or deleted. */
@Injectable()
export class AuditService {
  private hook: AuditHook | null = null;
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Registered once by the notifications module. */
  setHook(hook: AuditHook): void {
    this.hook = hook;
  }

  /** Writes the record and returns its id. Business actions pass their transaction's client, so anything the hook
   *  writes commits or rolls back together with the action. */
  async record(e: AuditEvent, client?: PoolClient): Promise<string> {
    const { rows } = await (client ?? this.pool).query<{ id: string }>(
      `INSERT INTO platform.audit_events
         (category, actor_type, actor_id, actor_role, action, entity_type, entity_id, before_state, after_state, metadata, ip_address, user_agent, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [
        e.category, e.actorType, e.actorId ?? null, e.actorRole ?? null, e.action, e.entityType, e.entityId ?? null,
        e.before === undefined ? null : JSON.stringify(e.before),
        e.after === undefined ? null : JSON.stringify(e.after),
        JSON.stringify(e.metadata ?? {}), e.ip ?? null, e.userAgent ?? null, e.requestId ?? null,
      ],
    );
    if (this.hook && client && e.category === 'BUSINESS') await this.hook(client, String(rows[0].id), e);
    return String(rows[0].id);
  }
}
