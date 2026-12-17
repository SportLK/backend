import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Notification, NotificationType } from './notification.entity';

export type NotificationAudience = 'ALL' | 'PLAYERS' | 'MANAGERS' | 'ORGANIZERS';

@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification) private readonly notifications: Repository<Notification>,
    private readonly dataSource: DataSource,
  ) {}

  listForUser(userId: string) {
    return this.notifications.find({ where: { recipientId: userId }, order: { createdAt: 'DESC' }, take: 50 });
  }

  async listAllForAdmin() {
    const rows = await this.dataSource.query(`
      SELECT
        MIN(n.id) as id,
        n.notification_title as title,
        MAX(n.notification_body) as body,
        n.notification_type as kind,
        COUNT(*) as recipientCount,
        SUM(CASE WHEN n.is_read = 1 THEN 1 ELSE 0 END) as readCount,
        MAX(n.created_at) as createdAt
      FROM notifications n
      GROUP BY n.notification_title, n.notification_type, DATE_FORMAT(n.created_at, '%Y-%m-%d %H:%i')
      ORDER BY MAX(n.created_at) DESC
      LIMIT 100
    `);

    return (rows || []).map((row: any) => ({
      id: String(row.id),
      title: row.title,
      body: row.body,
      kind: row.kind || 'SYSTEM',
      recipientCount: Number(row.recipientCount || 0),
      readCount: Number(row.readCount || 0),
      audience: Number(row.recipientCount || 0) > 1 ? 'Platform Broadcast' : 'Targeted User',
      status: 'Sent',
      createdAt: row.createdAt,
    }));
  }

  async broadcast(dto: { title: string; body: string; audience?: NotificationAudience; kind?: string }) {
    const audience = dto.audience ?? 'ALL';
    let whereClause = "account_status = 'ACTIVE' AND base_role != 'ADMIN'";
    if (audience === 'MANAGERS') {
      whereClause = "account_status = 'ACTIVE' AND is_team_manager = 1";
    } else if (audience === 'ORGANIZERS') {
      whereClause = "account_status = 'ACTIVE' AND is_tournament_organizer = 1";
    } else if (audience === 'PLAYERS') {
      whereClause = "account_status = 'ACTIVE' AND base_role = 'PLAYER' AND is_team_manager = 0 AND is_tournament_organizer = 0";
    }

    const recipients: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM users WHERE ${whereClause}`,
    );

    if (!recipients.length) {
      return { sentCount: 0, message: 'No matching active users found for the selected audience.' };
    }

    const rawKind = dto.kind?.toUpperCase();
    const notificationType = rawKind && rawKind in NotificationType
      ? (rawKind as NotificationType)
      : NotificationType.SYSTEM;

    const entities = recipients.map((u) =>
      this.notifications.create({
        recipientId: String(u.id),
        notificationTitle: dto.title.trim(),
        notificationBody: dto.body.trim(),
        notificationType,
        isRead: false,
      }),
    );

    await this.notifications.save(entities);
    return { sentCount: entities.length, audience, title: dto.title.trim() };
  }

  create(userId: string, title: string, body: string, kind = 'SYSTEM') {
    const notificationType = (kind?.toUpperCase() in NotificationType)
      ? (kind.toUpperCase() as NotificationType)
      : NotificationType.SYSTEM;

    return this.notifications.save(this.notifications.create({
      recipientId: userId,
      notificationTitle: title,
      notificationBody: body,
      notificationType,
      isRead: false,
    }));
  }

  async markRead(id: string, userId: string) {
    const notification = await this.notifications.findOne({ where: { id, recipientId: userId } });
    if (!notification) throw new NotFoundException('Notification not found');
    notification.isRead = true;
    return this.notifications.save(notification);
  }

  async markAllRead(userId: string) {
    await this.notifications.createQueryBuilder().update()
      .set({ isRead: true })
      .where('recipient_id = :userId AND is_read = false', { userId })
      .execute();
    return { success: true };
  }
}
