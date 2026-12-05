import { createPrivateKey, sign } from 'node:crypto';
import { connect } from 'node:http2';

const topic = 'com.bickers.beapp.staging.push-type.widgets';
const payload = JSON.stringify({ aps: { 'content-changed': true } });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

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
