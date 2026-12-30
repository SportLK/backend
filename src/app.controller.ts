import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('health')
  getHealth() {
    return this.appService.getHealthStatus();
  }

  /** Also checks the database, for deployment readiness probes. */
  @Get('health/ready')
  getReadiness() {
    return this.appService.getReadiness();
  }
}
