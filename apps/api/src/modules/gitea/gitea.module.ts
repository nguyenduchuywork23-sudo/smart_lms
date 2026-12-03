import { Global, Module } from '@nestjs/common';
import { GiteaApiService } from './gitea-api.service';

@Global()
@Module({
  providers: [GiteaApiService],
  exports: [GiteaApiService],
})
export class GiteaModule {}
