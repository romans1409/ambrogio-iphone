// Prende il posto di src/secret.js: nel browser scrypt non c'è, PBKDF2 sì.
const ROUNDS = 600_000;
const hex = (bytes) => new Uint8Array(bytes).toHex?.() ?? Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

async function derive(secret, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: ROUNDS }, key, 256));
}

export async function hash(secret) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `${salt}:${await derive(secret, salt)}`;
}

export async function matches(secret, stored) {
  const [salt, expected] = stored.split(':');
  return await derive(String(secret), salt) === expected;
}
