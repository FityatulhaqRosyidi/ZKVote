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
import { TallyService } from './tally.service';
import { ExecuteTallyDto } from './dto/execute-tally.dto';
import { AdminGuard } from '../common/guards/admin.guard';

@ApiTags('Tally Service (Decryption & Result Publication)')
@Controller('tally')
export class TallyController {
  constructor(private readonly tallyService: TallyService) {}

  @Post(':electionId/execute')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminGuard)
  @ApiSecurity('admin-api-key')
  @ApiOperation({
    summary:
      'Menjalankan proses dekripsi seluruh ballot setelah pemilihan ditutup (CLOSED) dan memanggil ResultsRegistry.publishResult',
  })
  @ApiResponse({
    status: 200,
    description: 'Tally berhasil dieksekusi dan AuditBundle tersimpan',
  })
  @ApiResponse({
    status: 403,
    description: 'Pemilihan masih terbuka (belum berstatus CLOSED)',
  })
  async executeTally(
    @Param('electionId', ParseIntPipe) electionId: number,
    @Body() dto: ExecuteTallyDto,
  ) {
    return this.tallyService.executeTally(electionId, dto);
  }

  @Get(':electionId/status')
  @ApiOperation({
    summary: 'Melihat status perhitungan suara (tally) dan ringkasan AuditBundle',
  })
  async getTallyStatus(@Param('electionId', ParseIntPipe) electionId: number) {
    return this.tallyService.getTallyStatus(electionId);
  }
}

