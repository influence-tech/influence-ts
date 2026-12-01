// Balance and models: what the key can do, what the org can spend, and what each model costs.
// Run: INFLUENCE_API_KEY=ik_test_... node --experimental-strip-types examples/balance-and-models.ts
import { AuthenticationError, influence } from "@influence-tech/client";

const usd = (credits: number) => `$${(credits / 100).toFixed(2)}`;

try {
  const me = await influence.me();
  console.log(`Key "${me.key.name}" (${me.key.display}) of org ${me.org.id}`);
  console.log(`Scopes: ${me.key.scopes.join(", ")}; ${me.key.rateLimitPerMinute} requests/minute`);
  console.log(
    `Balance: ${me.balance.available} credits available (${usd(me.balance.available)}), ${me.balance.held} held, ${me.balance.debt} debt`,
  );

  const { data: models } = await influence.models.list();
  console.table(
    models.map((m) => ({
      name: m.name,
      mode: m.mode,
      output: m.outputKind,
      credits: m.credits ?? "varies",
      usd: m.credits === null ? "varies" : usd(m.credits),
      status: m.locked ? "not in plan" : m.degraded ? "degraded" : "ok",
      affordable: m.credits !== null && m.credits <= me.balance.available ? "yes" : "no",
    })),
  );
} catch (error) {
  if (error instanceof AuthenticationError) {
    console.error(`The key was refused (${error.code}). Check INFLUENCE_API_KEY.`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
