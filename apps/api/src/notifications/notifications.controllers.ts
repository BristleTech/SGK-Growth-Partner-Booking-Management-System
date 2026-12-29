import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthContext } from '../auth/auth-context';
import { AllowInvestor, Auth, AuthGuard, RequireActor, RequirePermissions } from '../auth/guards';
import { NotificationsReadService } from './notifications-read.service';

/** Own in-app notifications for any signed-in partner, investor or staff member (own rows only). */
@Controller('notifications')
@UseGuards(AuthGuard)
@AllowInvestor()
export class NotificationsController {
  constructor(private readonly svc: NotificationsReadService) {}

  @Get()
  list(@Auth() a: AuthContext, @Query() q: Record<string, unknown>) {
    return this.svc.list(a, q);
  }

  @Get('unread-count')
  async count(@Auth() a: AuthContext) {
    return { unread: await this.svc.unread(a) };
  }

  @Post('read-all')
  @HttpCode(200)
  readAll(@Auth() a: AuthContext) {
    return this.svc.readAll(a);
  }

  @Post(':id/open')
  @HttpCode(200)
  open(@Auth() a: AuthContext, @Param('id') id: string) {
    return this.svc.open(a, id);
  }
}

/** Read-only Admin delivery log (N21: audit.view) and read-only template foundation (N14: settings.manage). No write routes. */
@Controller('admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class AdminNotificationsController {
  constructor(private readonly svc: NotificationsReadService) {}

  @Get('notifications')
  @RequirePermissions('audit.view')
  log(@Query() q: Record<string, unknown>) {
    return this.svc.log(q);
  }

  @Get('notifications/:id')
  @RequirePermissions('audit.view')
  detail(@Param('id') id: string) {
    return this.svc.logDetail(id);
  }

  @Get('notification-templates')
  @RequirePermissions('settings.manage')
  templates() {
    return this.svc.templates();
  }
}
