import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { HealthReport, HealthService } from './health.service';

/**
 * Operational health check only (TS §40). Not a business API.
 * 200 when PostgreSQL and Redis are reachable; 503 (same body shape) when either is down — Phase 13.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthReport> {
    const report = await this.health.check();
    res.status(report.status === 'ok' ? 200 : 503);
    return report;
  }
}
