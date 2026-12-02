/** Ports for running Helmspace as a plain Node server: SQLite, files on disk or in S3, live updates in process. */
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import type { AwsCredentials } from '@helmspace/mail';

export { migrate, openSqlite, sqliteDb } from './sqlite';
export { diskBlobs, s3Blobs, type S3Options } from './blobs';
export { LiveHub, type HubSocket } from './realtime';
export { publicOnlyFetch } from './fetch';

/**
 * AWS credentials the standard way: environment variables, a shared profile, an EC2 instance profile or an ECS task
 * role. The provider caches them and refreshes role credentials before they expire.
 */
export function awsCredentials(): () => Promise<AwsCredentials> {
  const provider = defaultProvider();
  return async () => {
    const c = await provider();
    return { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, ...(c.sessionToken ? { sessionToken: c.sessionToken } : {}) };
  };
}
