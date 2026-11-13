import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';

export class RegisterCommitmentDto {
  @ApiProperty({
    description: 'ID pemilihan (electionId sesuai ElectionManager)',
    example: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  electionId!: number;

  @ApiProperty({
    description:
      'Nilai publik Semaphore identityCommitment dalam bentuk string uint256 (0 < commitment < SNARK_FIELD)',
    example:
      '12345678901234567890123456789012345678901234567890123456789012345678',
  })
  @IsString()
  @IsNotEmpty({ message: 'identityCommitment wajib diisi' })
  identityCommitment!: string;
}

