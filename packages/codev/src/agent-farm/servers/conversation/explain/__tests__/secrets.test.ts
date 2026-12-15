/**
 * Spec 2289 plan phase 2: which commands are never sent (R5.2): the box's ten shapes and Tower's three,
 * each with what it catches and what it lets by. Values are joined at run time, as the box's own test
 * does, so no line here looks like a credential to a secret scanner.
 */

import { describe, expect, it } from 'vitest';
import { CREDENTIAL_SHAPES, EXPLAIN_COMMAND_MAX_BYTES } from '@cluesmith/codev-types';
import { EXPLAIN_SECRET_SHAPES, looksSecret } from '../secrets.js';

const join = (...parts: string[]) => parts.join('');

/** 8 characters with no digit: the table's own "Assigned secret" asks for one, Tower's three do not. */
const VALUE = join('hunter', 'xx');
const SHORT = join('hunter', 'x');

function run(n: number, alphabet = 'aB3dE5gH7jK9mN1pQ2'): string {
  return alphabet.repeat(Math.ceil(n / alphabet.length)).slice(0, n);
}

/** One command for each of the ten. */
const TEN: Record<string, string> = {
  'OpenAI / Anthropic-style key': `client ${join('s', 'k-', run(24))}`,
  'GitHub token': `gh auth ${join('gh', 'p_', run(36))}`,
  'GitLab token': `glab ${join('gl', 'pat-', run(20))}`,
  'AWS access key id': `aws configure set id ${join('AK', 'IA', 'ABCDEFGH23456789')}`,
  'Google API key': `curl "https://maps.example/?key=${join('AI', 'za', run(35))}"`,
  'Slack token': `slack ${join('xo', 'xb-', run(12))}`,
  'Private key': join('echo "-----BEGIN ', 'RSA PRIVATE', ' KEY-----"'),
  'JSON Web Token': `verify ${join('ey', 'J', run(12), '.', run(12), '.', run(8))}`,
  'Bearer header': `curl -H "Authorization: Bearer ${run(24)}" https://api.example`,
  'Assigned secret': join('password', '=hunter22 run'),
};

const CAUGHT: Array<[string, string]> = [
  ['Assigned credential', `OPENAI_API_KEY=${VALUE} node app.js`],
  ['Assigned credential', `export PGPASSWORD='${VALUE}'`],
  ['Assigned credential', `set DB_PASSPHRASE = "${VALUE}"`],
  ['Assigned credential', `tool --auth-token=${VALUE}`],
  ['Assigned credential', `AWS_SECRET_ACCESS_KEY=${VALUE} aws s3 ls`],
  ['Assigned credential', `signing_private-key=${VALUE}`],
  ['Assigned credential', 'MY_PASSWORD="two words, still a password"'],
  ['Assigned credential', `MY_TOKEN=${join('abc', '$VAR', 'xyz')}`],
  ['Assigned credential', `curl -d '{"user":"me","userPassword": "${VALUE}"}' https://api.example`],
  ['Assigned credential', `curl -d "{\\"client_secret\\":\\"${VALUE}\\"}" https://api.example`],
  ['Assigned credential', `curl -H "X-Api-Key: ${run(16)}" https://api.example`],
  ['Assigned credential', `curl -H X-Auth-Token:${run(8)} https://api.example`],
  ['Assigned credential', `printf 'db_password: "${run(8)}"' > app.yml`],
  ['Credential option', `mysql --password ${VALUE} db`],
  ['Credential option', `tool -token "${VALUE}"`],
  ['Credential option', `tool --api-key\t'${VALUE}'`],
  ['Credential option', `tool --access-key \\\n  ${VALUE}`],
  ['Credential in a URL', `psql postgres://me:${SHORT}@db.example/app`],
  ['Credential in a URL', `redis-cli -u redis://:${SHORT}@cache.example`],
];

