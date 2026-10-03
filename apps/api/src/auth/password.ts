import argon2 from 'argon2';

/** Staff passwords are stored only as Argon2id hashes (Schema V1.2 §14.1). */
export const hashPassword = (plain: string): Promise<string> => argon2.hash(plain, { type: argon2.argon2id });

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

// Used when the email is unknown, so the response takes the same time either way.
let dummyHash: Promise<string> | null = null;
export async function burnPasswordCheck(plain: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(await dummyHash, plain);
}

export function checkPasswordPolicy(plain: unknown, minLength: number): string | null {
  if (typeof plain !== 'string' || plain.length < minLength) return `Password must be at least ${minLength} characters`;
  return null;
}
