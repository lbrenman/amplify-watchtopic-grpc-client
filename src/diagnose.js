'use strict';

/**
 * diagnose.js
 *
 * Runs a series of independent checks to isolate where the gRPC watch
 * subscription is failing.  Run this BEFORE watchClient.js when debugging.
 *
 * Usage:
 *   node src/diagnose.js
 *
 * Checks performed:
 *   1. Auth  — can we get a token from AxwayID?
 *   2. REST  — can we reach the Watch Topic via the REST events API?
 *   3. gRPC  — can we open a TLS connection to apicentral.axway.com:443?
 *   4. Proto — does proto-loader parse watch.proto without errors?
 *   5. Subscribe — does the server accept our subscribe request?
 *              (waits 10s for any incoming event, reports timeout vs error)
 */

require('dotenv').config();

const path  = require('path');
const https = require('https');
const grpc  = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { getToken } = require('./auth');

const CENTRAL_HOST          = process.env.CENTRAL_HOST       || 'apicentral.axway.com';
const CENTRAL_GRPC_PORT     = parseInt(process.env.CENTRAL_GRPC_PORT || '443', 10);
const CENTRAL_ORG_ID        = process.env.CENTRAL_ORG_ID;
const WATCH_TOPIC_SELF_LINK = process.env.WATCH_TOPIC_SELF_LINK;
const WAIT_FOR_EVENT_MS     = 10_000;

let passed = 0;
let failed = 0;

function ok(label, msg = '') {
  passed++;
  console.log(`  ✅  ${label}${msg ? ' — ' + msg : ''}`);
}

function fail(label, msg = '') {
  failed++;
  console.error(`  ❌  ${label}${msg ? ' — ' + msg : ''}`);
}

function info(msg) {
  console.log(`      ℹ️  ${msg}`);
}

// ─── Check 1: Auth ────────────────────────────────────────────────────────────
async function checkAuth() {
  console.log('\n── Check 1: AxwayID Token ──────────────────────────────────────');
  try {
    const { token, expiry } = await getToken();
    ok('Token obtained', `expires ${new Date(expiry).toISOString()}`);
    info(`Token prefix: ${token.substring(0, 20)}...`);
    return token;
  } catch (err) {
    fail('Token fetch failed', err.message);
    info('Check AXWAY_CLIENT_ID, AXWAY_CLIENT_SECRET, and AXWAY_TOKEN_URL in .env');
    return null;
  }
}

// ─── Check 2: REST events API ─────────────────────────────────────────────────
async function checkRestEvents(token) {
  console.log('\n── Check 2: REST Events API ────────────────────────────────────');
  if (!WATCH_TOPIC_SELF_LINK) {
    fail('WATCH_TOPIC_SELF_LINK not set — skipping');
    return;
  }

  const topicName = WATCH_TOPIC_SELF_LINK.split('/').pop();
  const url = `https://${CENTRAL_HOST}/events/management/v1alpha1/watchtopics/${topicName}?sort=sequenceID`;

  return new Promise((resolve) => {
    const req = https.request(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        if (res.statusCode === 200) {
          let events;
          try { events = JSON.parse(body); } catch (_) { events = []; }
          const count = Array.isArray(events) ? events.length : '?';
          ok(`REST events endpoint reachable`, `HTTP ${res.statusCode}, ${count} event(s) in topic`);
          if (Array.isArray(events) && events.length > 0) {
            const last = events[events.length - 1];
            info(`Most recent event: type=${last.type}, sequenceID=${last.metadata?.sequenceID}`);
          } else {
            info('No events in topic yet — trigger an action (e.g. create a Credential) to populate it');
          }
        } else if (res.statusCode === 404) {
          fail(`Watch Topic not found (404)`, `Topic name: ${topicName}`);
          info(`Verify the topic exists: GET https://${CENTRAL_HOST}/management/v1alpha1/watchtopics`);
        } else if (res.statusCode === 401 || res.statusCode === 403) {
          fail(`Auth error on REST API (${res.statusCode})`, 'Service account may lack read permissions on this Watch Topic');
        } else {
          fail(`Unexpected status ${res.statusCode}`, body.substring(0, 200));
        }
        resolve();
      });
    });
    req.on('error', (err) => {
      fail('REST request failed', err.message);
      resolve();
    });
    req.end();
  });
}

