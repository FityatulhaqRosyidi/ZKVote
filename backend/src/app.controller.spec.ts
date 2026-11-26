import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './prisma/prisma.service';
import { SNARK_FIELD } from '../../packages/crypto/ballot-format';

describe('AppController (Health Check & Crypto Configuration)', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
          },
        },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('should return ok status and resolve SNARK_FIELD from packages/crypto/ballot-format.ts', async () => {
    const health = await appController.getHealth();
    expect(health.status).toBe('ok');
    expect(health.database).toBe('connected');
    expect(health.snarkFieldModulus).toBe(SNARK_FIELD.toString());
  });
});

