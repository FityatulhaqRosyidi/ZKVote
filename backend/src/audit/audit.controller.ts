import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuditService } from './audit.service';

@ApiTags('Backend Audit API (Independent Verification)')
@Controller('audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get(':electionId')
  @ApiOperation({
    summary:
      'Mengembalikan audit package lengkap (daftar encrypted ballot, nullifier, auditBundleHash, verifikasi integritas, dan hasil akhir)',
  })
  @ApiResponse({
    status: 200,
    description: 'Audit package berhasil diambil',
  })
  async getAuditPackage(
    @Param('electionId', ParseIntPipe) electionId: number,
  ) {
    return this.auditService.getAuditPackage(electionId);
  }

  @Get(':electionId/verify-ballot/:nullifierOrTxHash')
  @ApiOperation({
    summary:
      'Verifikasi resi suara pemilih berdasarkan nullifier atau txHash (mengatasi PS-02)',
  })
  async verifyBallotReceipt(
    @Param('electionId', ParseIntPipe) electionId: number,
    @Param('nullifierOrTxHash') nullifierOrTxHash: string,
  ) {
    return this.auditService.verifyBallotReceipt(electionId, nullifierOrTxHash);
  }
}

