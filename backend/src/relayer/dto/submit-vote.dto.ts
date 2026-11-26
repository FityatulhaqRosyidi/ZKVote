import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class BallotEnvelopeDto {
  @ApiProperty({
    description: 'Versi format amplop suara terenkripsi',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Equals(1, { message: 'Unsupported ballot version: harus bernilai 1' })
  version!: 1;

  @ApiProperty({
    description: 'ID pemilihan dalam string',
    example: '1',
  })
  @IsString()
  @IsNotEmpty()
  electionId!: string;

  @ApiProperty({
    description: 'ID kunci enkripsi RSA-OAEP pemilihan (keccak256(n:e))',
    example:
      '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
  })
  @IsString()
  @IsNotEmpty()
  keyId!: string;

  @ApiProperty({
    description: 'IV AES-GCM (hex bytes)',
    example: '0x00112233445566778899aabb',
  })
  @IsString()
  @IsNotEmpty()
  iv!: string;

  @ApiProperty({
    description: 'Kunci sesi AES-256 yang dibungkus RSA-OAEP (hex bytes)',
  })
  @IsString()
  @IsNotEmpty()
  wrappedKey!: string;

  @ApiProperty({
    description: 'Ciphertext AES-GCM dari pilihan kandidat (hex bytes)',
  })
  @IsString()
  @IsNotEmpty()
  ciphertext!: string;
}

export class SemaphoreProofDto {
  @ApiProperty({
    description: 'Kedalaman Merkle tree grup Semaphore',
    example: 20,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  merkleTreeDepth!: number;

  @ApiProperty({
    description: 'Merkle tree root grup Semaphore (uint256 string)',
  })
  @IsString()
  @IsNotEmpty()
  merkleTreeRoot!: string;

  @ApiProperty({
    description: 'Nullifier unik pemilih untuk pemilihan ini (uint256 string)',
  })
  @IsString()
  @IsNotEmpty()
  nullifier!: string;

  @ApiProperty({
    description: 'Pesan terikat bukti ZKP = ballotMessage(ballot) (uint256 string)',
  })
  @IsString()
  @IsNotEmpty()
  message!: string;

  @ApiProperty({
    description: 'Scope pemilihan = electionScope(ctx) (uint256 string)',
  })
  @IsString()
  @IsNotEmpty()
  scope!: string;

  @ApiProperty({
    description: '8 elemen titik kurva bukti Groth16 (uint256 string[8])',
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(8)
  @ArrayMaxSize(8)
  @IsString({ each: true })
  points!: [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
}

export class SubmitVoteDto {
  @ApiPropertyOptional({
    description:
      'ID pemilihan (opsional jika sudah tercantum pada ballot.electionId)',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  electionId?: number;

  @ApiPropertyOptional({
    description: 'Amplop surat suara terenkripsi (BallotEnvelope)',
    type: BallotEnvelopeDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BallotEnvelopeDto)
  ballot?: BallotEnvelopeDto;

  @ApiPropertyOptional({
    description:
      'Alias untuk ballot (mendukung properti encryptedBallot maupun ballot)',
    type: BallotEnvelopeDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BallotEnvelopeDto)
  encryptedBallot?: BallotEnvelopeDto;

  @ApiProperty({
    description: 'Bukti Zero-Knowledge Proof Semaphore v4',
    type: SemaphoreProofDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => SemaphoreProofDto)
  proof!: SemaphoreProofDto;

  @ApiPropertyOptional({
    description: 'Nullifier (opsional, harus sama dengan proof.nullifier)',
  })
  @IsOptional()
  @IsString()
  nullifier?: string;

  @ApiPropertyOptional({
    description: 'Message (opsional, harus sama dengan proof.message)',
  })
  @IsOptional()
  @IsString()
  message?: string;
}

