export interface JwtSecrets {
  access: string;
  refresh: string;
}

/** Reads the signing secrets. There is no built-in fallback: a known secret would let anyone forge tokens. */
export function jwtSecrets(env: Record<string, string | undefined> = process.env): JwtSecrets {
  const access = env.JWT_ACCESS_SECRET ?? '';
  const refresh = env.JWT_REFRESH_SECRET ?? '';
  if (access.length < 32) throw new Error('Set JWT_ACCESS_SECRET to a random value of at least 32 characters.');
  if (refresh.length < 32) throw new Error('Set JWT_REFRESH_SECRET to a random value of at least 32 characters.');
  if (access === refresh) throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values.');
  return { access, refresh };
}
