import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ElectionStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class SyncCandidateDto {
  @ApiProperty({
    description: 'ID kandidat sesuai smart contract / ballot plaintext',
    example: '1',
  })
  @IsString()
  @IsNotEmpty()
  candidateId!: string;

  @ApiProperty({
    description: 'Nama kandidat / pasangan calon',
    example: 'Paslon 01 — Pratama & Nabila',
  })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({
    description: 'Visi & misi kandidat',
  })
  @IsOptional()
  @IsString()
  vision?: string;

  @ApiPropertyOptional({
    description: 'URI metadata tambahan (misal IPFS)',
  })
  @IsOptional()
  @IsString()
  metadataUri?: string;
}

export class SyncElectionDto {
  @ApiPropertyOptional({
    description: 'Judul pemilihan (jika tidak diambil dari on-chain)',
    example: 'Pemilihan Ketua BEM KM 2026',
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: 'Deskripsi pemilihan',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Status fase pemilihan',
    enum: ElectionStatus,
  })
  @IsOptional()
  @IsEnum(ElectionStatus)
  status?: ElectionStatus;

  @ApiPropertyOptional({
    description: 'ID grup di Semaphore contract',
    example: '1',
  })
  @IsOptional()
  @IsString()
  semaphoreGroupId?: string;

  @ApiPropertyOptional({
    description: 'Merkle root yang dibekukan saat fase VOTING dimulai',
  })
  @IsOptional()
  @IsString()
  frozenMerkleRoot?: string;

  @ApiPropertyOptional({
    description: 'Waktu mulai pemilihan (ISO 8601)',
  })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({
    description: 'Waktu selesai pemilihan (ISO 8601)',
  })
  @IsOptional()
  @IsDateString()
  endTime?: string;

  @ApiPropertyOptional({
    description: 'Transaction hash pembuatan pemilihan (ElectionCreated)',
  })
  @IsOptional()
  @IsString()
  createdTxHash?: string;

  @ApiPropertyOptional({
    description: 'Transaction hash penutupan pemilihan (ElectionClosed)',
  })
  @IsOptional()
  @IsString()
  closedTxHash?: string;

  @ApiPropertyOptional({
    description: 'Daftar kandidat pemilihan',
    type: [SyncCandidateDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SyncCandidateDto)
  candidates?: SyncCandidateDto[];
}

