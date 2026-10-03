import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { Cabin, Category, NonBookablePeriod, Slot } from './master-data.types';

/** Read-only access to Phase 1 master data. No HTTP endpoints in Phase 1. */
@Injectable()
export class MasterDataRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async cabins(): Promise<Cabin[]> {
    const { rows } = await this.pool.query(
      `SELECT id, code, name, descriptor, capacity_total, has_presentation_screen, display_order, is_active
         FROM master.cabins ORDER BY display_order`,
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      descriptor: r.descriptor,
      capacityTotal: r.capacity_total,
      hasPresentationScreen: r.has_presentation_screen,
      displayOrder: r.display_order,
      isActive: r.is_active,
    }));
  }

  async slots(): Promise<Slot[]> {
    const { rows } = await this.pool.query(
      `SELECT id, code, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time,
              display_order, is_active
         FROM master.slots ORDER BY display_order`,
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      startTime: r.start_time,
      endTime: r.end_time,
      displayOrder: r.display_order,
      isActive: r.is_active,
    }));
  }

  async nonBookablePeriods(): Promise<NonBookablePeriod[]> {
    const { rows } = await this.pool.query(
      `SELECT label, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time
         FROM master.non_bookable_periods ORDER BY start_time`,
    );
    return rows.map((r) => ({ label: r.label, startTime: r.start_time, endTime: r.end_time }));
  }

  async categories(): Promise<Category[]> {
    const { rows } = await this.pool.query(
      `SELECT id, label, requires_specify, display_order FROM master.categories ORDER BY display_order`,
    );
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      requiresSpecify: r.requires_specify,
      displayOrder: r.display_order,
    }));
  }
}
