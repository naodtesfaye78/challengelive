'use strict';

/**
 * catalog.js - the FIXED starter menu of DARE ME dares.
 *
 * Twitch rule: Bits products ("SKUs") are created in the Twitch Developer Console and are
 * chosen by the extension, so viewers can never type their own text and pay for it.
 * Every dare is for the streamer ALONE. Each `sku` must be created in the Twitch console
 * (Monetization tab) with the same Bits amount.
 *
 * durationSec = how long the countdown runs once the streamer accepts (their time to perform it).
 */

const CATALOG = [
  { id: 'dance-30', sku: 'dm_dance_30', bits: 100, title: 'Dance Break', durationSec: 60, difficulty: 'Easy', objective: 'Dance for 30 seconds without stopping.', rules: ['Face the camera.', 'No standing still.'], safety: 'Clear the floor space first.' },
  { id: 'sing-song', sku: 'dm_sing_song', bits: 100, title: 'Sing a Song', durationSec: 240, difficulty: 'Easy', objective: 'Sing a song of your own choice with full energy.', rules: ['You pick the song.', 'Sing at least one verse and chorus.'], safety: 'Keep the volume friendly to people nearby.' },
  { id: 'accent-120', sku: 'dm_accent_120', bits: 100, title: 'Funny Accent', durationSec: 180, difficulty: 'Medium', objective: 'Speak in a funny accent for two minutes.', rules: ['Keep talking the whole time.', 'Chat can call out slips.'], safety: 'Keep it friendly, not mocking real groups of people.' },
  { id: 'pushups-10', sku: 'dm_pushups_10', bits: 50, title: '10 Push-ups', durationSec: 120, difficulty: 'Medium', objective: 'Do 10 push-ups.', rules: ['Count out loud.', 'Chest gets within a fist of the floor.'], safety: 'Stop if you feel pain. Skip it if you have a wrist or back injury.' },
  { id: 'one-hand-game', sku: 'dm_onehand_game', bits: 200, title: 'One-Hand Game', durationSec: 1800, difficulty: 'Hard', objective: 'Play the next game with one hand.', rules: ['One hand on the controls for the whole game.', 'Show your hands on camera at the start.'], safety: 'Take a break if your hand gets tired.' },
  { id: 'embarrassing-story', sku: 'dm_story', bits: 150, title: 'Embarrassing Story', durationSec: 300, difficulty: 'Medium', objective: 'Tell chat an embarrassing story about yourself.', rules: ['Your own story only.', 'Keep it friendly. Do not share private details about other people.'], safety: 'Share only what you are comfortable sharing.' },
];

const SKU_PATTERN = /^[a-z0-9_]{3,40}$/;

function findById(id) {
  return CATALOG.find((d) => d.id === id) || null;
}
function findBySku(sku) {
  return CATALOG.find((d) => d.sku === sku) || null;
}

function publicView(d) {
  return { id: d.id, title: d.title, difficulty: d.difficulty, durationSec: d.durationSec, objective: d.objective, rules: d.rules, safety: d.safety, bits: d.bits, sku: d.sku };
}

function validateCatalog() {
  const problems = [];
  const skus = new Set();
  const ids = new Set();
  for (const d of CATALOG) {
    if (!SKU_PATTERN.test(d.sku)) problems.push(d.id + ': bad sku');
    if (skus.has(d.sku)) problems.push(d.id + ': duplicate sku');
    if (ids.has(d.id)) problems.push(d.id + ': duplicate id');
    skus.add(d.sku);
    ids.add(d.id);
    if (!Number.isInteger(d.bits) || d.bits < 1 || d.bits > 10000) problems.push(d.id + ': bits must be 1-10000');
    if (!Number.isInteger(d.durationSec) || d.durationSec < 10 || d.durationSec > 7200) problems.push(d.id + ': bad duration');
    if (!d.objective || d.objective.length < 10) problems.push(d.id + ': objective too short');
  }
  return problems;
}

module.exports = { CATALOG, findById, findBySku, publicView, validateCatalog };
