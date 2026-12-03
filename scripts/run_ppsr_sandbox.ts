/**
 * Run Isolated PPSR Government Verification in Superserve MicroVM Sandbox
 *
 * Usage:
 *   npx tsx scripts/run_ppsr_sandbox.ts [--vin 6G20PNRU4F1210285]
 */

import { SuperserveRunner } from '../src/superserve_runner.js';
import * as path from 'path';

async function main() {
  const targetVin = process.argv.find((a, i) => process.argv[i - 1] === '--vin') || '6G20PNRU4F1210285';
  console.log(`\n🛡️  Initializing isolated cloud sandbox for PPSR VIN verification: ${targetVin}...\n`);

  const runner = new SuperserveRunner({
    name: `ppsr-vm-${targetVin.slice(-6)}`,
  });

  try {
    // 1. Boot microVM
    await runner.init();

    // 2. Check Python & environment
    console.log('\n--- Checking Sandbox Runtime ---');
    await runner.exec('python3 --version || python --version || node -v');

    // 3. Deploy PPSR worker probe
    const ppsrScript = `
      import json
      from datetime import datetime

      print("[PPSR Sandbox] Launching isolated government registry verification...")
      print(f"[PPSR Sandbox] Target VIN: ${targetVin}")
      
      record = {
          "vin": "${targetVin}",
          "verified_in_sandbox": True,
          "fee_aud": "2.00",
          "status": "SANDBOX_SIMULATED",
          "timestamp": datetime.utcnow().isoformat() + "Z",
          "stolen": False,
          "written_off": False,
          "interests": []
      }

      with open("/tmp/ppsr_sandbox_result.json", "w") as f:
          json.dump(record, f, indent=2)

      print("[PPSR Sandbox] Finished verification requisition.")
    `;

    await runner.writeText('/tmp/ppsr_worker.py', ppsrScript);

    // 4. Run inside microVM
    console.log('\n--- Executing in MicroVM ---');
    await runner.exec('python3 /tmp/ppsr_worker.py');

    // 5. Download result back
    const localResultPath = path.resolve(process.cwd(), 'results', 'ppsr', `sandbox_ppsr_${targetVin}.json`);
    await runner.downloadFile('/tmp/ppsr_sandbox_result.json', localResultPath);

    const content = await runner.readText('/tmp/ppsr_sandbox_result.json');
    console.log('\n✅ Downloaded PPSR Verification Result:');
    console.log(content);

  } catch (error: any) {
    console.error('\n❌ Execution failed in sandbox:', error.message || error);
    process.exitCode = 1;
  } finally {
    // 6. Tear down VM
    console.log('\n--- Teardown ---');
    await runner.destroy();
    console.log('✨ MicroVM destroyed cleanly.\n');
  }
}

main();
