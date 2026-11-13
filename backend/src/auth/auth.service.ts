import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { verifyPassword } from '../common/utils/password.util';
import { JwtPayload } from './strategies/jwt.strategy';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async login(dto: LoginDto) {
    const voter = await this.prisma.voter.findUnique({
      where: { externalId: dto.externalId.trim() },
    });

    if (!voter || !verifyPassword(dto.password, voter.passwordHash)) {
      throw new UnauthorizedException('NIM/NIK atau password tidak valid');
    }

    const payload: JwtPayload = {
      sub: voter.id,
      externalId: voter.externalId,
      isEligible: voter.isEligible,
    };

    const accessToken = await this.jwtService.signAsync(payload);

    return {
      accessToken,
      voter: {
        id: voter.id,
        externalId: voter.externalId,
        fullName: voter.fullName,
        department: voter.department,
        isEligible: voter.isEligible,
      },
    };
  }
}

