import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, shape } from '../scripts/capture';

test('capture retains schema without values, dynamic keys or signed links', () => {
  const secret = 'private123';
  const url =
    'https://webapi.115.com/files/' + secret + '?cid=123&token=' + secret;
  const row = describe(
    'POST',
    url,
    'files_new_name[123456789]=' + secret + '&fid[0]=123',
  );
  assert.equal(row?.path, '/files/*');
  assert.deepEqual(row?.body, {
    'files_new_name[]': 'string',
    'fid[]': 'string',
  });
  const response = shape({
    state: false,
    data: [{ [secret]: url, n: secret, u: url, fid: 123456789 }],
  });
  assert.deepEqual(response, {
    state: 'boolean',
    data: [{ '*': 'string', n: 'string', u: 'string', fid: 'number' }],
  });
  assert.doesNotMatch(
    JSON.stringify([
      row,
      response,
      describe('POST', url, JSON.stringify({ token: secret })),
    ]),
    /private123|token|123456789/,
  );
  assert.equal(describe('GET', 'https://115.com.example.org/files'), undefined);
});
