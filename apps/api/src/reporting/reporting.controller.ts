import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { AuditViewerService } from './audit-viewer.service';
import { DashboardService } from './dashboard.service';
import { ReportsService } from './reports.service';
import { SystemHealthService } from './system-health.service';

/** Phase 11 — Admin only (P11-11): reports.view → Dashboard + Reports (+ export record); audit.view → Audit log + System health. Read-only. */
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

  /** Records a report export in the audit log (the file itself is built in the browser). */
  @Post('reports/export-log')
  @HttpCode(204)
  @RequirePermissions('reports.view')
  async exportLog(@Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta): Promise<void> {
    await this.reports.logExport(body ?? {}, a, m);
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

  /** Every record matching the search filters, for a PDF / Excel / Word file built in the browser; the export is recorded. */
  @Post('audit/export')
  @HttpCode(200)
  @RequirePermissions('audit.view')
  exportAudit(@Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.audit.exportRows(body ?? {}, a, m);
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
