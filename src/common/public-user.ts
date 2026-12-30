import type { User } from '../database/entities/user.entity';

export interface PublicUser {
  id: string;
  fullName: string;
  displayName: string;
  city: string | null;
  profileImageUrl: string | null;
}

/** The only user fields that may leave the API for someone who is not that user, their manager or an admin. */
export function toPublicUser(user: User): PublicUser;
export function toPublicUser(user: User | null | undefined): PublicUser | null;
export function toPublicUser(user: User | null | undefined): PublicUser | null {
  if (!user) return null;
  const name = user.fullName || 'Player';
  return {
    id: user.id,
    fullName: name,
    displayName: name,
    city: user.city ?? null,
    profileImageUrl: user.profileImageUrl ?? null,
  };
}
