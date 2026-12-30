// Prüft, ob jemand wirklich Besitzer des Minecraft-Kontos ist, ohne je einen Token zu sehen.
// Das Spiel holt sich bei Mojang ein Schlüsselpaar für den signierten Chat. Mojang unterschreibt darin Konto, Ablauf und öffentlichen Schlüssel.
// Wer damit unsere Zufallszahl unterschreibt, hat das Konto.
import RESERVE from './schluessel.js';

const MOJANG = 'https://api.minecraftservices.com/publickeys';
const TAG = 24 * 3600_000;

export const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const verify = async (spki, hash, signature, data) => {
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash };
  const key = await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify']);
  return crypto.subtle.verify(algorithm, key, signature, data);
};

/** Was Mojang unterschreibt: Kennung, Ablauf in Millisekunden und der Schlüssel. */
export function payload(uuid, expires, key) {
  const data = new Uint8Array(24 + key.length);
  const hex = uuid.replaceAll('-', '');
  for (let i = 0; i < 16; i++) data[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  new DataView(data.buffer).setBigUint64(16, BigInt(expires));
  data.set(key, 24);
  return data;
}

/** Mojangs Schlüssel, höchstens einmal am Tag geholt. Klappt das nicht, gelten die zuletzt bekannten. */
export class Mojang {
  constructor(storage, extra) {
    this.storage = storage;
    this.extra = extra ? JSON.parse(extra) : [];
  }
  async keys(fresh) {
    this.known ??= (await this.storage.get('schluessel')) ?? { at: 0, keys: [] };
    const age = Date.now() - this.known.at;
    if (age > TAG || fresh && age > 600_000) {
      try {
        const answer = await fetch(MOJANG, { headers: { 'User-Agent': 'fem-client-server/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
        if (!answer.ok) throw new Error(`Antwort ${answer.status}`);
        const keys = (await answer.json()).playerCertificateKeys.map((one) => one.publicKey);
        if (!keys.length) throw new Error('Liste leer');
        this.known = { at: Date.now(), keys };
      } catch (e) {
        console.warn('Mojangs Schlüssel nicht geladen:', e.message);
        // In zehn Minuten der nächste Versuch.
        this.known = { at: Date.now() - TAG + 600_000, keys: this.known.keys, fehler: e.message };
      }
      await this.storage.put('schluessel', this.known);
    }
    return [...new Set([...this.known.keys, ...RESERVE, ...this.extra])];
  }
  async signed(data, signature) {
    for (const fresh of [false, true]) {
      for (const key of await this.keys(fresh)) if (await verify(bytes(key), 'SHA-1', signature, data)) return true;
    }
    return false;
  }
}

export async function genuine(mojang, { id, exp, key, sig, proof }, challenge) {
  if (!Number.isSafeInteger(exp) || exp < Date.now()) return false;
  const spki = bytes(key);
  if (spki.length > 1000) return false;
  // Erst die eigene Unterschrift, dann erst fragen wir womöglich Mojang.
  if (!await verify(spki, 'SHA-256', bytes(proof), new TextEncoder().encode(challenge))) return false;
  return mojang.signed(payload(id, exp, spki), bytes(sig));
}

/** Kürzel eines Kontos. Damit fragt das Spiel nach Mitspielern, ohne deren Kennungen zu verraten. */
export async function short(uuid) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`fem:${uuid}`)));
  return [...hash.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
