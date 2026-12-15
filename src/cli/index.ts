import { parseArgs } from "node:util";
import { z } from "zod";
import { db } from "@/lib/db";
import { validateNewPassword } from "@/lib/passwords";
import { runHubspotSync } from "@/lib/hubspot-sync";
import { personalizeTick } from "@/lib/personalization";
import { pollAllMailboxes } from "@/lib/replies";
import { runSendTick } from "@/lib/sending";
import { createMember } from "@/lib/team";
import { runWarmupTick, startRequestedWarmups } from "@/lib/warmup";

const USAGE = "usage: create-member --email <email> --name <name> [--password-stdin]\n       send-tick\n       reply-poll\n       warmup-tick [--any-time]\n       warmup-start\n       personalize-tick\n       hubspot-sync";

function promptHidden(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error("no terminal for the password prompt; use --password-stdin"));
    process.stdout.write(label);
    let value = "";
    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readPasswordFromStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input.split(/\r?\n/)[0];
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" }, "password-stdin": { type: "boolean" }, "any-time": { type: "boolean" } },
  });
  if (positionals[0] === "send-tick") {
    // The worker runs this every minute; on demand it helps operations and tests.
    for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) {
      if (!process.env[name]) {
        console.error(`${name} is not set`);
        return 1;
      }
    }
    console.log(JSON.stringify(await runSendTick()));
    return 0;
  }
  if (positionals[0] === "reply-poll") {
    if (!process.env.ENCRYPTION_KEYS) {
      console.error("ENCRYPTION_KEYS is not set");
      return 1;
    }
    console.log(JSON.stringify(await pollAllMailboxes()));
    return 0;
  }
  if (positionals[0] === "warmup-tick") {
    // --any-time ignores the sending hours, spacing and arrival delay (tests, manual runs); quotas still apply.
    if (!process.env.ENCRYPTION_KEYS) {
      console.error("ENCRYPTION_KEYS is not set");
      return 1;
    }
    console.log(JSON.stringify(await runWarmupTick({ anyTime: values["any-time"] === true })));
    return 0;
  }
  if (positionals[0] === "warmup-start") {
    if (!process.env.ENCRYPTION_KEYS) {
      console.error("ENCRYPTION_KEYS is not set");
      return 1;
    }
    console.log(JSON.stringify(await startRequestedWarmups()));
    return 0;
  }
  if (positionals[0] === "hubspot-sync") {
    console.log(JSON.stringify(await runHubspotSync()));
    return 0;
  }
  if (positionals[0] === "personalize-tick") {
    console.log(JSON.stringify(await personalizeTick()));
    return 0;
  }
  if (positionals[0] !== "create-member") {
    console.error(USAGE);
    return 1;
  }
  const email = z.email().max(254).safeParse(values.email?.trim());
  const name = z.string().trim().min(1).max(100).safeParse(values.name);
  if (!email.success || !name.success) {
    console.error(`invalid ${email.success ? "name" : "email"}\n${USAGE}`);
    return 1;
  }

  let password: string;
  if (values["password-stdin"]) {
    password = await readPasswordFromStdin();
  } else {
    password = await promptHidden("Password: ");
    if ((await promptHidden("Repeat password: ")) !== password) {
      console.error("passwords do not match");
      return 1;
    }
  }
  const passwordError = await validateNewPassword(password);
  if (passwordError) {
    console.error(passwordError.replaceAll("_", " "));
    return 1;
  }

  const result = await createMember(email.data, name.data, password);
  if (!result.ok) {
    console.error("a member with this email already exists");
    return 2;
  }
  console.log(`member created: ${email.data.toLowerCase()}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  // Drizzle query errors embed the query parameters (password hashes); print only the database's own message.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error(cause instanceof Error ? cause.message : "unexpected error");
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
