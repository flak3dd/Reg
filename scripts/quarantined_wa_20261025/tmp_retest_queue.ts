import { setQueue, syncHitsFile, getQueue, markPlate } from '../src/plate_store.js';
// Restore plates wrongly marked no_payment by the pre-fix classification bug
for (const p of ['1BMP842', '1BMP886', '1BMP942', '1BMR086', '1BMR087', '1BMR095']) {
  markPlate(p, 'queued', 'restored after silent-search-failure classification fix');
}
// Full retest queue: 1BMP799 first, then the rest of the original queue
const q = setQueue(['1BMP799', '1BMP842', '1BMP886', '1BMP942', '1BMR086', '1BMR087', '1BMR095'], { source: 'retest' });
syncHitsFile(q);
console.log('queue:', getQueue().join(','));
