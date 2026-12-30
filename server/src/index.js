import { DurableObject } from 'cloudflare:workers';
import { Mojang, genuine, short } from './ausweis.js';

// Ein Raum für alle. Er schläft zwischen den Nachrichten (Hibernation), die Verbindungen bleiben dabei offen.
// Dauerhaft gespeichert sind nur Konten, die die Freundesliste nutzen, und ihre Freundschaften. Alles andere hängt an der Verbindung und verschwindet mit ihr.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OUTFIT = /^OUTFIT-[A-Za-z0-9_-]{4,300}$/;
const EMOTE = /^[a-z0-9_]{1,32}$/;
const KURZ = /^[0-9a-f]{20}$/;
// Adresse eines Servers, "einzel" oder "" für: spielt, aber wo bleibt geheim.
const ORT = /^[A-Za-z0-9._-]{1,120}(:\d{1,5})?$/;
const VERSION = /^[0-9a-z.-]{1,20}$/;
const NAHE = 80;
const FREUNDE = 200;
const JAHR = 365 * 24 * 3600_000;

const raum = (env) => env.RAUM.get(env.RAUM.idFromName('alle'), { locationHint: 'weur' });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/status') return Response.json(await raum(env).status());
    if (pathname !== '/verbinden') return new Response('Fem-client\n', { status: pathname === '/' ? 200 : 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket erwartet\n', { status: 426 });
    return raum(env).fetch(request);
  },
};

