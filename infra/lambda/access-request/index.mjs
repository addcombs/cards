// Cognito post-confirmation trigger for a restricted site (project.json "access"): runs once each new
// account is confirmed, including those the pre-sign-up trigger confirms itself.
//  - An email listed in access.admins becomes an admin straight away (the site's first admin needs
//    no one to approve them).
//  - Anyone else is a request for access: each admin is emailed a link to the site's access page.
// It never fails the sign-up: a problem is logged, and the request still shows on the access page.
// Settings (environment): SITE_NAME, SITE_URL, MAIL_FROM, ADMIN_EMAILS (comma-separated).
// The AWS SDK comes with Lambda's Node.js runtime.
import {
  AdminAddUserToGroupCommand, CognitoIdentityProviderClient, CreateGroupCommand, ListUsersInGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

export const ADMINS_GROUP = 'admins';

export function createHandler({ cognito = new CognitoIdentityProviderClient(), ses = new SESv2Client(), env = process.env } = {}) {
  const bootstrapAdmins = (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

  async function makeAdmin(userPoolId, username) {
    try {
      await cognito.send(new CreateGroupCommand({ UserPoolId: userPoolId, GroupName: ADMINS_GROUP, Description: 'Approve access requests and manage admins' }));
    } catch (error) {
      if (error.name !== 'GroupExistsException') throw error;
    }
    await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: userPoolId, Username: username, GroupName: ADMINS_GROUP }));
  }

  async function adminEmails(userPoolId) {
    const emails = [];
    try {
      let NextToken;
      do {
        const page = await cognito.send(new ListUsersInGroupCommand({ UserPoolId: userPoolId, GroupName: ADMINS_GROUP, NextToken }));
        for (const user of page.Users ?? []) {
          const email = user.Attributes?.find((a) => a.Name === 'email')?.Value;
          if (email && user.Enabled !== false) emails.push(email);
        }
        NextToken = page.NextToken;
      } while (NextToken);
    } catch (error) {
      if (error.name !== 'ResourceNotFoundException') throw error; // no admins group yet
    }
    return emails;
  }

  return async (event) => {
    if (event.triggerSource !== 'PostConfirmation_ConfirmSignUp') return event;
    const attributes = event.request.userAttributes ?? {};
    const email = attributes.email ?? '';
    try {
      if (bootstrapAdmins.includes(email.toLowerCase())) {
        await makeAdmin(event.userPoolId, event.userName);
        console.log(`${email} is listed in access.admins and is now an admin`);
        return event;
      }
      const admins = await adminEmails(event.userPoolId);
      if (!admins.length) {
        console.warn(`access request from ${email}, but the site has no admins to email`);
        return event;
      }
      const name = attributes.given_name?.trim();
      const who = name ? `${name} (${email})` : email;
      const review = `${env.SITE_URL}?access`;
      const results = await Promise.allSettled(admins.map((to) => ses.send(new SendEmailCommand({
        FromEmailAddress: `${env.SITE_NAME} <${env.MAIL_FROM}>`,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: `${email} wants access to ${env.SITE_NAME}` },
            Body: {
              Text: {
                Data: `${who} has created an account on ${env.SITE_NAME} and is waiting for access.\n\n`
                  + `Approve or reject the request:\n${review}\n\n`
                  + `You're getting this because you're an admin of ${env.SITE_NAME}.`,
              },
            },
          },
        },
      }))));
      results.forEach((result, i) => {
        if (result.status === 'rejected') console.error(`could not email ${admins[i]} about ${email}`, result.reason);
      });
    } catch (error) {
      console.error(`could not handle the access request from ${email}`, error);
    }
    return event;
  };
}

export const handler = createHandler();
