import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { SettingsService } from '../settings/settings.service';

@Global()
@Module({ providers: [AuditService, SettingsService], exports: [AuditService, SettingsService] })
export class PlatformModule {}