export class Raum extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.mojang = new Mojang(ctx.storage, env.SCHLUESSEL);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS konto (id TEXT PRIMARY KEY, gesehen INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS freund (von TEXT, an TEXT, PRIMARY KEY (von, an)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS freund_an ON freund (an);
      CREATE TABLE IF NOT EXISTS sperre (von TEXT, an TEXT, PRIMARY KEY (von, an)) WITHOUT ROWID;`);
    /** Angemeldete nach Kürzel und nach Konto. Nach dem Schlafen neu aufgebaut. */
    this.byShort = new Map();
    this.byId = new Map();
    this.info = new Map();
    this.pace = new WeakMap();
    for (const ws of ctx.getWebSockets()) this.know(ws, ws.deserializeAttachment());
  }

  /** Nur ob alles läuft, nichts über Spieler. mojang: Kamen die Schlüssel frisch von Mojang oder aus der Reserve? */
  async status() {
    await this.mojang.keys();
    const { keys, fehler = null } = this.mojang.known;
    return { laeuft: true, mojang: keys.length > 0 ? 'frisch' : 'reserve', fehler };
  }

  know(ws, info) {
    this.info.set(ws, info);
    if (!info.id) return;
    this.byShort.set(info.kurz, ws);
    this.byId.set(info.id, ws);
  }
  /** Die Verbindung trägt ihren Stand selbst, damit er das Schlafen übersteht. */
  keep(ws) { ws.serializeAttachment(this.info.get(ws)); }
  send(ws, message) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Schon getrennt, webSocketClose räumt auf.
    }
  }

  async fetch(request) {
    const now = Date.now();
    let waiting = 0;
    for (const [ws, info] of this.info) {
      if (info.id) continue;
      if (now - info.seit > 30_000) this.end(ws, 4002, 'Keine Anmeldung');
      else waiting++;
    }
    if (waiting > 300) return new Response('Voll\n', { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const wort = `fem-client:1:${new URL(request.url).host}:${crypto.randomUUID()}`;
    this.info.set(server, { wort, seit: now });
    this.keep(server);
    this.send(server, { t: 'hallo', wort });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Höchstens 60 Nachrichten auf einmal und drei je Sekunde auf Dauer. */
  tooFast(ws) {
    const now = Date.now();
    const pace = this.pace.get(ws) ?? { left: 60, at: now };
    pace.left = Math.min(60, pace.left + (now - pace.at) * .003) - 1;
    pace.at = now;
    this.pace.set(ws, pace);
    return pace.left < 0;
  }

  async webSocketMessage(ws, text) {
    const info = this.info.get(ws);
    if (!info) return;
    if (typeof text !== 'string' || text.length > 8000 || this.tooFast(ws)) return this.end(ws, 1008, 'Zu viel');
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return this.end(ws, 1007, 'Kein JSON');
    }
    if (!info.id) return message?.t === 'ich' ? this.login(ws, info, message) : this.end(ws, 4002, 'Keine Anmeldung');
    switch (message?.t) {
      case 'zeige': return this.show(ws, info, message);
      case 'emote': return this.emote(ws, info, message);
      case 'freunde': return this.presence(ws, info, message);
      case 'frage': case 'raus': case 'sperre': return this.friend(ws, info, message);
      case 'loeschen': return this.erase(ws, info);
    }
  }

  async login(ws, info, message) {
    const { wort } = info;
    // Das Wort gilt einmal, auch wenn zwei Nachrichten zugleich kommen.
    if (!wort) return;
    info.wort = null;
    let good = false;
    try {
      good = UUID.test(message.id) && await genuine(this.mojang, message, wort);
    } catch {
      // Kaputte Schlüssel oder Zeichen.
    }
    if (!good) return this.end(ws, 4003, 'Konto nicht bestätigt');
    const kurz = await short(message.id);
    if (!this.info.has(ws)) return;
    const old = this.byId.get(message.id);
    if (old) this.end(old, 4001, 'Woanders angemeldet');
    this.know(ws, { id: message.id, kurz, nahe: [], outfit: '', zeigt: false });
    this.keep(ws);
    this.send(ws, { t: 'da' });
  }

  end(ws, code, reason) {
    this.leave(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Schon zu.
    }
  }
  webSocketClose(ws) { this.leave(ws); }
  webSocketError(ws) { this.leave(ws); }
  leave(ws) {
    const info = this.info.get(ws);
    if (!info) return;
    const seen = info.id ? this.seen(info) : [];
    this.info.delete(ws);
    if (!info.id) return;
    if (this.byShort.get(info.kurz) === ws) this.byShort.delete(info.kurz);
    if (this.byId.get(info.id) === ws) this.byId.delete(info.id);
    for (const other of seen) this.send(other, { t: 'weg', p: info.kurz });
    if (info.freunde) this.tell(info, false);
  }

  /* ---------- Kosmetik ---------- */

  /** Wen dieses Konto sieht. Nur wer sich gegenseitig in der Nähe hat, erfährt voneinander, sonst könnte man Fremden nachspüren. */
  seen(info) {
    if (!info.zeigt) return [];
    return info.nahe.map((kurz) => this.byShort.get(kurz)).filter((ws) => {
      const other = ws && this.info.get(ws);
      return other?.zeigt && other !== info && other.nahe.includes(info.kurz);
    });
  }
  look(info) {
    return { t: 'an', p: info.kurz, o: info.outfit, ...(info.emote && { e: info.emote, a: Date.now() - info.beginn }) };
  }

  /** an: mitmachen, o: Outfit, n: Kürzel der Spieler in der Nähe. Was fehlt, bleibt. */
  show(ws, info, { an, o, n }) {
    const before = new Set(this.seen(info));
    if (an !== undefined) info.zeigt = an === true;
    const changed = o !== undefined && o !== info.outfit && (o === '' || OUTFIT.test(o));
    if (changed) info.outfit = o;
    if (Array.isArray(n)) info.nahe = [...new Set(n.filter((one) => KURZ.test(one)))].slice(0, NAHE);
    if (!info.zeigt) Object.assign(info, { nahe: [], outfit: '', emote: null });
    this.keep(ws);
    const after = this.seen(info);
    for (const other of after) {
      const fresh = !before.delete(other);
      if (fresh) this.send(ws, this.look(this.info.get(other)));
      if (fresh || changed) this.send(other, this.look(info));
    }
    for (const other of before) {
      this.send(other, { t: 'weg', p: info.kurz });
      this.send(ws, { t: 'weg', p: this.info.get(other).kurz });
    }
  }

  emote(ws, info, { e }) {
    if (!info.zeigt || e !== '' && !EMOTE.test(e)) return;
    info.emote = e || null;
    info.beginn = Date.now();
    this.keep(ws);
    for (const other of this.seen(info)) this.send(other, { t: 'emote', p: info.kurz, e });
  }

  /* ---------- Freunde ---------- */

  has(table, from, to) { return this.sql.exec(`SELECT 1 FROM ${table} WHERE von = ? AND an = ?`, from, to).toArray().length > 0; }
  out(id) { return this.sql.exec('SELECT an FROM freund WHERE von = ?', id).toArray().map((row) => row.an); }
  in(id) { return this.sql.exec('SELECT von FROM freund WHERE an = ?', id).toArray().map((row) => row.von); }
  /** Freunde sind zwei, die sich gegenseitig eingetragen haben. Eine Richtung allein ist eine Anfrage. */
  friends(id) {
    const asked = new Set(this.in(id));
    return this.out(id).filter((one) => asked.has(one));
  }
  state(id) {
    const info = this.info.get(this.byId.get(id));
    return info?.freunde ? { p: id, on: true, ort: info.ort, v: info.version } : { p: id, on: false };
  }
  list(id) {
    const ws = this.byId.get(id);
    if (!ws || !this.info.get(ws).freunde) return;
    const out = this.out(id);
    const asked = this.in(id);
    this.send(ws, { t: 'liste', freunde: out.filter((one) => asked.includes(one)).map((one) => this.state(one)),
      anfragen: asked.filter((one) => !out.includes(one)), offen: out.filter((one) => !asked.includes(one)) });
  }
  /** Sagt allen Freunden, die gerade da sind, was sich geändert hat. */
  tell(info, on) {
    const state = on ? this.state(info.id) : { p: info.id, on: false };
    for (const id of this.friends(info.id)) {
      const ws = this.byId.get(id);
      if (ws && this.info.get(ws).freunde) this.send(ws, { t: 'stand', ...state });
    }
  }

  presence(ws, info, { an, ort, v }) {
    const was = info.freunde;
    info.freunde = an === true;
    const place = typeof ort === 'string' && ORT.test(ort) ? ort : '';
    const version = typeof v === 'string' && VERSION.test(v) ? v : '';
    const moved = info.ort !== place || info.version !== version;
    info.ort = info.freunde ? place : undefined;
    info.version = info.freunde ? version : undefined;
    this.keep(ws);
    if (info.freunde && !was) {
      const now = Date.now();
      const known = this.sql.exec('SELECT gesehen FROM konto WHERE id = ?', info.id).toArray()[0];
      if (!known || now - known.gesehen > 24 * 3600_000) this.sql.exec('INSERT OR REPLACE INTO konto VALUES (?, ?)', info.id, now);
      this.ctx.waitUntil(this.plan());
      this.list(info.id);
    }
    if (info.freunde !== !!was || info.freunde && moved) this.tell(info, info.freunde);
  }

  friend(ws, info, { t, p }) {
    if (!info.freunde || !UUID.test(p) || p === info.id) return;
    if (t === 'frage') {
      // Gibt es das Konto hier nicht oder will es nicht, klingt die Antwort gleich.
      const known = this.sql.exec('SELECT 1 FROM konto WHERE id = ?', p).toArray().length > 0;
      if (!known || this.has('sperre', p, info.id)) return this.send(ws, { t: 'fehler', f: 'unbekannt', p });
      if (this.out(info.id).length >= FREUNDE) return this.send(ws, { t: 'fehler', f: 'voll', p });
      if (this.in(p).length >= 2 * FREUNDE) return this.send(ws, { t: 'fehler', f: 'voll', p });
      this.sql.exec('DELETE FROM sperre WHERE von = ? AND an = ?', info.id, p);
      this.sql.exec('INSERT OR IGNORE INTO freund VALUES (?, ?)', info.id, p);
    } else {
      this.sql.exec('DELETE FROM freund WHERE von = ? AND an = ? OR von = ? AND an = ?', info.id, p, p, info.id);
      if (t === 'sperre' && this.sql.exec('SELECT COUNT(*) AS n FROM sperre WHERE von = ?', info.id).one().n < 1000)
        this.sql.exec('INSERT OR IGNORE INTO sperre VALUES (?, ?)', info.id, p);
    }
    this.list(info.id);
    this.list(p);
  }

  forget(id) {
    const others = new Set([...this.in(id), ...this.out(id)]);
    this.sql.exec('DELETE FROM freund WHERE von = ? OR an = ?', id, id);
    this.sql.exec('DELETE FROM sperre WHERE von = ? OR an = ?', id, id);
    this.sql.exec('DELETE FROM konto WHERE id = ?', id);
    for (const other of others) this.list(other);
  }
  /** Alles zu diesem Konto weg, auf Wunsch des Besitzers. */
  erase(ws, info) {
    this.forget(info.id);
    this.send(ws, { t: 'geloescht' });
    this.end(ws, 4004, 'Gelöscht');
  }

  /* ---------- Aufräumen ---------- */

  async plan() { if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 7 * 24 * 3600_000); }
  /** Wer ein Jahr nicht da war, wird vergessen. */
  async alarm() {
    const old = this.sql.exec('SELECT id FROM konto WHERE gesehen < ? LIMIT 500', Date.now() - JAHR).toArray();
    for (const { id } of old) this.forget(id);
    if (this.sql.exec('SELECT 1 FROM konto LIMIT 1').toArray().length) await this.plan();
  }
}
