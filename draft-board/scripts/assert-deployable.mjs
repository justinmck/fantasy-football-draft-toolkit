// A build that points the deployed frontend at the developer's own machine is
// not a build error - vite is perfectly happy, the bundle is valid, and the
// site loads. It fails only in other people's browsers, which is the worst
// place to find out.
//
// This caught exactly that: `.env.local` is read in every mode, so a dev value
// set once in 2025 rode into production and told every visitor's browser to
// call http://localhost:8000. Chrome asked each of them for local-network
// access; the developer, whose dev server was running, saw a working site.
//
// Cheap enough to run on every build.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIST = new URL("../dist/assets/", import.meta.url).pathname;

// Anything that only resolves on the machine that built the bundle.
const FORBIDDEN = [/localhost:\d+/, /127\.0\.0\.1:\d+/, /\b0\.0\.0\.0:\d+/];

const offenders = [];
for (const name of readdirSync(DIST)) {
  if (!name.endsWith(".js") && !name.endsWith(".css")) continue;
  const body = readFileSync(join(DIST, name), "utf8");
  for (const pattern of FORBIDDEN) {
    const hit = body.match(pattern);
    if (hit) offenders.push(`${name}: ${hit[0]}`);
  }
}

if (offenders.length) {
  console.error("\nBuild is not deployable - a local address is baked into it:\n");
  for (const line of offenders) console.error(`  ${line}`);
  console.error(`
VITE_API_URL is read at build time. Check draft-board/.env.production, and
check that no dev value is sitting in .env.local - Vite loads that file in
production builds too. The dev value belongs in .env.development.local.
`);
  process.exit(1);
}
console.log("bundle check: no local addresses");
