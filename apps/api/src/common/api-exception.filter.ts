import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request>();
    const response = context.getResponse<Response>();
    const isHttpException = exception instanceof HttpException;
    const parserFailure = classifyParserFailure(exception);
    const status = parserFailure?.status ?? (isHttpException
      ? exception.getStatus()
      : HttpStatus.INTERNAL_SERVER_ERROR);
    const body = isHttpException ? exception.getResponse() : undefined;

    response.status(status).json({
      request_id: request.requestId,
      status,
      code: parserFailure?.code ?? normalizeCode(body, status),
      error: parserFailure?.message ?? normalizeError(body, status),
      timestamp: new Date().toISOString(),
    });
  }
}

export function classifyParserFailure(exception: unknown): { status: number; code: string; message: string } | null {
  if (!exception || typeof exception !== 'object') return null;
  const candidate = exception as { status?: unknown; statusCode?: unknown; type?: unknown };
  const status = candidate.status ?? candidate.statusCode;
  if (status === HttpStatus.PAYLOAD_TOO_LARGE && candidate.type === 'entity.too.large') {
    return { status, code: 'REQUEST_BODY_TOO_LARGE', message: 'Request body exceeds the allowed size' };
  }
  if (status === HttpStatus.BAD_REQUEST && candidate.type === 'entity.parse.failed') {
    return { status, code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' };
  }
  return null;
}

function normalizeCode(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'code' in body && typeof (body as { code: unknown }).code === 'string') {
    return (body as { code: string }).code;
  }
  return status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_REJECTED';
}

function normalizeError(body: unknown, status: number): string {
  if (typeof body === 'string') return body;
  if (body && typeof body === 'object' && 'message' in body) {
    const message = (body as { message: unknown }).message;
    if (Array.isArray(message)) return message.join('; ');
    if (typeof message === 'string') return message;
  }
  return status === HttpStatus.INTERNAL_SERVER_ERROR
    ? 'Internal server error'
    : 'Request failed';
}
