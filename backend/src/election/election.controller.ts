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
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { ElectionService } from './election.service';
import { SyncElectionDto } from './dto/sync-election.dto';
import { AdminGuard } from '../common/guards/admin.guard';

@ApiTags('Elections & Blockchain Read API')
@Controller('elections')
export class ElectionController {
  constructor(private readonly electionService: ElectionService) {}

  @Get()
  @ApiOperation({
    summary: 'Daftar seluruh pemilihan beserta status dan kandidatnya',
  })
  async listElections() {
    return this.electionService.listElections();
  }

  @Get(':id/config')
  @ApiOperation({
    summary:
      'Konfigurasi pemilihan lengkap (publicKey, keyId, kandidat, frozenMerkleRoot, groupId, scope, dan daftar komitmen grup Semaphore)',
  })
  @ApiResponse({
    status: 200,
    description: 'Konfigurasi pemilihan untuk pembuatan suara & ZKP di client',
  })
  @ApiResponse({
    status: 404,
    description: 'Pemilihan tidak ditemukan',
  })
  async getElectionConfig(@Param('id', ParseIntPipe) electionId: number) {
    return this.electionService.getElectionConfig(electionId);
  }

  @Post(':id/sync')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminGuard)
  @ApiSecurity('admin-api-key')
  @ApiOperation({
    summary:
      'Sinkronisasi state pemilihan dari ElectionManager.sol & inisialisasi kunci enkripsi RSA-OAEP',
  })
  async syncElection(
    @Param('id', ParseIntPipe) electionId: number,
    @Body() dto: SyncElectionDto,
  ) {
    return this.electionService.syncElection(electionId, dto);
  }
}

