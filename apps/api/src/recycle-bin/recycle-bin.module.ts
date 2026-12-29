import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { RecycleBinController } from './recycle-bin.controller';
import { RecycleBinService } from './recycle-bin.service';

@Module({ imports: [FilesModule], controllers: [RecycleBinController], providers: [RecycleBinService], exports: [RecycleBinService] })
export class RecycleBinModule {}

/** The worker needs only the purge job, not the address handlers. */
@Module({ imports: [FilesModule], providers: [RecycleBinService], exports: [RecycleBinService] })
export class RecycleBinJobModule {}
