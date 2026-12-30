import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

const CLIENT_ERRORS: Record<string, [HttpStatus, string]> = {
  ER_DUP_ENTRY: [HttpStatus.CONFLICT, 'That record already exists'],
  ER_NO_REFERENCED_ROW_2: [HttpStatus.BAD_REQUEST, 'A linked record does not exist'],
  ER_ROW_IS_REFERENCED_2: [HttpStatus.CONFLICT, 'This record is still in use and cannot be removed'],
  ER_DATA_TOO_LONG: [HttpStatus.BAD_REQUEST, 'One of the values is too long'],
  ER_WARN_DATA_OUT_OF_RANGE: [HttpStatus.BAD_REQUEST, 'One of the values is out of range'],
  ER_TRUNCATED_WRONG_VALUE: [HttpStatus.BAD_REQUEST, 'One of the values has the wrong format'],
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: [HttpStatus.BAD_REQUEST, 'One of the values has the wrong format'],
};

const UNAVAILABLE = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR',
]);

/** Turns database errors into useful status codes without sending SQL or driver details to the client. */
@Catch()
export class DatabaseExceptionFilter extends BaseExceptionFilter {
  private readonly log = new Logger('Database');

  catch(exception: any, host: ArgumentsHost) {
    if (exception instanceof HttpException) return super.catch(exception, host);
    const code: string | undefined = exception?.driverError?.code ?? exception?.code;
    if (code && CLIENT_ERRORS[code]) {
      const [status, message] = CLIENT_ERRORS[code];
      this.log.warn(`${code} answered with ${status}`);
      return super.catch(new HttpException({ statusCode: status, message }, status), host);
    }
    if (code && UNAVAILABLE.has(code)) {
      this.log.error(`Database unavailable: ${code}`);
      const status = HttpStatus.SERVICE_UNAVAILABLE;
      return super.catch(
        new HttpException({ statusCode: status, message: 'The service is temporarily unavailable. Please try again.' }, status),
        host,
      );
    }
    return super.catch(exception, host);
  }
}