const LET_BY: string[] = [
  // A reference, a path or a placeholder is not a literal value.
  'curl -H "X-Key: $API_KEY" https://api.example',
  'API_KEY=$(cat ~/.keys/api) run',
  'API_KEY="$OTHER_API_KEY" run',
  'API_KEY=`cat key.txt` run',
  'API_TOKEN=/run/secrets/api run',
  'API_TOKEN=~/keys/token run',
  'API_TOKEN=./keys/token run',
  'API_TOKEN=<your-token> run',
  'tool --token "$TOKEN_FROM_CI"',
  'tool --token $TOKEN_FROM_CI',
  'tool --password-file /run/secrets/password',
  'tool --token --verbose-output',
  `curl -d '{"token":"'$TOKEN_FROM_CI'"}' https://api.example`,
  `curl -d "{\\"token\\":\\"$TOKEN_FROM_CI\\"}" https://api.example`,
  'git clone https://me:$GITHUB_TOKEN@github.example/me/repo.git',
  // A name that only holds a secret name's word.
  'MAX_TOKENS=12345678 run',
  'TOKENIZER=sentencepiece run',
  'tool --max-tokens 12345678',
  // The value is short of 8 characters.
  `MY_PASSWORD=${SHORT} run`,
  `MY_PASSWORD="${SHORT}" run`,
  `tool --password ${SHORT}`,
  `curl -H "X-Api-Key: ${run(7)}" https://api.example`,
  // After a colon, a reference, or prose: its next word has no digit.
  'curl -H "X-Api-Key: $API_KEY_2" https://api.example',
  'git commit -m "auth token: rotation of the 2025 keys"',
  'git commit -m "fix(token): refresh 30 seconds early"',
  // The next line is another command, not the option's value.
  'gh auth login --with-token\nkubectl get pods',
  // No password in the URL.
  'curl http://localhost:8080/users/me@example.com',
  'git clone ssh://git@github.example:2222/me/repo.git',
  // Only talk of one.
  'grep -rn "password" src | head',
  'rm -rf node_modules && npm ci',
];

describe('looksSecret (R5.2)', () => {
  it('has the box\'s ten shapes, then Tower\'s three', () => {
    expect(EXPLAIN_SECRET_SHAPES.slice(0, CREDENTIAL_SHAPES.length)).toEqual(CREDENTIAL_SHAPES);
    expect(EXPLAIN_SECRET_SHAPES.slice(CREDENTIAL_SHAPES.length).map(({ name }) => name))
      .toEqual(['Assigned credential', 'Credential option', 'Credential in a URL']);
    expect(Object.keys(TEN)).toEqual(CREDENTIAL_SHAPES.map(({ name }) => name));
  });

  for (const [shape, command] of [...Object.entries(TEN), ...CAUGHT]) {
    it(`${shape}: ${JSON.stringify(command.slice(0, 40))}…`, () => {
      expect(looksSecret(command)).toBe(shape);
    });
  }

  for (const command of LET_BY) {
    it(`lets by ${JSON.stringify(command)}`, () => {
      expect(looksSecret(command)).toBeNull();
    });
  }

  it('is quick on commands made to be slow', () => {
    const fill = (text: string) => text.repeat(Math.ceil(EXPLAIN_COMMAND_MAX_BYTES / text.length)).slice(0, EXPLAIN_COMMAND_MAX_BYTES);
    const slow = [
      'token=', 'token ', 'token    ', 'token', '--token ', '--token \\\n', 'token="', 'token="aaa', 'token=====', '"token":', 'token:', 'token:a', 'token: aaaaaaaa ',
      '-----BEGIN ', '://', '://a:', '://a:b', 'eyJaaaaaaaaaaa.', 'bearer ', 'sk-', 'a', '-', '=', ' ',
    ].map(fill);
    slow.push(`--token${' '.repeat(EXPLAIN_COMMAND_MAX_BYTES - 7)}`, `-${fill('token').slice(1)}`, `token${'\\\n'.repeat(8_000)}`);
    for (const command of slow) {
      for (const { name, pattern } of EXPLAIN_SECRET_SHAPES) {
        const from = performance.now();
        pattern.test(command);
        expect(performance.now() - from, `${name} on ${JSON.stringify(command.slice(0, 20))}`).toBeLessThan(1_000);
      }
    }
  });
});
