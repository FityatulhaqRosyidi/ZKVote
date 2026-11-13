import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from '../common/utils/password.util';
import { AuthService } from './auth.service';

describe('AuthService (Fase 2 — Autentikasi DPT & JWT)', () => {
  let authService: AuthService;
  const mockPrisma = {
    voter: {
      findUnique: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: JwtService,
          useValue: {
            signAsync: jest.fn().mockResolvedValue('signed-jwt-token'),
          },
        },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
  });

  it('menerbitkan JWT saat NIM/NIK dan password sesuai dengan data DPT', async () => {
    const passwordHash = hashPassword('voter123');
    mockPrisma.voter.findUnique.mockResolvedValue({
      id: 'voter-uuid-1',
      externalId: '13521001',
      fullName: 'Ahmad Fauzan Pratama',
      department: 'Teknik Informatika',
      passwordHash,
      isEligible: true,
    });

    const result = await authService.login({
      externalId: '13521001',
      password: 'voter123',
    });

    expect(result.accessToken).toBe('signed-jwt-token');
    expect(result.voter).toEqual({
      id: 'voter-uuid-1',
      externalId: '13521001',
      fullName: 'Ahmad Fauzan Pratama',
      department: 'Teknik Informatika',
      isEligible: true,
    });
  });

  it('menolak login (401) jika password salah atau NIM tidak terdaftar', async () => {
    const passwordHash = hashPassword('voter123');
    mockPrisma.voter.findUnique.mockResolvedValue({
      id: 'voter-uuid-1',
      externalId: '13521001',
      fullName: 'Ahmad Fauzan Pratama',
      department: 'Teknik Informatika',
      passwordHash,
      isEligible: true,
    });

    await expect(
      authService.login({
        externalId: '13521001',
        password: 'wrong-password',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });
});

