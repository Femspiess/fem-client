import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { short } from '../src/ausweis.js';
import { Player, account, start } from './werkzeug.js';

let flare, url;
before(async () => { ({ flare, url } = await start()); });
after(() => flare.dispose());
const kurz = (player) => short(player.who.id);
const outfit = 'OUTFIT-AAAABBBB';

test('Anmeldung nur mit echtem Konto', async (t) => {
  await t.test('fremder Schlüssel statt Mojang', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const fake = await new Player(url, account({ by: generateKeyPairSync('rsa', { modulusLength: 2048 }) })).login();
    assert.equal(await fake.closed, 4003);
  });
  await t.test('abgelaufen', async () => assert.equal(await (await new Player(url, account({ exp: Date.now() - 1000 })).login()).closed, 4003));
  await t.test('Unterschrift eines anderen Kontos', async () => assert.equal(await (await new Player(url, account()).login({ id: account().id })).closed, 4003));
  await t.test('altes Wort', async () => assert.equal(await (await new Player(url, account()).login({ proof: 'AAAA' })).closed, 4003));
  await t.test('Unsinn', async () => assert.equal(await (await new Player(url, account()).login({ key: '%%%', id: 7 })).closed, 4003));
  await t.test('ohne Anmeldung', async () => {
    const player = new Player(url, account());
    await player.next('hallo');
    player.send({ t: 'zeige', an: true });
    assert.equal(await player.closed, 4002);
  });
});

test('zweite Anmeldung löst die erste ab', async () => {
  const who = account();
  const first = await Player.in(url, who);
  await Player.in(url, who);
  assert.equal(await first.closed, 4001);
});

test('Kosmetik sehen nur zwei, die sich gegenseitig sehen', async () => {
  const [a, b] = [await Player.in(url), await Player.in(url)];
  a.send({ t: 'zeige', an: true, o: outfit, n: [await kurz(b)] });
  b.send({ t: 'zeige', an: true, o: '', n: [] });
  assert.ok(await a.quiet('an'));
  assert.ok(await b.quiet('an'));
  a.send({ t: 'emote', e: 'wave' });
  b.send({ t: 'zeige', n: [await kurz(a)] });
  const seen = await b.next('an');
  assert.equal(seen.p, await kurz(a));
  assert.equal(seen.o, outfit);
  assert.equal(seen.e, 'wave');
  assert.ok(seen.a >= 0 && seen.a < 2000);
  assert.equal((await a.next('an')).o, '');

  a.send({ t: 'emote', e: '' });
  assert.equal((await b.next('emote')).e, '');
  a.send({ t: 'zeige', o: 'OUTFIT-CCCC' });
  assert.equal((await b.next('an')).o, 'OUTFIT-CCCC');
  a.send({ t: 'zeige', o: '<script>' });
  assert.ok(await b.quiet('an'));
  a.send({ t: 'zeige', an: false });
  assert.equal((await b.next('weg')).p, await kurz(a));
  a.send({ t: 'zeige', an: true, o: outfit, n: [await kurz(b)] });
  await b.next('an');
  a.ws.close();
  assert.equal((await b.next('weg')).p, await kurz(a));
});

