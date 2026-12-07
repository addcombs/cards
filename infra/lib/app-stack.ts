// The app's AWS resources, from project.json: Cognito sign-in, the UI bucket, the API on Lambda,
// one CloudFront distribution for both (the UI at /, the API at /api/* and the other API paths),
// its Route 53 records, and the role GitHub Actions deploys with. scripts\provision.ps1 deploys it.
//
// Optional, in project.json:
//   "accounts": false     a public site: no Cognito sign-in, no database login and no account API
//                         settings (remove the sign-in and account code
//                         from such a site)
//   "fileBuckets": { "photos": "images/photos" }
//                         a private bucket per entry, <app>-<name>-<account>, served by the site's
//                         distribution at /<path>/*. Its files are uploaded apart from the UI, whose
//                         bucket each UI deploy empties of anything not in the build.
//   "access": { "restricted": true, "admins": ["you@example.com"] }
//                         only people an admin approves can use the site. A Lambda@Edge gate
//                         (edge\gate.js, in us-east-1 as Lambda@Edge requires) runs the sign-in and
//                         serves nothing, UI or files, to anyone outside the members and admins
//                         groups; the API refuses them too. Each new account emails the admins
//                         (lambda\access-request), who approve or reject it on the site's access
//                         page; SES sends the mail from no-reply@<host>. An email in "admins"
//                         becomes an admin when it signs up, so the first admin needs no approval.
//
// Code versions belong to CI: the `live` alias starts at $LATEST, and each deploy from main
// publishes a version (SnapStart's snapshot) and moves the alias to it. CloudFormation only touches
// the alias again if its definition here changes, so a later `cdk deploy` leaves it where CI put it.
import { Annotations, CfnOutput, CfnParameter, Duration, Fn, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Project {
  name: string;
  displayName?: string;
  aws: { profile: string; region: string };
  domain: { apex: string; host: string };
  /** Required unless accounts is false. */
  cognito?: { domainPrefix: string; autoConfirm?: boolean };
  /** false for a site with no sign-in or database; true when left out. */
  accounts?: boolean;
  /** Bucket name -> the path the distribution serves it at, without slashes at either end. */
  fileBuckets?: Record<string, string>;
  /** Only approved users may use the site; admins listed here are approved when they sign up. */
  access?: { restricted?: boolean; admins?: string[] };
  theme?: { primary?: string };
}

/** The Cognito groups of a restricted site: members may use it, admins may also approve and manage people. */
export const MEMBERS_GROUP = 'members';

export interface AppStackProps extends StackProps {
  project: Project;
  /** The API's Lambda package, built by `mvn -P lambda package`. */
  apiZip: string;
  /** The API's Java package, e.g. com.acombsdev.cards. */
  javaPackage: string;
  /** The app's schema in the shared database. */
  dbSchema: string;
  /** The shared certificate for the apex and *.apex, in us-east-1. */
  certificateArn: string;
  hostedZoneId: string;
  /** GitHub's token subject for pushes to main, repo:<owner>@<id>/<repo>@<id>:ref:refs/heads/main. */
  githubSubject: string;
}

// Paths the API answers; everything else is the UI.
const API_DOC_PATHS = ['/swagger-ui*', '/v3/api-docs*'];
const API_PATHS = ['/api/*', '/actuator/*', ...API_DOC_PATHS];

type Keep = <T extends { applyRemovalPolicy(p: RemovalPolicy): void }>(r: T) => T;

export class AppStack extends Stack {
  readonly distribution: cloudfront.Distribution | undefined;
  readonly uiOrigin: cloudfront.IOrigin | undefined;

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);
    const { project } = props;
    const app = project.name;
    const host = project.domain.host;
    const urls = ['http://localhost:4200/', `https://${host}/`];
    // Imported resources need a deletion policy, and nothing holding users or files is ever deleted.
    const keep: Keep = (r) => { r.applyRemovalPolicy(RemovalPolicy.RETAIN); return r; };
    const accounts = project.accounts !== false;
    if (accounts && !project.cognito?.domainPrefix) throw new Error('project.json needs cognito.domainPrefix, or "accounts": false.');
    const fileBuckets = Object.entries(project.fileBuckets ?? {});
    for (const [name, path] of fileBuckets) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) throw new Error(`fileBuckets name '${name}': use lower-case letters, digits and hyphens.`);
      if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(path)) throw new Error(`fileBuckets path '${path}': use folder names separated by /, with no / at either end.`);
    }

    const restricted = project.access?.restricted === true;
    if (restricted && !accounts) throw new Error('"access": { "restricted": true } needs sign-in; remove "accounts": false.');
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', { hostedZoneId: props.hostedZoneId, zoneName: project.domain.apex });

    // --- sign-in, and who may use a restricted site ---
    // A restricted site's gate receives Cognito's redirect at /auth/callback; the UI's own sign-in
    // (used locally, at http://localhost:4200/) comes back to the page.
    const signIn = accounts ? this.signIn(project, restricted ? [...urls, `https://${host}/auth/callback`] : urls, urls, keep) : undefined;
    const access = restricted && signIn ? this.access(project, signIn, zone, keep) : undefined;

    // --- buckets ---
    const uiBucket = keep(new s3.Bucket(this, 'UiBucket', { bucketName: `${app}-ui-${this.account}`, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL }));
    // CI uploads each API build here for update-function-code.
    const deployBucket = keep(new s3.Bucket(this, 'DeployBucket', { bucketName: `${app}-deploy-${this.account}`, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL }));
    const files = fileBuckets.map(([name, path]) => ({
      path,
      bucket: keep(new s3.Bucket(this, `Files-${name}`, { bucketName: `${app}-${name}-${this.account}`, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL })),
    }));

    // --- API ---
    // The database login comes from the API's .env as NoEcho parameters, so it is in no template.
        const secret = (name: string) => new CfnParameter(this, name, { type: 'String', noEcho: true }).valueAsString;
    const dbLogin: Record<string, string> = !accounts ? {} : {
      DATABASE_URL: secret('DatabaseUrl'),
      DATABASE_USERNAME: secret('DatabaseUsername'),
      DATABASE_PASSWORD: secret('DatabasePassword'),
    };
    const accountSettings: Record<string, string> = signIn ? {
      SPRING_DATASOURCE_HIKARI_MAXIMUM_POOL_SIZE: '2',
      DATABASE_SCHEMA: props.dbSchema,
      COGNITO_ISSUER: signIn.pool.userPoolProviderUrl,
      COGNITO_CLIENT_ID: signIn.client.userPoolClientId,
    } : {};
    const apiRole = keep(new iam.Role(this, 'ApiRole', {
      roleName: `${app}-api-lambda`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
    }));
    const api = keep(new lambda.Function(this, 'Api', {
      functionName: `${app}-api`,
      runtime: lambda.Runtime.JAVA_21,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: Duration.seconds(30),
      role: apiRole,
      // Wraps the adapter's SpringDelegatingLambdaContainerHandler so response headers reach function URLs.
      handler: `${props.javaPackage}.lambda.FunctionUrlHandler`,
      code: lambda.Code.fromAsset(props.apiZip),
      snapStart: lambda.SnapStartConf.ON_PUBLISHED_VERSIONS,
      environment: {
        MAIN_CLASS: `${props.javaPackage}.ApiApplication`,
        // Lambda's code folder (/var/task) is read-only with 0 bytes free, which makes the
        // disk-space health check report DOWN; /tmp is Lambda's writable scratch space.
        MANAGEMENT_HEALTH_DISKSPACE_PATH: '/tmp',
        // The UI and API now share an origin; this still covers http://localhost:4200 calling a deployed API.
        CORS_ALLOWED_ORIGINS: `https://${host}`,
        ...accountSettings,
        ...access?.apiEnvironment,
        ...dbLogin,
      },
    }));
    for (const statement of access?.apiStatements ?? []) apiRole.addToPolicy(statement);
    // CI publishes the versions SnapStart snapshots (see the top of this file).
    Annotations.of(api).acknowledgeWarning('@aws-cdk/aws-lambda:snapStartRequirePublish', 'CI publishes each version');
    const live = keep(new lambda.CfnAlias(this, 'Live', { functionName: api.functionName, name: 'live', functionVersion: '$LATEST' }));
    const url = keep(new lambda.CfnUrl(this, 'LiveUrl', { targetFunctionArn: api.functionArn, qualifier: 'live', authType: 'NONE' }));
    url.addResourceDependency(live);

    // --- GitHub Actions deploy role: exactly what .github/workflows/ci.yml calls ---
    const providerHost = 'token.actions.githubusercontent.com';
    const deployRole = keep(new iam.Role(this, 'GitHubDeploy', {
      roleName: `${app}-github-deploy`,
      description: `GitHub Actions deploys of ${app}`,
      assumedBy: new iam.WebIdentityPrincipal(`arn:aws:iam::${this.account}:oidc-provider/${providerHost}`, {
        StringEquals: { [`${providerHost}:aud`]: 'sts.amazonaws.com', [`${providerHost}:sub`]: props.githubSubject },
      }),
    }));

    if (signIn) {
      new CfnOutput(this, 'UserPoolId', { value: signIn.pool.userPoolId });
      new CfnOutput(this, 'UserPoolClientId', { value: signIn.client.userPoolClientId });
      new CfnOutput(this, 'SignInDomain', { value: `${project.cognito!.domainPrefix}.auth.${this.region}.amazoncognito.com` });
      new CfnOutput(this, 'Issuer', { value: signIn.pool.userPoolProviderUrl });
    }
    new CfnOutput(this, 'DeployRoleArn', { value: deployRole.roleArn });

    // --- the function URL's permissions ---
    // Function URLs with no auth need both permissions.
    new lambda.CfnPermission(this, 'LiveUrlInvokeUrl', {
      functionName: `${api.functionArn}:live`, action: 'lambda:InvokeFunctionUrl', principal: '*', functionUrlAuthType: 'NONE',
    }).addResourceDependency(live);
    new lambda.CfnPermission(this, 'LiveUrlInvoke', {
      functionName: `${api.functionArn}:live`, action: 'lambda:InvokeFunction', principal: '*', invokedViaFunctionUrl: true,
    }).addResourceDependency(live);

    const apiBehavior: cloudfront.BehaviorOptions = {
      // https://<id>.lambda-url.<region>.on.aws/ -> its host name
      origin: new origins.HttpOrigin(Fn.select(2, Fn.split('/', url.attrFunctionUrl)), {
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
        readTimeout: Duration.seconds(30),
      }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      // Forwards the Authorization header; the function URL needs its own Host header.
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    // Each file bucket is read through its own origin access control, like the UI's.
    const fileBehaviors = files.map(({ path, bucket }): [string, cloudfront.BehaviorOptions] => [`/${path}/*`, {
      origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      edgeLambdas: access?.edgeLambdas,
    }]);
    this.uiOrigin = origins.S3BucketOrigin.withOriginAccessControl(uiBucket);
    this.distribution = new cloudfront.Distribution(this, 'Site', {
      comment: app,
      domainNames: [host],
      certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn),
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: this.uiOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        edgeLambdas: access?.edgeLambdas,
      },
      // A restricted site's gate also covers the API's docs; the API checks its own calls' tokens,
      // and the health check stays public.
      additionalBehaviors: Object.fromEntries([...API_PATHS.map((path): [string, cloudfront.BehaviorOptions] =>
        [path, access && API_DOC_PATHS.includes(path) ? { ...apiBehavior, edgeLambdas: access.edgeLambdas } : apiBehavior]), ...fileBehaviors]),
    });

    // Alias records (unlike a CNAME, they also work at the apex).
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
    new route53.ARecord(this, 'SiteA', { zone, recordName: `${host}.`, target });
    new route53.AaaaRecord(this, 'SiteAaaa', { zone, recordName: `${host}.`, target });

    deployRole.attachInlinePolicy(new iam.Policy(this, 'GitHubDeployPolicy', {
      statements: [
        new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [uiBucket.bucketArn] }),
        new iam.PolicyStatement({ actions: ['s3:PutObject', 's3:DeleteObject'], resources: [uiBucket.arnForObjects('*')] }),
        new iam.PolicyStatement({
          actions: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'],
          resources: [`arn:aws:cloudfront::${this.account}:distribution/${this.distribution.distributionId}`],
        }),
        new iam.PolicyStatement({ actions: ['cloudfront:ListDistributions'], resources: ['*'] }),
        ...(signIn ? [new iam.PolicyStatement({
          actions: ['cognito-idp:DescribeManagedLoginBrandingByClient', 'cognito-idp:UpdateManagedLoginBranding'],
          resources: [signIn.pool.userPoolArn],
        })] : []),
        // Lambda reads the uploaded zip with the caller's permissions.
        new iam.PolicyStatement({ actions: ['s3:PutObject', 's3:GetObject'], resources: [deployBucket.arnForObjects(`${app}-api-lambda.zip`)] }),
        new iam.PolicyStatement({
          actions: ['lambda:UpdateFunctionCode', 'lambda:PublishVersion', 'lambda:UpdateAlias', 'lambda:GetFunction', 'lambda:GetFunctionConfiguration'],
          resources: [api.functionArn, `${api.functionArn}:*`],
        }),
      ],
    }));
    new CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });
  }

  /**
   * A restricted site's members group, the access-request trigger, the mail identity the trigger and
   * the API send from, and the edge gate. Returns what the API and the distribution need.
   */
  private access(project: Project, signIn: { pool: cognito.UserPool; client: cognito.UserPoolClient }, zone: route53.IHostedZone, keep: Keep) {
    const app = project.name;
    const host = project.domain.host;
    const siteName = project.displayName ?? app;
    const siteUrl = `https://${host}/`;
    const mailFrom = `no-reply@${host}`;
    const admins = project.access?.admins ?? [];
    for (const email of admins) {
      if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) throw new Error(`access.admins: '${email}' is not an email address.`);
    }

    // The admins group is not here: cards' predates this stack, so the trigger and
    // scripts\provision.ps1 make it when it is missing.
    keep(new cognito.CfnUserPoolGroup(this, 'Members', { userPoolId: signIn.pool.userPoolId, groupName: MEMBERS_GROUP, description: 'May use the site' }));

    // Mail from no-reply@<host>: the domain signs it (DKIM records in Route 53), and DMARC is
    // monitor-only. Until SES grants production access, it delivers only to verified addresses.
    const mail = new ses.EmailIdentity(this, 'Mail', { identity: ses.Identity.domain(host) });
    mail.dkimRecords.forEach((record, i) => new route53.CnameRecord(this, `MailDkim${i + 1}`, { zone, recordName: `${record.name}.`, domainName: record.value }));
    new route53.TxtRecord(this, 'MailDmarc', { zone, recordName: `_dmarc.${host}.`, values: ['v=DMARC1; p=none'] });
    // In the SES sandbox, sending also needs permission on each verified recipient's identity.
    const sendMail = new iam.PolicyStatement({ actions: ['ses:SendEmail'], resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`] });

    const triggerRole = keep(new iam.Role(this, 'AccessRequestRole', {
      roleName: `${app}-access-request-lambda`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
    }));
    const trigger = new lambda.Function(this, 'AccessRequest', {
      functionName: `${app}-access-request`,
      description: 'Cognito post-confirmation trigger: emails the admins about each new account; makes access.admins admins.',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      timeout: Duration.seconds(10),
      role: triggerRole,
      code: lambda.Code.fromAsset(join(__dirname, '..', 'lambda', 'access-request'), { exclude: ['*.test.*'] }),
      environment: { SITE_NAME: siteName, SITE_URL: siteUrl, MAIL_FROM: mailFrom, ADMIN_EMAILS: admins.join(',') },
    });
    signIn.pool.addTrigger(cognito.UserPoolOperation.POST_CONFIRMATION, trigger);
    // Not the role's default policy, which the function would depend on: the pool depends on the
    // function (as its trigger), so the function must not depend on the pool.
    new iam.Policy(this, 'AccessRequestPolicy', {
      roles: [triggerRole],
      statements: [
        new iam.PolicyStatement({ actions: ['cognito-idp:ListUsersInGroup', 'cognito-idp:AdminAddUserToGroup', 'cognito-idp:CreateGroup'], resources: [signIn.pool.userPoolArn] }),
        sendMail,
      ],
    });

    // The gate's settings: what is known now goes in its config.json, and the IDs Cognito assigns
    // in an SSM parameter it reads when it starts (edge\gate.js).
    const parameter = `/${app}/gate-config`;
    new ssm.StringParameter(this, 'GateConfig', {
      parameterName: parameter,
      description: `The user pool and client IDs of ${app}, for its Lambda@Edge gate`,
      stringValue: this.toJsonString({ userPoolId: signIn.pool.userPoolId, clientId: signIn.client.userPoolClientId }),
    });
    const code = mkdtempSync(join(tmpdir(), `${app}-gate-`));
    copyFileSync(join(__dirname, '..', 'edge', 'gate.js'), join(code, 'gate.js'));
    writeFileSync(join(code, 'config.json'), JSON.stringify({
      region: this.region,
      parameter,
      host,
      siteName,
      primary: project.theme?.primary ?? '#3F51B5',
      cognitoDomain: `${project.cognito!.domainPrefix}.auth.${this.region}.amazoncognito.com`,
    }, null, 2));
    // CDK puts Lambda@Edge functions in a stack of their own in us-east-1.
    const gate = new cloudfront.experimental.EdgeFunction(this, 'Gate', {
      functionName: `${app}-gate`,
      description: `The gate of ${app}: sign-in, and only approved users get the site`,
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'gate.handler',
      memorySize: 128,
      timeout: Duration.seconds(5),
      code: lambda.Code.fromAsset(code),
    });
    gate.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [`arn:aws:ssm:${this.region}:*:parameter${parameter}`] }));

    return {
      edgeLambdas: [{ functionVersion: gate.currentVersion, eventType: cloudfront.LambdaEdgeEventType.VIEWER_REQUEST }],
      apiEnvironment: { SITE_RESTRICTED: 'true', USER_POOL_ID: signIn.pool.userPoolId, SITE_NAME: siteName, SITE_URL: siteUrl, MAIL_FROM: mailFrom },
      apiStatements: [
        new iam.PolicyStatement({
          actions: ['cognito-idp:ListUsers', 'cognito-idp:ListUsersInGroup', 'cognito-idp:AdminGetUser', 'cognito-idp:AdminListGroupsForUser',
            'cognito-idp:AdminAddUserToGroup', 'cognito-idp:AdminRemoveUserFromGroup', 'cognito-idp:AdminDeleteUser'],
          resources: [signIn.pool.userPoolArn],
        }),
        sendMail,
      ],
    };
  }

  /** The user pool, its UI client and sign-in domain, and the optional auto-confirm trigger. */
  private signIn(project: Project, callbackUrls: string[], logoutUrls: string[], keep: Keep) {
    const app = project.name;
    const cognitoSettings = project.cognito!;
    const autoConfirm = cognitoSettings.autoConfirm
      ? keep(new lambda.Function(this, 'AutoConfirm', {
          functionName: `${app}-auto-confirm`,
          description: 'Cognito pre-sign-up trigger: confirms each new account and marks its email verified, so no code is sent.',
          runtime: lambda.Runtime.NODEJS_22_X,
          architecture: lambda.Architecture.ARM_64,
          handler: 'index.handler',
          timeout: Duration.seconds(5),
          role: keep(new iam.Role(this, 'AutoConfirmRole', {
            roleName: `${app}-auto-confirm-lambda`,
            assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
            managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
          })),
          code: lambda.Code.fromInline([
            'exports.handler = async (event) => {',
            '  event.response.autoConfirmUser = true;',
            '  if (event.request.userAttributes.email) event.response.autoVerifyEmail = true;',
            '  return event;',
            '};',
          ].join('\n')),
        }))
      : undefined;

    // These settings match the pools the old scripts made; changing the sign-in attributes or the
    // schema would make CloudFormation replace the pool, and with it every account.
    const pool = keep(new cognito.UserPool(this, 'Users', {
      userPoolName: `${app}-users`,
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      signInAliases: { email: true },
      autoVerify: { email: true },
      selfSignUpEnabled: true,
      standardAttributes: { email: { required: true, mutable: true }, givenName: { required: false, mutable: true } },
      passwordPolicy: { minLength: 8, requireUppercase: true, requireLowercase: true, requireDigits: true, requireSymbols: false, tempPasswordValidity: Duration.days(7) },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      userVerification: { emailStyle: cognito.VerificationEmailStyle.CODE, emailSubject: 'Your verification code', emailBody: 'Your verification code is {####}. ' },
      mfa: cognito.Mfa.OFF,
      lambdaTriggers: autoConfirm ? { preSignUp: autoConfirm } : undefined,
    }));
    const client = keep(pool.addClient('Ui', {
      userPoolClientName: `${app}-ui`,
      generateSecret: false,
      authFlows: { userSrp: true },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls,
        logoutUrls,
      },
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
    }));
    keep(pool.addDomain('SignIn', {
      cognitoDomain: { domainPrefix: cognitoSettings.domainPrefix },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    }));
    return { pool, client };
  }
}
