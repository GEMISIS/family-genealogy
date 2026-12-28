import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { invitationEmail, signInCodeEmail, verificationEmail } from './email-templates';

export const ADMINS_GROUP = 'admins';

export interface AuthProps {
  siteTitle: string;
  /** The site's origin (https://<domainName>): the emails link to its sign-in pages. */
  siteUrl: string;
  /**
   * Send the pool's email through this verified SES domain, with emailed sign-in codes as the
   * second factor of whoever does not choose an authenticator app. Without it the pool uses Cognito's built-in sender, which cannot carry sign-in
   * codes, and the authenticator app is the only second factor.
   */
  sesEmail?: { fromAddress: string; domain: string };
}

/**
 * Cognito user pool with self sign-up switched off and required two-factor sign-in.
 *
 * Nobody can create an account by calling Cognito: only the api Lambda can (AdminCreateUser, with
 * IAM), and it does so after it has checked an invite that an administrator made for one person in
 * the tree. There are no Lambda triggers: the invite is checked by the api, in the database, before
 * the user exists. Cognito then emails the new member its invitation message, whose temporary
 * password is the registration code they type to prove the mailbox is theirs; it works for one day.
 *
 * The browser never talks to Cognito: the api Lambda calls it with IAM (AdminInitiateAuth), so the
 * single app client allows only ADMIN_USER_PASSWORD_AUTH + REFRESH_TOKEN_AUTH, and it has a secret,
 * which only that Lambda can read.
 *
 * MFA is ON (required) with the authenticator-app factor and, once the pool sends through SES, the
 * email-code factor. Everything here is the L2 construct: CloudFormation applies `EnabledMfas`
 * with SetUserPoolMfaConfig after the pool exists, so no custom resource is needed. The one L1
 * override is the wording of the sign-in code email, which the L2 construct has no property for.
 */
