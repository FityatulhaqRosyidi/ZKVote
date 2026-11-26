import { Injectable } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import { SNARK_FIELD } from '@zkvote/crypto/ballot-format';

@Injectable()
export class AppService {
  constructor(private readonly prisma: PrismaService) {}

  async getHealth() {
    let dbConnected = false;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbConnected = true;
    } catch {
      dbConnected = false;
    }

    return {
      status: dbConnected ? 'ok' : 'degraded',
      service: 'zkvote-backend',
      database: dbConnected ? 'connected' : 'disconnected',
      snarkFieldModulus: SNARK_FIELD.toString(),
      timestamp: new Date().toISOString(),
    };
  }
}