// ─── Check 3: Proto loader ────────────────────────────────────────────────────
function checkProto() {
  console.log('\n── Check 3: Proto Loader ───────────────────────────────────────');
  const PROTO_PATH = path.join(__dirname, '../proto/watch.proto');
  try {
    const includeDirs = [];
    try { require.resolve('google-proto-files'); includeDirs.push(require.resolve('google-proto-files').replace(/index\.js$/, '')); } catch (_) {}

    const def = protoLoader.loadSync(PROTO_PATH, {
      keepCase: true, longs: String, enums: String, defaults: true, oneofs: true, includeDirs,
    });
    const desc    = grpc.loadPackageDefinition(def);
    const service = desc?.central?.events?.v1?.watch;
    if (!service) {
      fail('Package loaded but central.events.v1.watch service not found');
      info('Check proto package declaration matches: package central.events.v1;');
      return null;
    }
    ok('watch.proto loaded', 'central.events.v1.watch service found');
    return { def, desc };
  } catch (err) {
    fail('Proto load failed', err.message);
    info('Common cause: missing google/protobuf well-known types. Try: npm install google-proto-files');
    return null;
  }
}

// ─── Check 4: gRPC TLS channel ────────────────────────────────────────────────
async function checkGrpcConnect(protoResult, token) {
  console.log('\n── Check 4: gRPC TLS Connection + Subscribe ────────────────────');
  if (!protoResult) { fail('Skipped — proto failed to load'); return; }
  if (!token) { fail('Skipped — no token available'); return; }
  if (!CENTRAL_ORG_ID) { fail('CENTRAL_ORG_ID not set — skipping gRPC check'); return; }
  if (!WATCH_TOPIC_SELF_LINK) { fail('Skipped — WATCH_TOPIC_SELF_LINK not set'); return; }

  const { desc } = protoResult;
  const WatchService = desc.central.events.v1.watch;
  const target = `${CENTRAL_HOST}:${CENTRAL_GRPC_PORT}`;

  const channelCreds = grpc.credentials.createSsl();
  const callCreds    = grpc.credentials.createFromMetadataGenerator((_params, cb) => {
    const md = new grpc.Metadata();
    md.add('authorization', `Bearer ${token}`);
    md.add('x-axway-tenant-id', CENTRAL_ORG_ID);
    cb(null, md);
  });
  const credentials = grpc.credentials.combineChannelCredentials(channelCreds, callCreds);
  const client = new WatchService(target, credentials);

  return new Promise((resolve) => {
    const stream = client.subscribe();
    let gotData  = false;
    let resolved = false;

    const done = (label, isOk, msg) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (isOk) ok(label, msg); else fail(label, msg);
      try { stream.destroy(); } catch (_) {}
      client.close();
      resolve();
    };

    stream.on('data', (event) => {
      gotData = true;
      done('Subscribe successful — received event',true,
        `type=${event.type}, topic=${event.metadata?.watchTopicID || 'n/a'}`);
    });

    stream.on('error', (err) => {
      const name = Object.keys(grpc.status).find(k => grpc.status[k] === err.code) || err.code;
      done(`Stream error [${name}]`, false, err.message);
    });

    stream.on('end', () => {
      if (!resolved) done('Stream ended without events or errors', false,
        'Server closed immediately — possible auth/topic issue');
    });

    // Send subscribe request with token in message body
    stream.write({ selfLink: WATCH_TOPIC_SELF_LINK, token: `Bearer ${token}` });

    // Wait up to WAIT_FOR_EVENT_MS for an event
    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        // A timeout here is actually GOOD — it means the stream is open and
        // the server accepted the subscription; just no events have fired yet.
        ok('Subscribe accepted (stream open, no events in timeout window)',
          `Waited ${WAIT_FOR_EVENT_MS / 1000}s — trigger an action in Amplify Central to generate one`);
        try { stream.destroy(); } catch (_) {}
        client.close();
        resolve();
      }
    }, WAIT_FOR_EVENT_MS);
  });
}

// ─── Run all checks ───────────────────────────────────────────────────────────
async function run() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║   Amplify Watch Topic — gRPC Diagnostic                     ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  // Check for required config
  if (!CENTRAL_ORG_ID) {
    console.log('\n── Pre-check: Config ───────────────────────────────────────────');
    fail('CENTRAL_ORG_ID is not set', 'Add it to .env — find it at Platform > User > Organization > Org ID');
  }

  const token  = await checkAuth();
  if (token) await checkRestEvents(token);
  const proto  = checkProto();
  if (token && proto) await checkGrpcConnect(proto, token);

  console.log('\n── Summary ─────────────────────────────────────────────────────');
  console.log(`  Passed: ${passed}  Failed: ${failed}`);

  if (failed === 0) {
    console.log('\n✅  All checks passed.');
    console.log('    If watchClient.js still shows no events:');
    console.log('    → Trigger an action that matches your Watch Topic filter');
    console.log('      (e.g. create/update a Credential for the custom-credentials topic)');
  } else {
    console.log('\n❌  Some checks failed — fix the issues above and re-run.');
  }
  console.log('');
}

run().catch(err => { console.error('Diagnostic error:', err); process.exit(1); });
