import { Global, Module, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { CLOCK, systemClock } from '../availability/clock';
import { NotificationDispatcher } from './notification-dispatcher';
import { NotificationService } from './notification.service';
import { AdminNotificationsController, NotificationsController } from './notifications.controllers';
import { NotificationsReadService } from './notifications-read.service';

/** Core outbox + dispatcher (also used by the worker). Registers the audit hook so notification rows are written on the
 *  same transaction as the business action's audit record. */
@Global()
@Module({
  providers: [NotificationService, NotificationDispatcher, { provide: CLOCK, useValue: systemClock }],
  exports: [NotificationService, NotificationDispatcher],
})
export class NotificationsCoreModule implements OnModuleInit {
  constructor(private readonly audit: AuditService, private readonly notifications: NotificationService) {}
  onModuleInit(): void {
    this.audit.setHook((client, auditId, e) => this.notifications.fromAudit(client, auditId, e));
  }
}

@Module({
  imports: [NotificationsCoreModule],
  controllers: [NotificationsController, AdminNotificationsController],
  providers: [NotificationsReadService, { provide: CLOCK, useValue: systemClock }],
})
export class NotificationsModule {}
