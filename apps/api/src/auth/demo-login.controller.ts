import { Controller, Delete, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from './auth-context';
import { DemoLoginService } from './demo-login.service';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from './guards';

/** Admin only (settings.manage): the demo login for app store reviewers. */
@Controller('admin/demo-login')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('settings.manage')
export class DemoLoginController {
  constructor(private readonly demo: DemoLoginService) {}

  @Get()
  status() {
    return this.demo.status();
  }

  @Post()
  @HttpCode(200)
  turnOn(@Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.demo.turnOn(auth, meta);
  }

  @Delete()
  turnOff(@Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.demo.turnOff(auth, meta);
  }
}
