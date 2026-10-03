import { Module } from '@nestjs/common';
import { MasterDataRepository } from './master-data.repository';

@Module({ providers: [MasterDataRepository], exports: [MasterDataRepository] })
export class MasterDataModule {}
