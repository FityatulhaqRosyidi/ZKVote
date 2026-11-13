import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { RegistryService } from './registry.service';
import { RegisterCommitmentDto } from './dto/register-commitment.dto';
import { UpdateOnChainStatusDto } from './dto/update-onchain-status.dto';
import { VoterAuthGuard } from '../common/guards/voter-auth.guard';
import { OracleApiKeyGuard } from '../common/guards/oracle-api-key.guard';
import {
  AuthenticatedVoter,
  CurrentVoter,
} from '../common/decorators/current-voter.decorator';

@ApiTags('Voter Registry')
@Controller('registry')
export class RegistryController {
  constructor(private readonly registryService: RegistryService) {}

  @Post('register')
  @UseGuards(VoterAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Mendaftarkan identityCommitment pemilih untuk electionId tertentu (Alur 2)',
  })
  @ApiResponse({
    status: 201,
    description: 'Registrasi diterima — pending approval',
  })
  @ApiResponse({
    status: 400,
    description: 'Format identityCommitment tidak valid atau di luar batas SNARK',
  })
  @ApiResponse({
    status: 403,
    description: 'Pemilih tidak memiliki hak pilih atau fase registrasi ditutup',
  })
  @ApiResponse({
    status: 409,
    description: 'Registrasi ganda (pemilih atau identityCommitment sudah terdaftar)',
  })
  async registerCommitment(
    @CurrentVoter() voter: AuthenticatedVoter,
    @Body() dto: RegisterCommitmentDto,
  ) {
    return this.registryService.registerCommitment(voter.voterId, dto);
  }

  @Get('status/:electionId')
  @UseGuards(VoterAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Melihat status registrasi pemilih (UNREGISTERED / PENDING_APPROVAL / REGISTERED / REJECTED) dan onChainTxHash',
  })
  async getRegistrationStatus(
    @CurrentVoter() voter: AuthenticatedVoter,
    @Param('electionId', ParseIntPipe) electionId: number,
  ) {
    return this.registryService.getRegistrationStatus(
      voter.voterId,
      electionId,
    );
  }

  @Get('oracle/snapshot/:electionId')
  @UseGuards(OracleApiKeyGuard)
  @ApiSecurity('oracle-api-key')
  @ApiOperation({
    summary:
      'Mengambil signed eligibility snapshot berisi daftar komitmen PENDING_APPROVAL untuk Eligibility Oracle',
  })
  async getOracleSnapshot(
    @Param('electionId', ParseIntPipe) electionId: number,
  ) {
    return this.registryService.createSignedEligibilitySnapshot(electionId);
  }

  @Post('oracle/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OracleApiKeyGuard)
  @ApiSecurity('oracle-api-key')
  @ApiOperation({
    summary:
      'Callback dari Eligibility Oracle untuk menyimpan txHash, leafIndex, dan mengubah status ke REGISTERED',
  })
  async confirmOracleRegistrations(@Body() dto: UpdateOnChainStatusDto) {
    return this.registryService.confirmOnChainRegistrations(dto);
  }
}

