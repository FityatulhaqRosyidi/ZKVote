import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { VoterAuthGuard } from '../common/guards/voter-auth.guard';
import {
  AuthenticatedVoter,
  CurrentVoter,
} from '../common/decorators/current-voter.decorator';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Autentikasi pemilih menggunakan NIM/NIK & password dari DPT, mengembalikan JWT berdurasi pendek',
  })
  @ApiResponse({ status: 200, description: 'Login berhasil, JWT diterbitkan' })
  @ApiResponse({
    status: 401,
    description: 'NIM/NIK atau password tidak valid',
  })
  async login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Get('me')
  @UseGuards(VoterAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Profil pemilih yang sedang login (JWT)' })
  getProfile(@CurrentVoter() voter: AuthenticatedVoter) {
    return { voter };
  }
}

