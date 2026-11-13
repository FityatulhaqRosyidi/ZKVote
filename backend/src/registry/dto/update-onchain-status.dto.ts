import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class OracleConfirmationItemDto {
  @ApiPropertyOptional({
    description: 'UUID registrasi internal dari snapshot',
  })
  @IsOptional()
  @IsString()
  registrationId?: string;

  @ApiProperty({
    description: 'Nilai publik Semaphore identityCommitment yang didaftarkan on-chain',
  })
  @IsString()
  @IsNotEmpty()
  identityCommitment!: string;

  @ApiProperty({
    description: 'Transaction hash dari addMember / addMembers pada Semaphore Group Contract',
    example:
      '0x1111111111111111111111111111111111111111111111111111111111111111',
  })
  @IsString()
  @IsNotEmpty()
  txHash!: string;

  @ApiProperty({
    description: 'Index leaf pada Merkle tree Semaphore Group (event MemberAdded)',
    example: 0,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  leafIndex!: number;

  @ApiPropertyOptional({
    description: 'Nomor blok transaksi on-chain',
    example: 42,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  blockNumber?: number;

  @ApiPropertyOptional({
    description: 'Merkle root terbaru setelah penambahan anggota',
  })
  @IsOptional()
  @IsString()
  newMerkleRoot?: string;
}

export class UpdateOnChainStatusDto {
  @ApiProperty({
    description: 'ID pemilihan (electionId)',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  electionId!: number;

  @ApiPropertyOptional({
    description: 'Versi snapshot yang sedang dikonfirmasi oleh Eligibility Oracle',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  snapshotVersion?: number;

  @ApiPropertyOptional({
    description: 'Daftar konfirmasi registrasi on-chain secara batch',
    type: [OracleConfirmationItemDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OracleConfirmationItemDto)
  confirmations?: OracleConfirmationItemDto[];

  // Dukungan payload tunggal (single confirmation convenience fields)
  @ApiPropertyOptional({
    description: 'UUID registrasi (jika mengirim konfirmasi tunggal)',
  })
  @IsOptional()
  @IsString()
  registrationId?: string;

  @ApiPropertyOptional({
    description: 'identityCommitment (jika mengirim konfirmasi tunggal)',
  })
  @IsOptional()
  @IsString()
  identityCommitment?: string;

  @ApiPropertyOptional({
    description: 'Transaction hash on-chain (jika mengirim konfirmasi tunggal)',
  })
  @IsOptional()
  @IsString()
  txHash?: string;

  @ApiPropertyOptional({
    description: 'Index leaf Merkle tree (jika mengirim konfirmasi tunggal)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  leafIndex?: number;
}