export class Auth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly client: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: AuthProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const site = { siteTitle: props.siteTitle, siteUrl: props.siteUrl, emailCodes: props.sesEmail !== undefined };
    const invitation = invitationEmail(site);
    const verification = verificationEmail(site);

    // --- user pool ----------------------------------------------------------------------------
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      signInAliases: { email: true },
      signInCaseSensitive: false,
      selfSignUpEnabled: false, // AllowAdminCreateUserOnly: accounts are created by the api Lambda alone
      autoVerify: { email: true },
      keepOriginal: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
        givenName: { required: false, mutable: true },
        familyName: { required: false, mutable: true },
      },
      customAttributes: {
        birth_surname: new cognito.StringAttribute({ minLen: 0, maxLen: 100, mutable: true }),
        // Who the user is in the tree, when an administrator creates the user directly in the pool
        // (the console, or scripts/create-account.ts) and says so: the id of a person. The site's
        // app client can neither read nor write it (see the client below), so only someone with
        // administrative access to the pool sets it; the api reads it with AdminGetUser.
        person_id: new cognito.StringAttribute({ minLen: 0, maxLen: 80, mutable: true }),
      },
      passwordPolicy: {
        minLength: 10,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
        // how long the registration code (the temporary password of AdminCreateUser) works
        tempPasswordValidity: Duration.days(1),
      },
      // Email first, phone second. "Email only" cannot be combined with emailed sign-in codes:
      // Cognito never sends the password-reset code and the sign-in code to the same mailbox, so a
      // member who signs in with emailed codes has no self-service password reset (nobody has a
      // phone number here) and asks an administrator to help them sign in again instead. That mailbox
      // being the recovery address too, Cognito is not left to choose a factor for anyone: the api
      // sets each member's preference itself (services/api/src/aws/cognito.ts).
      accountRecovery: cognito.AccountRecovery.EMAIL_AND_PHONE_WITHOUT_MFA,
      // The email a new member gets when the api registers them. Cognito requires both
      // placeholders in the body: {username} is their email address, {####} the temporary password.
      // It is sent both when someone registers with an invite (the code is typed on the page where
      // they registered) and when an administrator creates a user directly in the pool (the code is
      // the temporary password of the first sign-in).
      userInvitation: { emailSubject: invitation.subject, emailBody: invitation.body },
      // The code template: password reset and the verification of a changed email address.
      userVerification: { emailSubject: verification.subject, emailBody: verification.body, emailStyle: cognito.VerificationEmailStyle.CODE },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true, email: props.sesEmail !== undefined },
      email: props.sesEmail
        ? cognito.UserPoolEmail.withSES({
            fromEmail: props.sesEmail.fromAddress,
            fromName: props.siteTitle,
            sesVerifiedDomain: props.sesEmail.domain,
            sesRegion: stack.region,
          })
        : undefined,
      // emailed sign-in codes need Essentials (or Plus)
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    if (props.sesEmail) {
      // The sign-in code email. Only valid while email is an MFA factor, hence only with SES.
      const cfnPool = this.userPool.node.defaultChild as cognito.CfnUserPool;
      const signIn = signInCodeEmail(site);
      cfnPool.emailAuthenticationSubject = signIn.subject;
      cfnPool.emailAuthenticationMessage = signIn.body;
    }

    new cognito.UserPoolGroup(this, 'AdminsGroup', {
      userPool: this.userPool,
      groupName: ADMINS_GROUP,
      description: 'Site administrators: review suggestions, manage invites and users',
    });

    this.client = this.userPool.addClient('WebClient', {
      // A secret, although the browser never holds it: without one, anybody can call Cognito's public API on this
      // client, and a member could take their own refresh token there and change their address or second factor, or
      // delete their user, with no notice and no audit entry. The api function reads it from Cognito when it first
      // needs it (DescribeUserPoolClient below): it is never in the template or in the function's environment.
      // Changing this replaces the client: a new id, and everyone signs in again once.
      generateSecret: true,
      // CDK adds ALLOW_REFRESH_TOKEN_AUTH whenever any flow is enabled; nothing else is allowed.
      authFlows: { adminUserPassword: true, userPassword: false, userSrp: false, custom: false, user: false },
      disableOAuth: true,
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      enableTokenRevocation: true,
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      // a year, like the cookie that carries it (services/api/src/core/session.ts): signing in again needs the second factor, so it is not asked often
      refreshTokenValidity: Duration.days(365),
      // how long a sign-in may sit between the password and the second factor (the most Cognito
      // allows): setting up an authenticator app for the first time takes a few minutes
      authSessionValidity: Duration.minutes(15),
      // What the client's own tokens may read and change: the names. Not `custom:person_id`: who an
      // account is in the tree is never the account's to say (and it stays out of the ID token).
      readAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true, emailVerified: true, givenName: true, familyName: true }).withCustomAttributes('birth_surname'),
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true, givenName: true, familyName: true }).withCustomAttributes('birth_surname'),
    });
  }

  /**
   * What the api Lambda does to Cognito with IAM, on this pool only. (Password reset and token
   * revocation are unauthenticated client APIs: they need no IAM, but the client's secret.)
   */
  grantApiAccess(fn: iam.IGrantable): void {
    this.userPool.grant(
      fn,
      // registration: create the account for an invited person (Cognito emails the registration
      // code), then replace the temporary password with the one they chose
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminSetUserPassword',
      'cognito-idp:AdminInitiateAuth',
      // two-factor sign-in: answer the challenge, record a member's choice of factor, and the
      // admin's "Help them sign in again" (AssociateSoftwareToken and VerifySoftwareToken take the
      // sign-in session, not IAM)
      'cognito-idp:AdminRespondToAuthChallenge',
      'cognito-idp:AdminSetUserMFAPreference',
      'cognito-idp:AdminDeleteSoftwareToken',
      'cognito-idp:AdminGetUser',
      'cognito-idp:AdminUpdateUserAttributes',
      'cognito-idp:AdminListGroupsForUser',
      'cognito-idp:AdminAddUserToGroup',
      'cognito-idp:AdminRemoveUserFromGroup',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
      'cognito-idp:AdminUserGlobalSignOut',
      // withdraws a registration that lost the race for an invite, and is how an administrator
      // removes an account for good
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:ListUsers',
      'cognito-idp:ListUsersInGroup',
      // the app client's secret, to prove itself on every call the client makes
      'cognito-idp:DescribeUserPoolClient',
    );
  }
}
