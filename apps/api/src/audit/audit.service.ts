import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../database/database.module';

export type AuditCategory = 'BUSINESS' | 'SECURITY';
export type ActorType = 'GROWTH_PARTNER' | 'STAFF' | 'SYSTEM_JOB' | 'PUBLIC';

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

/** The audit framework (Schema V1.2 §16). Records can only be added, never changed or deleted. */
@Injectable()
export class AuditService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async record(e: AuditEvent, client?: PoolClient): Promise<void> {
    await (client ?? this.pool).query(
      `INSERT INTO platform.audit_events
         (category, actor_type, actor_id, actor_role, action, entity_type, entity_id, before_state, after_state, metadata, ip_address, user_agent, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        e.category, e.actorType, e.actorId ?? null, e.actorRole ?? null, e.action, e.entityType, e.entityId ?? null,
        e.before === undefined ? null : JSON.stringify(e.before),
        e.after === undefined ? null : JSON.stringify(e.after),
        JSON.stringify(e.metadata ?? {}), e.ip ?? null, e.userAgent ?? null, e.requestId ?? null,
      ],
    );
  }
}
