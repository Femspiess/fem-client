// Startet den Server auf diesem Rechner und stellt Konten aus, wie Mojang es täte, nur mit eigenem Schlüssel.
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';
import { payload } from '../src/ausweis.js';

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const spki = (key) => key.export({ type: 'spki', format: 'der' });
export const mojang = pair();

export async function start(port = 0) {
  const flare = await unstable_startWorker({
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    bindings: { SCHLUESSEL: { type: 'plain_text', value: JSON.stringify([spki(mojang.publicKey).toString('base64')]) } },
    dev: { server: { hostname: '127.0.0.1', port }, inspector: false, persist: false, watch: false, logLevel: 'error' },
  });
  await flare.ready;
  return { flare, url: await flare.url };
}

/** Ein Konto mit Schlüsselpaar und Unterschrift. */
export function account({ id = randomUUID(), exp = Date.now() + 3600_000, by = mojang } = {}) {
  const own = pair();
  const key = spki(own.publicKey);
  return { id, exp, key: key.toString('base64'), sig: sign('sha1', payload(id, exp, key), by.privateKey).toString('base64'), own };
}

/** Eine Verbindung, die sich merkt, was ankommt. */
export class Player {
  constructor(url, who) {
    this.who = who;
    this.inbox = [];
    this.waiting = [];
    this.ws = new WebSocket(url.href.replace(/^http/, 'ws') + 'verbinden');
    this.closed = new Promise((done) => this.ws.addEventListener('close', (e) => done(e.code)));
    this.ws.addEventListener('message', (e) => {
      const message = JSON.parse(e.data);
      const at = this.waiting.findIndex((one) => one.t === message.t);
      if (at >= 0) this.waiting.splice(at, 1)[0].done(message);
      else this.inbox.push(message);
    });
  }
  send(message) { this.ws.send(JSON.stringify(message)); }
  next(t) {
    const at = this.inbox.findIndex((one) => one.t === t);
    if (at >= 0) return Promise.resolve(this.inbox.splice(at, 1)[0]);
    return new Promise((done, fail) => {
      this.waiting.push({ t, done });
      setTimeout(() => fail(new Error(`${t} kam nicht, da ist: ${JSON.stringify(this.inbox)}`)), 3000).unref();
    });
  }
  /** Kommt in kurzer Zeit nichts dieser Art? */
  async quiet(t) {
    await new Promise((done) => setTimeout(done, 150));
    return !this.inbox.some((one) => one.t === t);
  }
  async login(change = {}) {
    const { wort } = await this.next('hallo');
    const { own, ...pass } = this.who;
    this.send({ t: 'ich', ...pass, proof: sign('sha256', Buffer.from(wort), own.privateKey).toString('base64'), ...change });
    return this;
  }
  static async in(url, who = account()) {
    const player = await new Player(url, who).login();
    await player.next('da');
    return player;
  }
}
