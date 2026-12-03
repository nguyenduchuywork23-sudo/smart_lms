import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { CourseContextGuard } from './guards/course-context.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { MaintenanceGuard } from './guards/maintenance.guard';
import { RolesGuard } from './guards/roles.guard';
import { AuditLogInterceptor } from './interceptors/audit-log.interceptor';
import { AuditService } from './services/audit.service';
import { RedisService } from './services/redis.service';

@Global()
@Module({
  imports: [
    JwtModule.register({
      secret:
        process.env.JWT_SECRET ?? 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure',
      signOptions: {
        expiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
      },
    }),
  ],
  providers: [
    RedisService,
    AuditService,
    JwtAuthGuard,
    MaintenanceGuard,
    RolesGuard,
    CourseContextGuard,
    AuditLogInterceptor,
  ],
  exports: [
    JwtModule,
    RedisService,
    AuditService,
    JwtAuthGuard,
    MaintenanceGuard,
    RolesGuard,
    CourseContextGuard,
    AuditLogInterceptor,
  ],
})
export class CommonModule {}
