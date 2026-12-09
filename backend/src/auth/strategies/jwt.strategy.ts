import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthenticatedVoter } from '../../common/decorators/current-voter.decorator';
import { resolveRequiredSecret } from '../../common/config/security-config.util';

export interface JwtPayload {
  sub: string;
  externalId: string;
  isEligible: boolean;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: resolveRequiredSecret(configService, 'JWT_SECRET', {
        minLength: 32,
      }),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedVoter> {
    const voter = await this.prisma.voter.findUnique({
      where: { id: payload.sub },
    });

    if (!voter) {
      throw new UnauthorizedException('Data pemilih tidak ditemukan');
    }

    return {
      voterId: voter.id,
      externalId: voter.externalId,
      fullName: voter.fullName,
      isEligible: voter.isEligible,
    };
  }
}

