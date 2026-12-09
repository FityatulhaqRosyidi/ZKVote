import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { BallotEnvelopeDto } from '../../relayer/dto/submit-vote.dto';

export class RecordedBallotInputDto {
  @ApiPropertyOptional({
    description: 'Nullifier unik dari event VoteCast',
  })
  @IsString()
  nullifier!: string;

  @ApiPropertyOptional({
    description: 'BallotEnvelope terenkripsi dari event VoteCast',
    type: BallotEnvelopeDto,
  })
  @ValidateNested()
  @Type(() => BallotEnvelopeDto)
  ballot!: BallotEnvelopeDto;

  @ApiPropertyOptional({
    description: 'Hash pesan ballotMessage(ballot) dari event VoteCast',
  })
  @IsOptional()
  @IsString()
  message?: string;

  @ApiPropertyOptional({
    description: 'Transaction hash dari transaksi VoteCast',
  })
  @IsOptional()
  @IsString()
  txHash?: string;

  @ApiPropertyOptional({
    description: 'Nomor blok transaksi VoteCast',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  blockNumber?: number;
}

export class ExecuteTallyDto {
  @ApiPropertyOptional({
    description:
      'Daftar ballot opsional (fallback/simulasi jika tidak mengambil langsung dari event log RPC)',
    type: [RecordedBallotInputDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RecordedBallotInputDto)
  ballots?: RecordedBallotInputDto[];

  @ApiPropertyOptional({
    description:
      'Jika true, lewati pengiriman transaksi publishResult ke ResultsRegistry apabila node RPC sedang offline',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  skipOnChainPublish?: boolean;

  @ApiPropertyOptional({
    description:
      'Batas blok awal inklusif saat membaca event VoteCast dari VotingContract (BE-02)',
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  fromBlock?: number;

  @ApiPropertyOptional({
    description:
      'Batas blok akhir inklusif saat membaca event VoteCast dari VotingContract (BE-02)',
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  toBlock?: number;
}

