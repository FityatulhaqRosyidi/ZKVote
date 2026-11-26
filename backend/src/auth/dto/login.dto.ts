import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({
    description: 'NIM / NIK pemilih dari sistem akademik / DPT',
    example: '13521001',
  })
  @IsString()
  @IsNotEmpty({ message: 'NIM/NIK (externalId) wajib diisi' })
  @MaxLength(64)
  externalId!: string;

  @ApiProperty({
    description: 'Password atau token autentikasi pemilih',
    example: 'voter123',
  })
  @IsString()
  @IsNotEmpty({ message: 'Password wajib diisi' })
  @MaxLength(128)
  password!: string;
}

