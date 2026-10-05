import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { AuditViewerService } from './audit-viewer.service';
import { DashboardService } from './dashboard.service';
import { ReportsService } from './reports.service';
import { SystemHealthService } from './system-health.service';

/** Phase 11 — Admin only (P11-11): reports.view → Dashboard + Reports; audit.view → Audit log + System health. Read-only. */
@Controller('admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class ReportingController {
  constructor(
    private readonly reports: ReportsService,
    private readonly dashboard: DashboardService,
    private readonly audit: AuditViewerService,
    private readonly health: SystemHealthService,
  ) {}

  @Get('dashboard')
  @RequirePermissions('reports.view')
  dash() {
    return this.dashboard.get();
  }

  @Get('reports')
  @RequirePermissions('reports.view')
  list() {
    return this.reports.list();
  }

  @Get('reports/:key')
  @RequirePermissions('reports.view')
  report(@Param('key') key: string, @Query() q: Record<string, unknown>) {
    return this.reports.run(key, q);
  }

  @Get('audit/actions')
  @RequirePermissions('audit.view')
  actions() {
    return this.audit.actions();
  }

  @Get('audit')
  @RequirePermissions('audit.view')
  search(@Query() q: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.audit.search(q, a, m);
  }

  @Get('audit/:id')
  @RequirePermissions('audit.view')
  open(@Param('id') id: string, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.audit.open(id, a, m);
  }

  @Get('system/health')
  @RequirePermissions('audit.view')
  systemHealth() {
    return this.health.get();
  }
}
