import { Body, Controller, Delete, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { BlocksService } from './blocks.service';

/** Schema V1.2 §20.7 — Admin blocks, one cell at a time (P4-4 = A). */
@Controller('admin/cabin-blocks')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('cabin.block')
export class BlocksController {
  constructor(private readonly blocks: BlocksService) {}

  @Post()
  @HttpCode(201)
  create(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.blocks.block(body ?? {}, auth, meta);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta): Promise<void> {
    await this.blocks.unblock(id, auth, meta);
  }
}
