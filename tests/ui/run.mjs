// Entry point: runs the full live-browser verification suite.
// Usage: node tests/ui/run.mjs
import { summary } from './harness.mjs';
import { runPr1Pr2 } from './pr1_pr2.mjs';
import { runPr3 } from './pr3.mjs';
import { runPr4 } from './pr4.mjs';

const errs = [];

console.log('\n########## PR1 + PR2 ##########');
try { errs.push(...(await runPr1Pr2())); } catch (e) { console.error('PR1/PR2 crashed:', e.message); }

console.log('\n########## PR3 ##########');
try { errs.push(...(await runPr3())); } catch (e) { console.error('PR3 crashed:', e.message); }

console.log('\n########## PR4 ##########');
try { errs.push(...(await runPr4())); } catch (e) { console.error('PR4 crashed:', e.message); }

const failures = summary();
process.exit(failures ? 1 : 0);
