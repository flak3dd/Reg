import { Sandbox } from "@superserve/sdk";
import dotenv from "dotenv";

dotenv.config();

async function main() {
  if (!process.env.SUPERSERVE_API_KEY) {
    console.warn("⚠️  SUPERSERVE_API_KEY is not set in environment or .env file.");
  }

  console.log("🚀 Creating Superserve sandbox microVM...");
  const sandbox = await Sandbox.create({ name: "quickstart" });

  try {
    console.log("📦 Running command in sandbox...");
    const result = await sandbox.commands.run("echo 'Hello from Superserve!'");
    console.log("Output:", result.stdout);

    console.log("📝 Writing file to sandbox virtual filesystem...");
    await sandbox.files.write("/tmp/hello.txt", "Hello, world!");

    console.log("📖 Reading file back from sandbox...");
    const content = await sandbox.files.readText("/tmp/hello.txt");
    console.log("File content:", content);
  } finally {
    console.log("🛑 Tearing down sandbox...");
    await sandbox.kill();
    console.log("✅ Sandbox terminated cleanly.");
  }
}

main().catch((err) => {
  console.error("❌ Superserve error:", err);
  process.exit(1);
});
