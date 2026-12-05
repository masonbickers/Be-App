import { createPrivateKey, sign } from 'node:crypto';
import { connect } from 'node:http2';
import { GoogleAuth } from 'google-auth-library';
import { STAGING_PROJECT } from '../deployment/environment.mjs';

const topic = 'com.bickers.beapp.staging.push-type.widgets';
const payload = JSON.stringify({ aps: { 'content-changed': true } });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function loadStagingWidgetPushKey(env, credential) {
  if (env.TRAINER_STAGING_WIDGET_PUSH !== '1' || env.TRAINER_WIDGET_APNS_PRIVATE_KEY) return;
  if (env.APP_ENV !== 'staging' || credential.project_id !== STAGING_PROJECT) {
    throw new Error('Widget push key is restricted to Be Staging');
  }
  const auth = new GoogleAuth({
    credentials: credential,
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
  const resource = 'projects/' + STAGING_PROJECT + '/secrets/TRAINER_WIDGET_APNS_PRIVATE_KEY/versions/latest:access';
  try {
    const response = await auth.request({ url: 'https://secretmanager.googleapis.com/v1/' + resource, timeout: 5000 });
    const data = response.data?.payload?.data;
    if (typeof data !== 'string' || !data) throw new Error('Invalid Secret Manager response');
    env.TRAINER_WIDGET_APNS_PRIVATE_KEY = Buffer.from(data, 'base64').toString('utf8');
  } catch {
    throw new Error('Could not access the staging widget push key in Secret Manager');
  }
}

export function stagingWidgetPush(env) {
  if (env.TRAINER_STAGING_WIDGET_PUSH !== '1') return null;
  const { TRAINER_WIDGET_APNS_KEY_ID: keyId, TRAINER_WIDGET_APNS_TEAM_ID: teamId,
    TRAINER_WIDGET_APNS_PRIVATE_KEY: pem } = env;
  if (env.APP_ENV !== 'staging' || !/^[A-Z0-9]{10}$/.test(keyId ?? '') ||
    !/^[A-Z0-9]{10}$/.test(teamId ?? '') || !pem) throw new Error('Invalid staging widget push configuration');
  const key = createPrivateKey(pem.replaceAll('\\n', '\n'));
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('Invalid staging APNs signing key');
  let jwt;
  let issuedAt = 0;

  return token => new Promise((resolve, reject) => {
    const now = Math.floor(Date.now() / 1000);
    if (!jwt || now - issuedAt >= 45 * 60) {
      const body = encode({ alg: 'ES256', kid: keyId }) + '.' + encode({ iss: teamId, iat: now });
      jwt = body + '.' + sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      issuedAt = now;
    }
    const client = connect('https://api.push.apple.com');
    const timer = setTimeout(() => client.destroy(new Error('Widget push timed out')), 3500);
    client.once('error', reject).once('close', () => clearTimeout(timer));
    const stream = client.request({
      ':method': 'POST',
      ':path': '/3/device/' + token,
      authorization: 'bearer ' + jwt,
      'apns-topic': topic,
      'apns-push-type': 'widgets',
      'apns-priority': '5',
      'apns-expiration': String(now + 3600),
      'apns-collapse-id': 'nutrition',
      'content-type': 'application/json',
    });
    let status;
    stream.once('response', headers => { status = headers[':status']; });
    stream.once('error', error => { client.destroy(); reject(error); });
    stream.once('end', () => {
      client.close();
      if (status === 200 || status === 410) resolve(status);
      else reject(new Error('APNs rejected widget push (' + status + ')'));
    });
    stream.resume();
    stream.end(payload);
  });
}
