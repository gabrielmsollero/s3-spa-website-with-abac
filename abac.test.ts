import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  AuthFlowType,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  UpdateUserAttributesCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { fromCognitoIdentityPool } from '@aws-sdk/credential-providers';
import z from 'zod';

const EnvSchema = z.object({
  REGION: z.string().nonempty(),
  BUCKET_NAME: z.string().nonempty(),
  USER_POOL_ID: z.string().nonempty(),
  APP_CLIENT_ID: z.string().nonempty(),
  IDENTITY_POOL_ID: z.string().nonempty(),
});

const env = EnvSchema.parse(process.env);

const LOGIN_PROVIDER_KEY = `cognito-idp.${env.REGION}.amazonaws.com/${env.USER_POOL_ID}`;

describe('ABAC tests', () => {
  let adminS3Client: S3Client;
  let adminCognitoClient: CognitoIdentityProviderClient;
  let userAccessToken: string | undefined;

  let client: S3Client;

  const tenantName = `tenant-${Math.random().toString(36).substring(2, 6)}`; // to support concurrent testing
  const userName = `${tenantName}-user`;
  const withoutTenantUsername = `${tenantName}-user-without-tenant`;
  const password = 'AbacR0cks!';

  beforeAll(async () => {
    // intentionally not specifying credentials so they're fetched from env
    adminS3Client = new S3Client({ region: env.REGION });
    adminCognitoClient = new CognitoIdentityProviderClient({
      region: env.REGION,
    });

    await Promise.all([
      adminCognitoClient
        .send(
          new AdminCreateUserCommand({
            UserPoolId: env.USER_POOL_ID,
            Username: withoutTenantUsername,
            MessageAction: 'SUPPRESS', // so AWS does not attempt to send a welcome email
          }),
        )
        .then(async () => {
          await adminCognitoClient.send(
            new AdminSetUserPasswordCommand({
              UserPoolId: env.USER_POOL_ID,
              Username: withoutTenantUsername,
              Password: password,
              Permanent: true,
            }),
          );
        }),
      adminCognitoClient
        .send(
          new AdminCreateUserCommand({
            UserPoolId: env.USER_POOL_ID,
            Username: userName,
            UserAttributes: [{ Name: 'custom:tenant', Value: tenantName }],
            MessageAction: 'SUPPRESS', // so AWS does not attempt to send a welcome email
          }),
        )
        .then(async () => {
          await adminCognitoClient.send(
            new AdminSetUserPasswordCommand({
              UserPoolId: env.USER_POOL_ID,
              Username: userName,
              Password: password,
              Permanent: true,
            }),
          );
        }),
      adminS3Client.send(
        new PutObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: `${tenantName}/test.txt`,
          Body: 'Hello from your tenant!',
        }),
      ),
      adminS3Client.send(
        new PutObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: 'another-tenant/test.txt',
          Body: 'You should not be able to read this!',
        }),
      ),
    ]);

    const authResponse = await adminCognitoClient.send(
      new InitiateAuthCommand({
        AuthFlow: AuthFlowType.USER_PASSWORD_AUTH,
        AuthParameters: {
          USERNAME: userName,
          PASSWORD: password,
        },
        ClientId: env.APP_CLIENT_ID,
      }),
    );
    const idToken = authResponse.AuthenticationResult?.IdToken;
    userAccessToken = authResponse.AuthenticationResult?.AccessToken;
    if (!(idToken && userAccessToken)) {
      throw new Error(`Failed to retrieve user tokens: ${authResponse}`);
    }

    client = new S3Client({
      region: env.REGION,
      credentials: fromCognitoIdentityPool({
        clientConfig: { region: env.REGION },
        identityPoolId: env.IDENTITY_POOL_ID,
        logins: {
          [LOGIN_PROVIDER_KEY]: idToken,
        },
      }),
    });
  });

  afterAll(async () => {
    await Promise.all([
      adminCognitoClient.send(
        new AdminDeleteUserCommand({
          UserPoolId: env.USER_POOL_ID,
          Username: userName,
        }),
      ),
      adminCognitoClient.send(
        new AdminDeleteUserCommand({
          UserPoolId: env.USER_POOL_ID,
          Username: withoutTenantUsername,
        }),
      ),
      adminS3Client.send(
        new DeleteObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: `${tenantName}/test.txt`,
        }),
      ),
      adminS3Client.send(
        new DeleteObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: 'another-tenant/test.txt',
        }),
      ),
    ]);
  });

  test('user can list files in their tenant prefix', async () => {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: env.BUCKET_NAME,
        Prefix: `${tenantName}/`,
      }),
    );

    expect(response.Contents).toBeDefined();
    expect(response.Contents!.length).toBeGreaterThan(0);
  });

  test('user can read files from their tenant prefix', async () => {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: env.BUCKET_NAME,
        Key: `${tenantName}/test.txt`,
      }),
    );

    const body = await response.Body?.transformToString();
    expect(body).toBe('Hello from your tenant!');
  });

  test('user cannot list files outside their tenant prefix', async () => {
    await expect(
      client.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
          Prefix: 'another-tenant/',
        }),
      ),
    ).rejects.toThrow();

    await expect(
      client.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
          Prefix: `${tenantName}-suffix/`,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      client.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
        }),
      ),
    ).rejects.toThrow();
  });

  test('user cannot read files outside their tenant prefix', async () => {
    await expect(
      client.send(
        new GetObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: 'another-tenant/test.txt',
        }),
      ),
    ).rejects.toThrow();

    await expect(
      client.send(
        new GetObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: 'another-tenant/non-existing-file.txt',
        }),
      ),
    ).rejects.toThrow();
  });

  test('user cannot update their own tenant and cannot access other tenants after trying', async () => {
    const userCognitoClient = new CognitoIdentityProviderClient({
      region: env.REGION,
    });

    await expect(
      userCognitoClient.send(
        new UpdateUserAttributesCommand({
          UserAttributes: [{ Name: 'custom:tenant', Value: 'another-tenant' }],
          AccessToken: userAccessToken,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      client.send(
        new GetObjectCommand({
          Bucket: env.BUCKET_NAME,
          Key: 'another-tenant/test.txt',
        }),
      ),
    ).rejects.toThrow();
  });

  test('user without a tenant does not have access to anything', async () => {
    const authResponse = await adminCognitoClient.send(
      new InitiateAuthCommand({
        AuthFlow: AuthFlowType.USER_PASSWORD_AUTH,
        AuthParameters: {
          USERNAME: withoutTenantUsername,
          PASSWORD: password,
        },
        ClientId: env.APP_CLIENT_ID,
      }),
    );
    expect(authResponse.AuthenticationResult?.IdToken).toBeDefined();

    const clientWithoutTenant = new S3Client({
      region: env.REGION,
      credentials: fromCognitoIdentityPool({
        clientConfig: { region: env.REGION },
        identityPoolId: env.IDENTITY_POOL_ID,
        logins: {
          [LOGIN_PROVIDER_KEY]: authResponse.AuthenticationResult!.IdToken!,
        },
      }),
    });

    await expect(
      clientWithoutTenant.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
          Prefix: `${tenantName}/`,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      clientWithoutTenant.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
          Prefix: 'another-tenant/',
        }),
      ),
    ).rejects.toThrow();

    await expect(
      clientWithoutTenant.send(
        new ListObjectsV2Command({
          Bucket: env.BUCKET_NAME,
        }),
      ),
    ).rejects.toThrow();
  });
});
