import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';

@ApiTags('Health')
@Controller('health')
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({ summary: 'Backend health & database connectivity check' })
  async getHealth() {
    return this.appService.getHealth();
  }

  @Get('metrics')
  @ApiOperation({
    summary:
      'Observability metrics untuk RPC, backlog relayer, dan sinkronisasi oracle (tanpa data identitas pemilih)',
  })
  async getObservabilityMetrics() {
    return this.appService.getObservabilityMetrics();
  }
}

