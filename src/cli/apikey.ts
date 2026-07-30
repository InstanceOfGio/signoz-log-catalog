/**
 * Mint, list and revoke API keys for the catalog's own API.
 *
 *   npm run key -- create "ci-pipeline"     # prints the key once
 *   npm run key -- list
 *   npm run key -- revoke 3                 # by id, display prefix, or the key itself
 *
 * Lives in src/ (not scripts/) so it is compiled into the image and can be run against
 * the container's volume:  docker compose exec log-catalog node dist/cli/apikey.js list
 *
 * Keys are stored as SHA-256 digests, so `create` is the only moment the key exists in
 * readable form. Lose it and the fix is to revoke and mint another.
 */
import db from '../lib/db';
import { generateApiKey } from '../lib/auth';
import type { ApiKeyRow } from '../types';

const iso = (ts: number | null): string => (ts ? new Date(ts).toISOString().replace('T', ' ').slice(0, 19) : '—');

function usage(): never {
  console.error('Usage: key create <name> | key list | key revoke <id|prefix|key>');
  process.exit(1);
}

function create(name: string | undefined): void {
  if (!name) usage();
  const { key, prefix, hash } = generateApiKey();
  const row = db.createApiKey({ name, prefix, hash });
  console.log(`Created key #${row.id} (${row.name}):\n`);
  console.log(`  ${key}\n`);
  console.log('Store it now — only its hash is kept, it cannot be shown again.');
  console.log(`Use it as:  curl -H 'X-API-Key: ${key}' http://localhost:3199/api/meta`);
}

function list(): void {
  const rows = db.listApiKeys();
  if (!rows.length) {
    console.log('No API keys. Create one with:  npm run key -- create "my-client"');
    return;
  }
  const status = (r: ApiKeyRow) => (r.revoked_at ? `revoked ${iso(r.revoked_at)}` : 'active');
  console.log(
    ['ID', 'PREFIX'.padEnd(12), 'STATUS'.padEnd(28), 'CREATED'.padEnd(19), 'LAST USED'.padEnd(19), 'NAME'].join('  '),
  );
  for (const r of rows) {
    console.log(
      [
        String(r.id).padEnd(2),
        r.prefix.padEnd(12),
        status(r).padEnd(28),
        iso(r.created_at).padEnd(19),
        iso(r.last_used_at).padEnd(19),
        r.name,
      ].join('  '),
    );
  }
}

function revoke(ref: string | undefined): void {
  if (!ref) usage();
  const result = db.revokeApiKey(ref);
  if (result.status === 'not-found') {
    console.error(`No key matches "${ref}". Run:  npm run key -- list`);
    process.exit(1);
  }
  const verb = result.status === 'revoked' ? 'Revoked' : 'Already revoked';
  console.log(`${verb} key #${result.row.id} (${result.row.name}), prefix ${result.row.prefix}.`);
  if (result.status === 'revoked') console.log('It stops working on the next request — no restart needed.');
}

const [command, arg] = process.argv.slice(2);
switch (command) {
  case 'create':
    create(arg);
    break;
  case 'list':
    list();
    break;
  case 'revoke':
    revoke(arg);
    break;
  default:
    usage();
}
