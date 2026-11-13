import {
  ArgumentsHost,
  BadGatewayException,
  Catch,
  ConflictException,
  ExceptionFilter,
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Response } from 'express';

/**
 * Memetakan error revert dari smart contract atau kegagalan RPC viem
 * menjadi HttpException standar sesuai spesifikasi Bagian 6 BACKEND_PLAN.md.
 */
export function mapBlockchainError(error: unknown): HttpException {
  if (error instanceof HttpException) {
    return error;
  }

  const rawMessage =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error ?? 'Unknown blockchain error');

  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('nullifieralreadyused') ||
    lower.includes('doublevoting') ||
    lower.includes('double voting') ||
    lower.includes('nullifier already used')
  ) {
    return new ConflictException(
      'Double voting terdeteksi di smart contract: nullifier sudah pernah digunakan',
    );
  }

  if (
    lower.includes('invalidproof') ||
    lower.includes('invalidmerkle') ||
    lower.includes('invalidscope') ||
    lower.includes('ballotmessagemismatch') ||
    lower.includes('invalid zk proof')
  ) {
    return new UnprocessableEntityException(
      `Verifikasi bukti ZKP / parameter surat suara ditolak oleh smart contract: ${extractRevertReason(rawMessage)}`,
    );
  }

  if (
    lower.includes('electionnotopen') ||
    lower.includes('electionclosed') ||
    lower.includes('notinvotingphase') ||
    lower.includes('voting period')
  ) {
    return new ForbiddenException(
      `Pemilihan tidak sedang menerima suara di smart contract: ${extractRevertReason(rawMessage)}`,
    );
  }

  return new BadGatewayException(
    `Kegagalan komunikasi RPC Hyperledger Besu atau transaksi smart contract revert: ${extractRevertReason(rawMessage)}`,
  );
}

function extractRevertReason(message: string): string {
  const firstLine = message.split('\n')[0]?.trim() ?? message;
  return firstLine.length > 240 ? `${firstLine.slice(0, 240)}...` : firstLine;
}

@Catch()
export class GlobalRpcExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    const httpException =
      exception instanceof HttpException
        ? exception
        : mapBlockchainError(exception);

    const status =
      httpException.getStatus?.() ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const exceptionResponse = httpException.getResponse();

    const body =
      typeof exceptionResponse === 'object' && exceptionResponse !== null
        ? exceptionResponse
        : {
            statusCode: status,
            message: String(exceptionResponse),
          };

    response.status(status).json({
      ...body,
      timestamp: new Date().toISOString(),
    });
  }
}

