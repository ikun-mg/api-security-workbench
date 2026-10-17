import assert from 'node:assert/strict';

assert.equal(process.env.ROUND39_LOCAL_REGRESSION, '1');
assert.equal(process.env.ROUND39_AUTHORITY_OUTAGE_EXTENSION, '1');
await import('./verify-round38-dual-api-pause-propagation.mjs');
