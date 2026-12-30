import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class AppService {
  constructor(private readonly dataSource: DataSource) {}

  getHealthStatus() {
    return {
      status: 'UP',
      service: 'SportLK Backend API',
      timestamp: new Date().toISOString(),
      platform: 'NestJS + MySQL + TypeORM',
      version: '1.0.0',
    };
  }

  async getReadiness() {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ ...this.getHealthStatus(), status: 'DOWN', database: 'DOWN' });
    }
    return { ...this.getHealthStatus(), database: 'UP' };
  }
}
