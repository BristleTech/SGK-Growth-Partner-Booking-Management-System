import { Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { RecycleBinService } from './recycle-bin.service';

/** Delete and restore Growth Partners and guests: the Admin role only (records.delete, not Sub Admin). */
@Controller('admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('records.delete')
export class RecycleBinController {
  constructor(private readonly bin: RecycleBinService) {}

  @Delete('growth-partners/:id')
  deletePartner(@Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.bin.deletePartner(id, auth, meta);
  }

  @Delete('guests/:id')
  deleteGuest(@Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.bin.deleteGuest(id, auth, meta);
  }

  @Get('recycle-bin')
  list() {
    return this.bin.list();
  }

  @Post('recycle-bin/:kind/:id/restore')
  @HttpCode(200)
  restore(@Param('kind') kind: string, @Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.bin.restore(kind, id, auth, meta);
  }
}
