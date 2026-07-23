#!/usr/bin/env node
'use strict';
/*
 * Lo "scriptino": scarica i log da SigNoz, li clusterizza nel DB e stampa un riepilogo.
 *
 *   node scripts/fetch-cli.js --hours 6
 *   node scripts/fetch-cli.js --minutes 30 --service bs-food
 *   node scripts/fetch-cli.js --from "2026-07-22T00:00" --to "2026-07-23T00:00"
 *   node scripts/fetch-cli.js --hours 24 --exclude INFO,DEBUG,WARN
 */
const config = require('../lib/config');
const db = require('../lib/db');
const { runFetch } = require('../lib/ingest');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    args[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return args;
}

function fmt(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log('Opzioni: --minutes N | --hours N | --days N | --from ISO --to ISO');
    console.log('         --service a,b   --exclude INFO,DEBUG   --max N');
    process.exit(0);
  }

  const end = args.to ? Date.parse(args.to) : Date.now();
  let start;
  if (args.from) start = Date.parse(args.from);
  else if (args.minutes) start = end - Number(args.minutes) * 60e3;
  else if (args.days) start = end - Number(args.days) * 864e5;
  else start = end - Number(args.hours || 1) * 3600e3;

  const services = args.service ? String(args.service).split(',').map((s) => s.trim()) : config.defaultServices;
  const excludeSeverities = args.exclude
    ? String(args.exclude).split(',').map((s) => s.trim())
    : config.defaultExcludeSeverities;

  console.log(`Intervallo : ${fmt(start)} → ${fmt(end)} (UTC)`);
  console.log(`Servizi    : ${services.join(', ')}`);
  console.log(`Escludo    : ${excludeSeverities.map((s) => s || "''").join(', ')}`);
  console.log(`SigNoz     : ${config.signozBaseUrl}\n`);

  const summary = await runFetch({
    start,
    end,
    services,
    excludeSeverities,
    maxLogs: args.max ? Number(args.max) : undefined,
    onPage: (_n, total) => process.stdout.write(`\rScaricati ${total} log...`),
  });

  process.stdout.write('\r');
  console.log(`Scaricati  : ${summary.fetched} log (API ${summary.apiVersion}, ${summary.durationMs} ms)`);
  console.log(`Nuovi      : ${summary.inserted}   Duplicati: ${summary.duplicates}   Cluster toccati: ${summary.clustersTouched}`);
  if (summary.truncated) console.log(`ATTENZIONE : raggiunto il limite di ${config.maxLogsPerFetch} log, intervallo non completo.`);

  const clusters = db.clustersInRange({ start, end, limit: 15 });
  if (!clusters.length) {
    console.log('\nNessun cluster nell\'intervallo.');
    return;
  }
  console.log('\nTop cluster nell\'intervallo:');
  console.log('─'.repeat(100));
  for (const c of clusters) {
    const template = c.template.length > 78 ? c.template.slice(0, 77) + '…' : c.template;
    console.log(`${String(c.inRange).padStart(6)}  ${c.severity.padEnd(6)}  ${template}`);
  }
  console.log('─'.repeat(100));
  console.log(`${clusters.length} cluster mostrati. Interfaccia completa: npm start → http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('\nErrore:', err.message || err);
  process.exit(1);
});
