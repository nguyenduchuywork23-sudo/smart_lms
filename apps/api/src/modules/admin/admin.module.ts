import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AcademicCatalogService } from './academic-catalog.service';
import { AdminTicketOverrideService } from './admin-ticket-override.service';
import { AdminUsersService } from './admin-users.service';
import { AdminController } from './admin.controller';
import { EnrollmentService } from './enrollment.service';

@Module({
  imports: [AuthModule],
  controllers: [AdminController],
  providers: [
    AcademicCatalogService,
    AdminUsersService,
    EnrollmentService,
    AdminTicketOverrideService,
  ],
  exports: [
    AcademicCatalogService,
    AdminUsersService,
    EnrollmentService,
    AdminTicketOverrideService,
  ],
})
export class AdminModule {}
