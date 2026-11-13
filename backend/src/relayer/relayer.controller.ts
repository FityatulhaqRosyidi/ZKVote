import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RelayerService } from './relayer.service';
import { SubmitVoteDto } from './dto/submit-vote.dto';
import { PrivacyLoggingInterceptor } from '../common/interceptors/privacy-logging.interceptor';
import { GlobalRpcExceptionFilter } from '../common/filters/rpc-exception.filter';

@ApiTags('Transaction Relayer (Anonymous Voting)')
@Controller('relayer')
@UseFilters(GlobalRpcExceptionFilter)
export class RelayerController {
  constructor(private readonly relayerService: RelayerService) {}

  @Post('vote')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(PrivacyLoggingInterceptor)
  @ApiOperation({
    summary:
      'Menerima encryptedBallot + ZKP proof secara anonim (tanpa JWT & tanpa log IP) dan mengirimkan transaksi castVote ke VotingContract',
  })
  @ApiResponse({
    status: 200,
    description: 'Suara berhasil dikirim dan dikonfirmasi di blockchain',
  })
  @ApiResponse({
    status: 400,
    description: 'Format BallotEnvelope atau parameter input tidak valid',
  })
  @ApiResponse({
    status: 403,
    description: 'Pemilihan tidak sedang dalam fase VOTING',
  })
  @ApiResponse({
    status: 409,
    description: 'Double voting terdeteksi: nullifier sudah pernah digunakan',
  })
  @ApiResponse({
    status: 422,
    description:
      'Verifikasi ZKP gagal, merkleTreeRoot tidak cocok dengan frozenMerkleRoot, atau scope/message/keyId tidak sesuai',
  })
  @ApiResponse({
    status: 502,
    description:
      'Kegagalan komunikasi RPC node Hyperledger Besu atau transaksi smart contract revert',
  })
  async submitVote(@Body() dto: SubmitVoteDto) {
    return this.relayerService.submitVote(dto);
  }
}