test('Freunde: Anfrage, Annahme, Ort, Entfernen', async () => {
  const [a, b] = [await Player.in(url), await Player.in(url)];
  a.send({ t: 'freunde', an: true, ort: 'mc.beispiel.de:25570', v: '1.21.11' });
  assert.deepEqual(await a.next('liste'), { t: 'liste', freunde: [], anfragen: [], offen: [] });
  a.send({ t: 'frage', p: b.who.id });
  assert.equal((await a.next('fehler')).f, 'unbekannt');
  b.send({ t: 'freunde', an: true, ort: '' });
  await b.next('liste');
  a.send({ t: 'frage', p: b.who.id });
  assert.deepEqual((await a.next('liste')).offen, [b.who.id]);
  const asked = await b.next('liste');
  assert.deepEqual(asked.anfragen, [a.who.id]);
  assert.ok(!JSON.stringify(asked).includes('beispiel'), 'Vor der Annahme bleibt der Ort geheim');
  a.send({ t: 'freunde', an: true, ort: 'einzel', v: '26.3' });
  assert.ok(await b.quiet('stand'));
  b.send({ t: 'frage', p: a.who.id });
  assert.deepEqual((await b.next('liste')).freunde, [{ p: a.who.id, on: true, ort: 'einzel', v: '26.3' }]);
  await a.next('liste');
  a.send({ t: 'freunde', an: true, ort: 'play.beispiel.de', v: '26.3' });
  assert.equal((await b.next('stand')).ort, 'play.beispiel.de');
  a.send({ t: 'freunde', an: false });
  assert.deepEqual(await b.next('stand'), { t: 'stand', p: a.who.id, on: false });
  a.send({ t: 'freunde', an: true, ort: 'http://böse/§' });
  assert.equal((await b.next('stand')).ort, '');
  await a.next('liste');
  b.send({ t: 'raus', p: a.who.id });
  assert.deepEqual((await a.next('liste')).freunde, []);
});

test('Sperre klingt wie unbekannt', async () => {
  const [a, b] = [await Player.in(url), await Player.in(url)];
  for (const one of [a, b]) {
    one.send({ t: 'freunde', an: true });
    await one.next('liste');
  }
  a.send({ t: 'frage', p: b.who.id });
  await b.next('liste');
  await a.next('liste');
  b.send({ t: 'sperre', p: a.who.id });
  assert.deepEqual((await a.next('liste')).offen, []);
  a.send({ t: 'frage', p: b.who.id });
  assert.equal((await a.next('fehler')).f, 'unbekannt');
});

test('Löschen entfernt alles', async () => {
  const [a, b] = [await Player.in(url), await Player.in(url)];
  for (const one of [a, b]) {
    one.send({ t: 'freunde', an: true });
    await one.next('liste');
  }
  a.send({ t: 'frage', p: b.who.id });
  await b.next('liste');
  a.send({ t: 'loeschen' });
  assert.deepEqual((await b.next('liste')).anfragen, []);
  assert.equal(await a.closed, 4004);
  b.send({ t: 'frage', p: a.who.id });
  assert.equal((await b.next('fehler')).f, 'unbekannt');
});

test('zu viele Nachrichten trennen', async () => {
  const player = await Player.in(url);
  for (let i = 0; i < 80; i++) player.send({ t: 'emote', e: 'wave' });
  assert.equal(await player.closed, 1008);
});

test('nach dem Schlafen ist alles noch da', async () => {
  const [a, b] = [await Player.in(url), await Player.in(url)];
  a.send({ t: 'freunde', an: true, ort: 'mc.beispiel.de', v: '1.21.11' });
  b.send({ t: 'freunde', an: true, ort: '', v: '1.21.11' });
  await b.next('liste');
  a.send({ t: 'frage', p: b.who.id });
  await b.next('liste');
  b.send({ t: 'frage', p: a.who.id });
  await a.next('liste');
  a.send({ t: 'zeige', an: true, o: outfit, n: [await kurz(b)] });
  b.send({ t: 'zeige', an: true, o: '', n: [await kurz(a)] });
  await b.next('an');
  await new Promise((done) => setTimeout(done, 45_000)); // So lange still, legt sich der Raum schlafen und baut sich danach neu auf.
  a.send({ t: 'emote', e: 'wave' });
  assert.deepEqual(await b.next('emote'), { t: 'emote', p: await kurz(a), e: 'wave' });
  a.send({ t: 'freunde', an: true, ort: 'einzel', v: '1.21.11' });
  assert.equal((await b.next('stand')).ort, 'einzel');
});

test('Status verrät nichts über Spieler', async () => {
  const status = await (await fetch(new URL('/status', url))).json();
  assert.deepEqual(Object.keys(status), ['laeuft', 'mojang', 'fehler']);
});
