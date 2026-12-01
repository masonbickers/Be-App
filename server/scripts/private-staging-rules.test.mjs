import assert from 'node:assert/strict';
import test from 'node:test';

const project = 'be-app-staging-277867142631';
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host??'')) throw new Error('Use an isolated loopback Firestore emulator');
const endpoint = 'http://' + host + '/v1/projects/' + project + '/databases/(default)/documents';
const privateId = 'private-tester';
const otherId = 'other-tester';
const time = Math.floor(Date.now()/1000);
const makeToken = (id, verified = false) => {
 const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
 return encode({alg:'none',typ:'JWT'}) + '.' + encode({
  sub:id,user_id:id,iat:time,exp:time+600,aud:project,iss:'https://securetoken.google.com/'+project,
  email_verified:verified,firebase:{sign_in_provider:'password'}
 }) + '.';
};
const call = (path, token, data) => fetch(endpoint + '/' + path, {
 method:data?'PATCH':'GET',
 headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
 ...(data&&{body:JSON.stringify({fields:Object.fromEntries(Object.entries(data).map(([key,value])=>[key,
  typeof value==='boolean'?{booleanValue:value}:{stringValue:value}]))})})
});

test('staging rules permit reads for the enrolled owner, keep canonical writes on the API and deny cross-user and self-enrollment access', async () => {
 const enrollment = 'trainerPilotUsers/' + privateId;
 const profile = 'users/' + privateId;
 const meal = profile + '/meals/example';
 const coach = profile + '/coachThreads/example';
 const tester = makeToken(privateId);
 const another = makeToken(otherId);
 for (const path of [profile,meal,coach,'users/'+otherId]) {
  assert.equal((await call(path,'owner',{label:'fixture'})).status,200);
 }
 assert.equal((await call(profile,tester)).status,403);
 assert.equal((await call(enrollment,tester,{allowUnverifiedNative:true})).status,403);
 const flags = {enabled:true,writesViaService:true,allowUnverifiedNative:true};
 assert.equal((await call(enrollment,'owner',flags)).status,200);
 assert.equal((await call(profile,tester)).status,200);
 assert.equal((await call(meal,tester)).status,200);
 assert.equal((await call(meal,tester,{label:'direct write'})).status,403);
 assert.equal((await call(profile + '/nutrition/target',tester,{label:'own target'})).status,200);
 assert.equal((await call(profile,another)).status,403);
 assert.equal((await call('users/'+otherId,tester)).status,403);
 assert.equal((await call(coach,tester)).status,403);
 assert.equal((await call(enrollment,tester)).status,403);
 assert.equal((await call(enrollment,'owner',{...flags,enabled:false})).status,200);
 assert.equal((await call(profile,tester)).status,403);
 assert.equal((await call(profile,makeToken(privateId,true))).status,200);
});
