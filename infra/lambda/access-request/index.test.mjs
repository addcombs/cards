// Tests for the access-request trigger, with fake Cognito and SES clients. Run: npm test (in infra\)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from './index.mjs';

const env = { SITE_NAME: 'Cards', SITE_URL: 'https://cards.example/', MAIL_FROM: 'no-reply@cards.example', ADMIN_EMAILS: 'Boss@Example.com, other@example.com' };

function fakes({ admins = [], groupMissing = false, failSendTo = null, groupExists = true } = {}) {
  const calls = [];
  const cognito = {
    async send(command) {
      const name = command.constructor.name;
      calls.push({ name, input: command.input });
      if (name === 'ListUsersInGroupCommand') {
        if (groupMissing) throw Object.assign(new Error('no group'), { name: 'ResourceNotFoundException' });
        return { Users: admins.map((email) => ({ Enabled: true, Attributes: [{ Name: 'email', Value: email }] })) };
      }
      if (name === 'CreateGroupCommand' && groupExists) throw Object.assign(new Error('exists'), { name: 'GroupExistsException' });
      return {};
    },
  };
  const ses = {
    async send(command) {
      calls.push({ name: command.constructor.name, input: command.input });
      if (command.input.Destination.ToAddresses[0] === failSendTo) throw new Error('not verified');
      return {};
    },
  };
  return { calls, cognito, ses };
}

const event = (email, triggerSource = 'PostConfirmation_ConfirmSignUp') => ({
  triggerSource, userPoolId: 'pool', userName: 'user-1', request: { userAttributes: { email, given_name: 'Jane' } }, response: {},
});

test('makes a listed email an admin without emailing anyone', async () => {
  const { calls, cognito, ses } = fakes({ admins: ['admin@example.com'] });
  const input = event('boss@example.com');
  assert.equal(await createHandler({ cognito, ses, env })(input), input);
  assert.deepEqual(calls.map((c) => c.name), ['CreateGroupCommand', 'AdminAddUserToGroupCommand']);
  assert.deepEqual(calls[1].input, { UserPoolId: 'pool', Username: 'user-1', GroupName: 'admins' });
});

test('emails each admin a link to the access page for anyone else', async () => {
  const { calls, cognito, ses } = fakes({ admins: ['a@example.com', 'b@example.com'], failSendTo: 'a@example.com' });
  await createHandler({ cognito, ses, env })(event('jane@example.com'));
  const mails = calls.filter((c) => c.name === 'SendEmailCommand').map((c) => c.input);
  assert.deepEqual(mails.map((m) => m.Destination.ToAddresses[0]), ['a@example.com', 'b@example.com']);
  assert.equal(mails[0].FromEmailAddress, 'Cards <no-reply@cards.example>');
  assert.equal(mails[0].Content.Simple.Subject.Data, 'jane@example.com wants access to Cards');
  assert.match(mails[0].Content.Simple.Body.Text.Data, /Jane \(jane@example\.com\)/);
  assert.match(mails[0].Content.Simple.Body.Text.Data, /https:\/\/cards\.example\/\?access/);
  assert.equal(calls.some((c) => c.name === 'AdminAddUserToGroupCommand'), false);
});

test('never fails the sign-up, and ignores other triggers', async () => {
  const { calls, cognito, ses } = fakes({ groupMissing: true });
  const handler = createHandler({ cognito, ses, env });
  const input = event('jane@example.com');
  assert.equal(await handler(input), input);
  assert.equal(calls.some((c) => c.name === 'SendEmailCommand'), false);

  const broken = { send: async () => { throw new Error('down'); } };
  assert.equal(await createHandler({ cognito: broken, ses, env })(input), input);

  const forgot = fakes();
  await createHandler({ cognito: forgot.cognito, ses: forgot.ses, env })(event('jane@example.com', 'PostConfirmation_ConfirmForgotPassword'));
  assert.equal(forgot.calls.length, 0);
});
